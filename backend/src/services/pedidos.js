// Criacao de pedido (lanchonete/delivery), usada pela tela de Pedidos/PDV e pelas integracoes (iFood).
// Reserva o estoque: o saldo disponivel desconta os pedidos em aberto; a baixa definitiva acontece ao finalizar (venda).
const { logAudit } = require('../utils/audit');
const { getOwned, isUuid } = require('../utils/tenant');
const { assertLocationAccess } = require('../utils/access');
const { isQuantidadeValidaParaUnidade } = require('../utils/validators');
const { HttpError } = require('../utils/http');
const { reservadosDaLoja } = require('../utils/reservas');
const { assertReceitasPermitidas } = require('./vendas');
const precos = require('./precos');
const {
  carregarComposicao, consumoDaLinha, consumoDasLinhas, validarComplementos, precoDosComplementos, idsDeComplementos, saldosDaLoja, faltasDoConsumo,
} = require('./consumo');

const ORIGENS = ['balcao', 'telefone', 'whatsapp', 'ifood', '99food', 'loja_virtual', 'mercado_livre'];
const FORMAS_PREVISTAS = ['dinheiro', 'cartao', 'cartao_debito', 'cartao_credito', 'pix'];
const FORMAS_EXTERNAS = [...FORMAS_PREVISTAS, 'online']; // 'online' = pago na plataforma

// Pedido numerado por loja com o mesmo contador da comanda (recomeca quando um caixa abre num novo turno).
async function proximoNumero(client, tenantId, locationId) {
  const { rows } = await client.query(
    `INSERT INTO location_order_counters (location_id, tenant_id, ultimo) VALUES ($1, $2, 1)
     ON CONFLICT (location_id) DO UPDATE SET ultimo = location_order_counters.ultimo + 1 RETURNING ultimo`,
    [locationId, tenantId]
  );
  return rows[0].ultimo;
}

// Cria o pedido dentro da transacao do chamador (client ja em BEGIN). Devolve { orderId, numero, clienteNovo, faltas }.
// b: corpo do pedido (location_id, origem, tipo, itens [{product_id, quantidade, observacao, preco_unitario?}], cliente, pagamento...).
// opcoes.externo: pedido de plataforma ({ externo_id, codigo_externo }): usa os precos e o desconto da plataforma,
//   aceita a forma 'online', nao cadastra cliente (o telefone e um 0800 da plataforma) e, se faltar estoque,
//   NAO recusa (o pedido ja existe na plataforma): devolve as faltas para a equipe resolver.
// opcoes.comanda: rodada de uma comanda ({ id, rodada, clientId, garcomId }): tipo mesa/pista, item com o garcom que lancou.
// opcoes.inserirCliente: funcao de cadastro de cliente (vinda das rotas de clientes).
// opcoes.loja: pedido do site (loja virtual): precos ja calculados pela loja (promocao + complementos), desconto do cupom,
//   forma 'online' (pago no site), cliente ja identificado (customerId) e colunas extras do pedido (conta, cupom, pagamento).
//   Falta de estoque recusa, como num pedido do balcao. loja.fluxo 'ecommerce' (loja online): o pedido e gerenciado na
//   Loja virtual (Pedidos do site), sem a tela de Pedidos, entao o local nao precisa usar pedidos.
async function criarPedido(client, user, b, opcoes = {}) {
  const externo = opcoes.externo || null;
  const loja = opcoes.loja || null;
  const precosInformados = !!(externo || loja);
  const locationId = b.location_id;
  if (!isUuid(locationId)) throw new HttpError(400, 'location_id (loja) é obrigatório');
  const origem = b.origem || 'balcao';
  if (!ORIGENS.includes(origem)) throw new HttpError(400, 'origem inválida');
  if ((origem === 'loja_virtual') !== !!loja) throw new HttpError(400, 'origem inválida');
  const tipo = ['entrega', 'mesa', 'pista'].includes(b.tipo) ? b.tipo : 'retirada';
  if (!Array.isArray(b.itens) || b.itens.length === 0) throw new HttpError(400, 'adicione ao menos um item ao pedido');
  const endereco = String(b.endereco || '').trim().slice(0, 300);
  if (tipo === 'entrega' && endereco.length < 3) throw new HttpError(400, 'informe o endereço da entrega');
  if ((tipo === 'mesa' || tipo === 'pista') && endereco.length < 1) throw new HttpError(400, tipo === 'mesa' ? 'informe a mesa' : 'informe a pulseira ou o cartão');
  const taxa = tipo === 'entrega' ? Number(b.taxa_entrega || 0) : 0;
  if (!(taxa >= 0)) throw new HttpError(400, 'taxa de entrega inválida');
  const forma = b.forma_pagamento_prevista === undefined || b.forma_pagamento_prevista === null ? null : String(b.forma_pagamento_prevista);
  if (forma !== null && !(externo || loja ? FORMAS_EXTERNAS : FORMAS_PREVISTAS).includes(forma)) throw new HttpError(400, 'forma de pagamento prevista inválida');
  const pago = !!b.pago;
  const valorRecebido = (externo || pago) && forma === 'dinheiro' && b.valor_recebido !== undefined && b.valor_recebido !== null && b.valor_recebido !== '' ? Number(b.valor_recebido) : null;
  if (valorRecebido !== null && !(valorRecebido >= 0)) throw new HttpError(400, 'valor recebido inválido');
  const desconto = externo || loja ? Number(Number(b.desconto || 0).toFixed(2)) : 0;
  if (!(desconto >= 0)) throw new HttpError(400, 'desconto inválido');

  const linhas = b.itens.map((i) => {
    if (!i || !isUuid(i.product_id) || !(Number(i.quantidade) > 0)) throw new HttpError(400, 'cada item precisa de product_id válido e quantidade (>0)');
    const linha = {
      product_id: i.product_id, quantidade: Number(i.quantidade), observacao: String(i.observacao || '').trim().slice(0, 200),
      complementos_pedidos: Array.isArray(i.complementos) ? i.complementos : [], faixa_id: isUuid(i.faixa_id) ? i.faixa_id : null,
    };
    if (precosInformados && i.preco_unitario !== undefined) {
      linha.preco_unitario = Number(i.preco_unitario);
      if (!(linha.preco_unitario >= 0)) throw new HttpError(400, 'preço do item inválido');
    }
    return linha;
  });

  const local = await getOwned(client, 'locations', locationId, user.tenantId, { columns: 'id, nome, ativo, usa_pedidos' });
  if (!local.ativo) throw new HttpError(400, 'esta loja está inativa');
  // loja online e Mercado Livre sao gerenciados em Pedidos do site (nao precisam do "usa pedidos" do balcao)
  if (!local.usa_pedidos && !(loja && loja.fluxo === 'ecommerce') && origem !== 'mercado_livre') throw new HttpError(400, 'esta loja não usa pedidos (ative em Lojas & PDVs)');
  assertLocationAccess(user, locationId, 'criar pedidos nesta loja');

  const ids = [...new Set(linhas.map((l) => l.product_id))];
  const produtos = await client.query(
    `SELECT id, nome, unidade, preco_venda, ativo FROM products WHERE id = ANY($1::uuid[]) AND tenant_id = $2 ORDER BY id`,
    [ids, user.tenantId]
  );
  const mapa = new Map(produtos.rows.map((p) => [p.id, p]));
  await assertReceitasPermitidas(client, user, ids);
  for (const l of linhas) {
    const p = mapa.get(l.product_id);
    if (!p || !p.ativo) throw new HttpError(400, 'produto não encontrado ou inativo');
    if (!isQuantidadeValidaParaUnidade(l.quantidade, p.unidade)) throw new HttpError(400, `"${p.nome}" é vendido em ${p.unidade} e só aceita quantidade inteira`);
  }

  // Complementos (adicionais) de cada linha: validados pelos grupos do produto (os da plataforma ja vem validados por ela).
  const comp = await carregarComposicao(client, user.tenantId, ids, idsDeComplementos(linhas.map((l) => ({ complementos: l.complementos_pedidos }))));
  for (const l of linhas) {
    l.complementos = validarComplementos(comp, l.product_id, l.complementos_pedidos, { validarGrupos: !externo });
    if (externo) for (const c of l.complementos) { const v = l.complementos_pedidos.find((x) => x.id === c.id); if (v && Number.isFinite(Number(v.preco))) c.preco = Number(v.preco); }
  }

  // Reserva: o consumo do pedido (produtos, insumos da ficha, combos e complementos) contra o disponivel da loja,
  // travando os saldos (sempre em ordem) para que dois pedidos simultaneos nao reservem o mesmo estoque.
  const consumo = consumoDasLinhas(comp, linhas);
  if (user.modulos && user.modulos.lanchonete === false && consumo.insumos.size > 0) {
    throw new HttpError(403, 'há item que consome insumos (lanche, combo ou adicional) e o módulo Lanchonete e cozinha não faz parte do plano da sua empresa');
  }
  const reservados = await reservadosDaLoja(client, user.tenantId, locationId);
  const disponivel = await saldosDaLoja(client, user.tenantId, locationId, consumo, reservados, true);
  const faltas = (await faltasDoConsumo(client, user.tenantId, consumo, disponivel, comp)).map((f) => {
    if (f.tipo === 'produto') return `Sem estoque disponível de ${f.nome}`;
    const dono = linhas.find((l) => consumoDaLinha(comp, l).insumos.has(f.id));
    return `Sem estoque disponível de ${dono ? mapa.get(dono.product_id).nome : 'produto'} (falta ${f.nome})`;
  });
  if (faltas.length > 0 && !externo) throw new HttpError(409, faltas[0]);

  // Cliente: o telefone (so digitos) e a chave. Cadastrado -> vincula; novo -> cria quando "cadastrar_cliente" (padrao: sim).
  // Pedido de plataforma nao cadastra cliente: o telefone e um numero da plataforma, nao o do cliente.
  let customerId = loja ? loja.customerId || null : null;
  let clienteNovo = false;
  const tel = String(b.cliente_telefone || '').replace(/\D/g, '');
  if (!externo && !loja && tel.length >= 10) {
    const ex = await client.query(`SELECT id FROM customers WHERE tenant_id = $1 AND telefone = $2 AND ativo`, [user.tenantId, tel]);
    if (ex.rows.length > 0) {
      customerId = ex.rows[0].id;
    } else if (b.cadastrar_cliente !== false && opcoes.inserirCliente) {
      customerId = await opcoes.inserirCliente(client, user.tenantId, {
        nome: String(b.cliente_nome || '').trim() || 'Cliente', telefone: tel, endereco: tipo === 'entrega' ? endereco : '', aceita_mensagens: false,
      });
      clienteNovo = true;
    }
  }

  const numero = await proximoNumero(client, user.tenantId, locationId);
  const pedido = await client.query(
    `INSERT INTO orders (tenant_id, location_id, numero, origem, cliente_nome, cliente_telefone, tipo, endereco, taxa_entrega,
                         observacao, forma_pagamento_prevista, pago, status, criado_por, customer_id, valor_recebido,
                         origem_externa_id, codigo_externo, desconto, comanda_id, rodada, client_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'novo', $13, $14, $15, $16, $17, $18, $19, $20, $21) RETURNING id`,
    [user.tenantId, locationId, numero, origem, String(b.cliente_nome || '').trim().slice(0, 120), String(b.cliente_telefone || '').trim().slice(0, 40),
      tipo, tipo === 'retirada' ? '' : endereco, taxa, String(b.observacao || '').trim().slice(0, 300), forma, pago, user.id || null, customerId, valorRecebido,
      externo ? externo.externo_id : null, externo ? externo.codigo_externo || null : null, desconto,
      opcoes.comanda ? opcoes.comanda.id : null, opcoes.comanda ? opcoes.comanda.rodada : null, opcoes.comanda ? opcoes.comanda.clientId || null : null]
  );
  const orderId = pedido.rows[0].id;
  if (loja) {
    await client.query(
      `UPDATE orders SET lv_conta_id = $2, cupom_id = $3, cupom_codigo = $4, troco_para = $5, pagamento_online = $6, pagamento_status = $7, lv_fluxo = $8 WHERE id = $1`,
      [orderId, loja.contaId || null, loja.cupomId || null, loja.cupomCodigo || null, loja.trocoPara || null, loja.pagamentoOnline || null, loja.pagamentoOnline ? 'pendente' : null,
        loja.fluxo === 'ecommerce' ? 'ecommerce' : 'cardapio']
    );
  }
  // Preco da LOJA + faixa de quantidade DESTE pedido/rodada (nunca soma entre rodadas). Pedido de plataforma e do site trazem o preco deles.
  const regras = precosInformados ? null : await precos.precosDosProdutos(client, user.tenantId, locationId, precos.itensParaPreco(linhas));
  const rateio = regras ? precos.ratearLinhas(linhas.map((l) => ({ product_id: l.product_id, quantidade: l.quantidade, compl: precoDosComplementos(l.complementos) })), regras) : new Map();
  for (const [idx, l] of linhas.entries()) {
    const regra = regras ? regras.get(l.product_id) : null;
    const compl = precoDosComplementos(l.complementos);
    const rat = l.preco_unitario === undefined ? rateio.get(idx) : null;
    const preco = l.preco_unitario !== undefined ? l.preco_unitario : rat ? rat.preco_unitario : Number(((regra ? regra.preco_unitario : Number(mapa.get(l.product_id).preco_venda)) + compl).toFixed(2));
    const tabela = regra && regra.faixa ? Number((regra.preco_tabela + compl).toFixed(2)) : null;
    const rotulo = regra && regra.faixa ? (regra.faixa.rotulo || `${regra.faixa.quantidade_minima} un`) : null;
    // Observacao: itens com preparo (consomem insumos), com complementos ou combo; de plataforma, em qualquer item.
    const preparo = consumoDaLinha(comp, l).insumos.size > 0 || l.complementos.length > 0 || comp.combos.has(l.product_id);
    const obs = (preparo || externo || loja || opcoes.comanda) && l.observacao ? l.observacao : null;
    await client.query(
      `INSERT INTO order_items (order_id, product_id, quantidade, preco_unitario, subtotal, observacao, complementos, garcom_id, preco_tabela, faixa_rotulo) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [orderId, l.product_id, l.quantidade, preco, rat ? rat.subtotal : Number((preco * l.quantidade).toFixed(2)), obs, l.complementos.length ? JSON.stringify(l.complementos) : null, opcoes.comanda ? opcoes.comanda.garcomId || null : null, tabela, rotulo]
    );
  }
  await client.query(`INSERT INTO order_status_log (order_id, de, para, usuario_id) VALUES ($1, NULL, 'novo', $2)`, [orderId, user.id || null]);
  await logAudit(client, {
    tenantId: user.tenantId, usuarioId: user.id || null, acao: 'criar_pedido', recurso: 'orders', recursoId: orderId,
    detalhes: { numero, origem, tipo, itens: linhas.length, customer_id: customerId, cliente_novo: clienteNovo, ...(externo ? { externo_id: externo.externo_id, faltas } : {}), ...(loja ? { cupom: loja.cupomCodigo || null, pagamento_online: loja.pagamentoOnline || null } : {}) },
  });
  return { orderId, numero, clienteNovo, faltas };
}

module.exports = { criarPedido, proximoNumero, ORIGENS, FORMAS_PREVISTAS };
