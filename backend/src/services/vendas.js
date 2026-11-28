const { getOwned, isUuid } = require('../utils/tenant');
const { assertLocationAccess } = require('../utils/access');
const { logAudit } = require('../utils/audit');
const { isQuantidadeValidaParaUnidade } = require('../utils/validators');
const { HttpError } = require('../utils/http');
const lotes = require('./lotes');
const { reservadosDaLoja } = require('../utils/reservas');
const precos = require('./precos');
const formasPagamento = require('./formasPagamento');
const {
  carregarComposicao, consumoDaLinha, consumoDasLinhas, custoUnitario, validarComplementos, precoDosComplementos,
  idsDeComplementos, saldosDaLoja, faltasDoConsumo,
} = require('./consumo');

// 'online' = pago na plataforma (iFood...): so por pedido de plataforma; nao entra no dinheiro do caixa.
// voucher/outro: formas cadastradas pela empresa (sempre com forma_id). online: pago na plataforma/site.
const FORMAS_PAGAMENTO = ['pix', 'cartao_credito', 'cartao_debito', 'dinheiro', 'online', 'voucher', 'outro'];

// Junta linhas repetidas do mesmo produto (ex: 4 + 4) numa so. Antes, cada linha
// era validada contra o saldo separadamente e a venda passava do estoque.
function agruparItens(itens) {
  const porProduto = new Map();
  for (const item of itens) {
    if (!item || !isUuid(item.product_id) || !(Number(item.quantidade) > 0)) {
      throw new HttpError(400, 'cada item precisa de product_id válido e quantidade (>0)');
    }
    porProduto.set(item.product_id, (porProduto.get(item.product_id) || 0) + Number(item.quantidade));
  }
  return [...porProduto.entries()].map(([product_id, quantidade]) => ({ product_id, quantidade }));
}

// Sem o modulo Lanchonete (plano da empresa), lanche com ficha tecnica nao e vendido nem pedido: a receita baixaria
// insumos que a empresa nao gerencia mais. Produto de revenda segue normal.
async function assertReceitasPermitidas(db, user, productIds) {
  if (!user || !user.modulos || user.modulos.lanchonete !== false || productIds.length === 0) return;
  const { rows } = await db.query(
    `SELECT p.nome FROM products p WHERE p.id = ANY($1::uuid[]) AND p.tenant_id = $2
       AND EXISTS (SELECT 1 FROM product_ingredients pi WHERE pi.product_id = p.id AND pi.tenant_id = p.tenant_id)
     ORDER BY p.nome LIMIT 1`,
    [productIds, user.tenantId]
  );
  if (rows.length > 0) {
    throw new HttpError(403, `"${rows[0].nome}" é um lanche com ficha técnica e o módulo Lanchonete e cozinha não faz parte do plano da sua empresa`);
  }
}

// Registra uma venda dentro da transacao do chamador (client ja em BEGIN; quem chama faz COMMIT/ROLLBACK).
// Faz tudo: valida estoque (descontando o que esta reservado por pedidos em aberto), grava a venda e os itens,
// baixa o estoque / consome os insumos (ficha tecnica, combos e complementos: services/consumo.js), numera a comanda e audita.
// dados: { terminal_id, itens: [{ product_id, quantidade, observacao, complementos: [{ id, quantidade }] }], forma_pagamento,
//          valor_recebido, desconto, taxa_entrega, numero_pedido (fixo, vindo de um pedido), ignorar_pedido_id (pedido cuja
//          reserva vira baixa), ignorar_pedidos_ids (varios pedidos: as rodadas de uma comanda), comanda_id (comanda de origem;
//          cada item pode trazer garcom_id), taxa_servico (compoe o total), pagamentos ([{ forma, valor, valor_recebido?, entra_no_caixa?,
//          comanda_pagamento_id?, recebido_por? }]: varias formas na mesma venda; a soma TEM de fechar com o total; no lugar de
//          forma_pagamento/valor_recebido), precos_informados (pedido de plataforma: cada item traz preco_unitario, o preco cobrado pela
//          plataforma, e os complementos ja vem com o preco dela; a regra de minimo/maximo dos grupos nao se aplica),
//          sem_caixa + location_id (pedido pago no site: a venda nao passa pelo caixa; so com forma 'online'),
//          precos_do_pedido (venda que nasce de um pedido/comanda interno: cada item traz o preco ja cobrado, preco_tabela e faixa_rotulo;
//          sem isso o preco vem de services/precos.js: preco da loja + faixa de quantidade; item pode trazer faixa_id para faixa manual) }
async function registrarVenda(client, user, dados) {
  const { terminal_id, itens, forma_pagamento, valor_recebido } = dados;
  const descontoInformado = Number(dados.desconto || 0);
  const taxaEntrega = Number(dados.taxa_entrega || 0);
  const taxaServico = Number(Number(dados.taxa_servico || 0).toFixed(2));
  const usaPagamentos = Array.isArray(dados.pagamentos) && dados.pagamentos.length > 0;
  if (!(descontoInformado >= 0)) throw new HttpError(400, 'desconto deve ser um valor em reais (0 ou mais)');
  if (!(taxaServico >= 0)) throw new HttpError(400, 'taxa de serviço inválida');
  const semCaixa = !!dados.sem_caixa;
  if (semCaixa && (usaPagamentos || forma_pagamento !== 'online')) throw new HttpError(400, 'venda sem caixa só para pedido pago online');
  if ((!terminal_id && !semCaixa) || !Array.isArray(itens) || itens.length === 0 || (!forma_pagamento && !usaPagamentos)) {
    throw new HttpError(400, 'terminal_id, itens (não vazio) e forma_pagamento são obrigatórios');
  }
  if (!usaPagamentos) {
    if (!FORMAS_PAGAMENTO.includes(forma_pagamento)) throw new HttpError(400, 'forma_pagamento inválida');
    if (forma_pagamento === 'online' && !dados.precos_informados) throw new HttpError(400, 'forma_pagamento inválida');
  }
  const itensAgrupados = agruparItens(itens);
  const ignorarIds = dados.ignorar_pedidos_ids && dados.ignorar_pedidos_ids.length ? dados.ignorar_pedidos_ids : (dados.ignorar_pedido_id ? [dados.ignorar_pedido_id] : []);
  const deReserva = ignorarIds.length > 0; // a reserva dos pedidos ignorados vira baixa: a venda vem de pedido(s) ja aceito(s)
  // Linhas como vieram do PDV (mesmo produto com observacoes ou complementos diferentes vira linhas separadas).
  const linhas = itens.map((i) => ({
    product_id: i.product_id, quantidade: Number(i.quantidade), observacao: String(i.observacao || '').trim().slice(0, 200),
    garcom_id: isUuid(i.garcom_id) ? i.garcom_id : null, faixa_id: isUuid(i.faixa_id) ? i.faixa_id : null,
    preco_informado: (dados.precos_informados || dados.precos_do_pedido) && Number.isFinite(Number(i.preco_unitario)) ? Number(i.preco_unitario) : null,
    preco_tabela_informado: (dados.precos_informados || dados.precos_do_pedido) && i.preco_tabela !== undefined && i.preco_tabela !== null && Number.isFinite(Number(i.preco_tabela)) ? Number(i.preco_tabela) : null,
    faixa_rotulo_informado: (dados.precos_informados || dados.precos_do_pedido) && i.faixa_rotulo ? String(i.faixa_rotulo) : null,
    // pedido/comanda interno com pack fechado: o subtotal exato da linha (o preco unitario e medio, com 4 casas)
    subtotal_informado: dados.precos_do_pedido && i.subtotal !== undefined && i.subtotal !== null && Number.isFinite(Number(i.subtotal)) ? Number(i.subtotal) : null,
    complementos_pedidos: Array.isArray(i.complementos) ? i.complementos : [],
  }));

  let locationId;
  let cashSessionId = null;
  if (semCaixa) {
    const local = await getOwned(client, 'locations', dados.location_id, user.tenantId, { columns: 'id, ativo' });
    if (!local.ativo) throw new HttpError(400, 'este local está inativo');
    locationId = local.id;
    assertLocationAccess(user, locationId, 'vender neste local');
  } else {
    const terminal = await getOwned(client, 'terminals', terminal_id, user.tenantId, { columns: 'id, location_id, ativo' });
    if (!terminal.ativo) throw new HttpError(400, 'terminal inativo');
    const register = await client.query(
      `SELECT cr.id, l.ativo AS location_ativo
       FROM cash_registers cr JOIN locations l ON l.id = $3
       WHERE cr.terminal_id = $1 AND cr.tenant_id = $2`,
      [terminal_id, user.tenantId, terminal.location_id]
    );
    if (register.rows.length === 0) throw new HttpError(404, 'terminal sem caixa configurado');
    if (!register.rows[0].location_ativo) throw new HttpError(400, 'o local deste terminal está inativo');
    locationId = terminal.location_id;
    assertLocationAccess(user, locationId, 'vender neste terminal');

    // Nao e possivel registrar venda com o caixa fechado
    const session = await client.query(
      `SELECT id FROM cash_sessions WHERE cash_register_id = $1 AND tenant_id = $2 AND fechado_em IS NULL FOR UPDATE`,
      [register.rows[0].id, user.tenantId]
    );
    if (session.rows.length === 0) {
      throw new HttpError(400, 'caixa fechado: abra o caixa antes de registrar vendas');
    }
    cashSessionId = session.rows[0].id;
  }

  // Carrega e trava os produtos vendidos (sempre em ordem de id, como nas movimentacoes de estoque)
  const productIds = itensAgrupados.map((i) => i.product_id);
  const products = await client.query(
    `SELECT id, nome, unidade, preco_venda, preco_custo, ativo FROM products
     WHERE id = ANY($1::uuid[]) AND tenant_id = $2 ORDER BY id FOR UPDATE`,
    [productIds, user.tenantId]
  );
  const productMap = new Map(products.rows.map((p) => [p.id, p]));
  // Pedido ja aceito antes de o modulo ser desligado ainda pode ser finalizado (a reserva ja existe).
  if (!deReserva) await assertReceitasPermitidas(client, user, productIds);
  for (const item of itensAgrupados) {
    const produto = productMap.get(item.product_id);
    if (!produto || !produto.ativo) {
      throw new HttpError(400, `produto ${item.product_id} não encontrado ou inativo`);
    }
    if (!isQuantidadeValidaParaUnidade(item.quantidade, produto.unidade)) {
      throw new HttpError(400, `"${produto.nome}" e vendido em ${produto.unidade} e so aceita quantidade inteira`);
    }
  }

  // Composicao (fichas, combos, complementos) e complementos validados de cada linha.
  const comp = await carregarComposicao(client, user.tenantId, productIds, idsDeComplementos(linhas.map((l) => ({ complementos: l.complementos_pedidos }))));
  for (const l of linhas) {
    l.complementos = validarComplementos(comp, l.product_id, l.complementos_pedidos, { validarGrupos: !dados.precos_informados && !deReserva });
    // Preco do complemento que veio da plataforma (o do iFood pode ser diferente do cadastro).
    if (dados.precos_informados) {
      for (const c of l.complementos) {
        const vindo = l.complementos_pedidos.find((x) => x.id === c.id);
        if (vindo && Number.isFinite(Number(vindo.preco))) c.preco = Number(vindo.preco);
      }
    }
  }

  // Preco: o da LOJA do terminal + faixa de quantidade (services/precos.js) + complementos; ou o informado (plataforma, site, pedido
  // ou comanda internos: ja inclui os complementos). Produto que a loja nao vende e recusado.
  const usaInformado = !!(dados.precos_informados || dados.precos_do_pedido);
  const regras = usaInformado ? null : await precos.precosDosProdutos(client, user.tenantId, locationId, precos.itensParaPreco(linhas));
  // pack fechado (12 por R$ 50,00): o total exato do produto e repartido nas linhas dele
  const rateio = regras ? precos.ratearLinhas(linhas.map((l) => ({ product_id: l.product_id, quantidade: l.quantidade, compl: precoDosComplementos(l.complementos) })), regras) : new Map();
  const linhasComPreco = linhas.map((l, idx) => {
    const compl = precoDosComplementos(l.complementos);
    const regra = regras ? regras.get(l.product_id) : null;
    const rat = rateio.get(idx);
    const preco = l.preco_informado !== null ? l.preco_informado : rat ? rat.preco_unitario : Number((regra.preco_unitario + compl).toFixed(2));
    const comFaixa = regra && regra.faixa;
    const subtotal = rat ? rat.subtotal : l.subtotal_informado !== null && l.subtotal_informado !== undefined ? l.subtotal_informado : Number((preco * l.quantidade).toFixed(2));
    return {
      ...l, preco_unitario: preco, custo_unitario: custoUnitario(comp, l.product_id, l.complementos), subtotal,
      preco_tabela: comFaixa ? Number((regra.preco_tabela + compl).toFixed(2)) : l.preco_tabela_informado,
      faixa_rotulo: comFaixa ? (regra.faixa.rotulo || `${regra.faixa.quantidade_minima} un`) : l.faixa_rotulo_informado,
    };
  });
  const subtotalVenda = Number(linhasComPreco.reduce((s, l) => s + l.subtotal, 0).toFixed(2));
  const desconto = Number(descontoInformado.toFixed(2));
  if (desconto >= subtotalVenda) {
    throw new HttpError(400, `desconto (${desconto}) deve ser menor que o subtotal da venda (${subtotalVenda})`);
  }
  const total = Number((subtotalVenda - desconto + taxaEntrega + taxaServico).toFixed(2));

  let troco = null;
  let valorRecebidoFinal = null;
  // Formas de pagamento da venda (sale_payments): as informadas (varias) ou a unica de sempre.
  let pagamentosFinal = null;
  let formaPredominante = forma_pagamento;
  if (usaPagamentos) {
    pagamentosFinal = dados.pagamentos.map((p) => {
      const valor = Number(Number(p && p.valor).toFixed(2));
      if (!p || !FORMAS_PAGAMENTO.includes(p.forma) || (p.forma === 'online' && !dados.precos_informados) || !(valor > 0)) throw new HttpError(400, 'pagamento inválido: informe forma e valor (> 0) de cada parte');
      let recebido = null; let trocoP = null;
      if (p.forma === 'dinheiro' && p.valor_recebido !== undefined && p.valor_recebido !== null && p.valor_recebido !== '') {
        recebido = Number(Number(p.valor_recebido).toFixed(2));
        if (!(recebido >= valor)) throw new HttpError(400, `valor recebido em dinheiro (${recebido}) deve ser maior ou igual à parte paga em dinheiro (${valor})`);
        trocoP = Number((recebido - valor).toFixed(2));
      }
      return { forma: p.forma, forma_id: p.forma_id || null, valor, valor_recebido: recebido, troco: trocoP, comanda_pagamento_id: p.comanda_pagamento_id || null, recebido_por: p.recebido_por || null, entra_no_caixa: p.entra_no_caixa !== false };
    });
    const somaCent = pagamentosFinal.reduce((x, p) => x + Math.round(p.valor * 100), 0);
    if (somaCent !== Math.round(total * 100)) throw new HttpError(400, `a soma dos pagamentos (${(somaCent / 100).toFixed(2)}) deve ser igual ao total da venda (${total.toFixed(2)})`);
    // forma predominante (maior valor; empate = a ultima): continua em sales.forma_pagamento por compatibilidade.
    formaPredominante = pagamentosFinal.reduce((m, p) => (p.valor >= m.valor ? p : m), pagamentosFinal[0]).forma;
    const dinheiroCaixa = pagamentosFinal.filter((p) => p.forma === 'dinheiro' && p.entra_no_caixa && p.valor_recebido !== null);
    if (dinheiroCaixa.length > 0) {
      valorRecebidoFinal = Number(dinheiroCaixa.reduce((x, p) => x + p.valor_recebido, 0).toFixed(2));
      troco = Number(dinheiroCaixa.reduce((x, p) => x + p.troco, 0).toFixed(2));
    }
  } else if (forma_pagamento === 'dinheiro') {
    // Pedido de plataforma cobrado em dinheiro sem "troco para": o cliente paga o valor exato.
    const semValor = valor_recebido === undefined || valor_recebido === null || valor_recebido === '';
    const recebido = dados.precos_informados && semValor ? total : Number(valor_recebido);
    if (!(recebido >= total)) {
      throw new HttpError(400, `valor recebido (${recebido}) deve ser maior ou igual ao total (${total})`);
    }
    valorRecebidoFinal = recebido;
    troco = Number((recebido - total).toFixed(2));
  }
  // venda paga no site (sem caixa): o valor nao entra em nenhum caixa
  if (!usaPagamentos) pagamentosFinal = [{ forma: forma_pagamento, forma_id: dados.forma_id || null, valor: total, valor_recebido: valorRecebidoFinal, troco, comanda_pagamento_id: null, recebido_por: null, entra_no_caixa: !semCaixa }];

  // Forma cadastrada de cada pagamento (Configuracoes -> Formas de pagamento) e a taxa deste momento (fica gravada na venda).
  pagamentosFinal = await formasPagamento.resolverPagamentos(client, user.tenantId, pagamentosFinal);
  if (!usaPagamentos) formaPredominante = pagamentosFinal[0].forma;
  else formaPredominante = pagamentosFinal.reduce((m, p) => (p.valor >= m.valor ? p : m), pagamentosFinal[0]).forma;

  // Consumo total da venda (produtos com estoque proprio e insumos), validado contra o disponivel DA LOJA do terminal:
  // saldo menos o reservado por pedidos em aberto (a reserva do pedido que esta sendo finalizado vira baixa).
  const consumoPorLinha = linhasComPreco.map((l) => consumoDaLinha(comp, l));
  const consumoTotal = consumoDasLinhas(comp, linhasComPreco);
  if (!deReserva && user.modulos && user.modulos.lanchonete === false && consumoTotal.insumos.size > 0) {
    throw new HttpError(403, 'há item que consome insumos (lanche, combo ou adicional) e o módulo Lanchonete e cozinha não faz parte do plano da sua empresa');
  }
  const reservados = await reservadosDaLoja(client, user.tenantId, locationId, ignorarIds);
  const disponivel = await saldosDaLoja(client, user.tenantId, locationId, consumoTotal, reservados, true);
  const faltas = await faltasDoConsumo(client, user.tenantId, consumoTotal, disponivel, comp);
  // Venda feita SEM INTERNET (ja aconteceu): entra mesmo sem estoque no sistema; a baixa vai so ate zero e fica o aviso.
  const offline = dados.offline || null;
  if (faltas.length > 0 && !offline) {
    const f = faltas[0];
    throw new HttpError(400, f.tipo === 'produto'
      ? `estoque insuficiente de "${f.nome}" nesta loja (disponível: ${f.disponivel}, necessário: ${f.necessario})`
      : `${f.nome}: necessário ${f.necessario}${f.unidade}, disponível nesta loja ${f.disponivel}${f.unidade}`);
  }

  // Tudo validado: grava a venda com o proximo numero sequencial da empresa
  // (o lock de transacao serializa vendas simultaneas so na hora de numerar).
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('sales:' || $1::text))`, [user.tenantId]);
  const proximo = await client.query(
    `SELECT COALESCE(MAX(numero), 0) + 1 AS numero FROM sales WHERE tenant_id = $1`,
    [user.tenantId]
  );
  const numero = proximo.rows[0].numero;
  // Numero do pedido (comanda) da loja: so quando a loja usa comanda e a venda tem preparo (consome insumos: lanche,
  // combo com lanche ou adicional). O UPSERT trava a linha do contador e serializa pedidos simultaneos; o contador
  // reinicia na abertura do caixa de um novo turno.
  let numeroPedido = null;
  const lojaComanda = await client.query(`SELECT usa_comanda FROM locations WHERE id = $1`, [locationId]);
  if (dados.numero_pedido) {
    numeroPedido = Number(dados.numero_pedido);
  } else if (lojaComanda.rows[0] && lojaComanda.rows[0].usa_comanda && consumoTotal.insumos.size > 0) {
    const cont = await client.query(
      `INSERT INTO location_order_counters (location_id, tenant_id, ultimo) VALUES ($1, $2, 1)
       ON CONFLICT (location_id) DO UPDATE SET ultimo = location_order_counters.ultimo + 1 RETURNING ultimo`,
      [locationId, user.tenantId]
    );
    numeroPedido = cont.rows[0].ultimo;
  }
  const sale = await client.query(
    `INSERT INTO sales (tenant_id, numero, location_id, terminal_id, cash_session_id, operador_id, forma_pagamento,
                        valor_recebido, troco, subtotal, desconto, total, status, numero_pedido, taxa_entrega, comanda_id, taxa_servico,
                        criado_em, offline_id, offline_sincronizada_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'concluida', $13, $14, $15, $16,
             COALESCE($17::timestamptz, now()), $18, CASE WHEN $17::timestamptz IS NULL THEN NULL ELSE now() END)
     RETURNING id, numero, subtotal, desconto, total, troco, forma_pagamento, criado_em`,
    [user.tenantId, numero, locationId, semCaixa ? null : terminal_id, cashSessionId, offline && offline.operador_id ? offline.operador_id : user.id, formaPredominante,
      valorRecebidoFinal, troco, subtotalVenda, desconto, total, numeroPedido, taxaEntrega, dados.comanda_id || null, taxaServico,
      offline ? offline.criado_em : null, offline ? offline.id : (isUuid(dados.chave) ? dados.chave : null)]
  );
  const saleId = sale.rows[0].id;
  // Casa de shows: venda no setor de um evento aberto fica ligada ao evento (PDV, comanda de pista, pedido).
  const evento = await client.query(`SELECT id FROM eventos WHERE tenant_id = $1 AND location_id = $2 AND status = 'aberto'`, [user.tenantId, locationId]);
  if (evento.rows.length) await client.query(`UPDATE sales SET evento_id = $1 WHERE id = $2`, [evento.rows[0].id, saleId]);
  for (const p of pagamentosFinal) {
    await client.query(
      `INSERT INTO sale_payments (tenant_id, sale_id, forma, valor, valor_recebido, troco, comanda_pagamento_id, recebido_por, entra_no_caixa,
                                 forma_id, taxa_pct, taxa_fixa, taxa_valor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [user.tenantId, saleId, p.forma, p.valor, p.valor_recebido, p.troco, p.comanda_pagamento_id, p.recebido_por, p.entra_no_caixa,
        p.forma_id, p.taxa_pct, p.taxa_fixa, p.taxa_valor]
    );
  }

  const peps = await lotes.usaPeps(client, user.tenantId);
  const faltasOffline = []; // venda sem internet: o que foi vendido sem estoque no sistema
  for (let k = 0; k < linhasComPreco.length; k++) {
    const item = linhasComPreco[k];
    const consumo = consumoPorLinha[k];
    let ajustePeps = 0; // PEPS: diferenca entre o custo dos lotes consumidos e o custo atual dos produtos (ja somado em item.custo_unitario)
    // Observacao: itens com preparo (consomem insumos) ou com complementos; e os de plataforma.
    const guardaObs = consumo.insumos.size > 0 || item.complementos.length > 0 || comp.combos.has(item.product_id) || dados.precos_informados;
    const saleItem = await client.query(
      `INSERT INTO sale_items (tenant_id, sale_id, product_id, quantidade, preco_unitario, custo_unitario, subtotal, observacao, complementos, garcom_id, preco_tabela, faixa_rotulo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [user.tenantId, saleId, item.product_id, item.quantidade, item.preco_unitario, peps ? item.custo_unitario : Number(Number(item.custo_unitario).toFixed(2)), item.subtotal,
        guardaObs && item.observacao ? item.observacao : null, item.complementos.length ? JSON.stringify(item.complementos) : null, item.garcom_id,
        item.preco_tabela, item.faixa_rotulo]
    );
    // Produtos com estoque proprio (o vendido, os componentes do combo, os complementos que sao produto).
    for (const [productId, qPedida] of consumo.produtos) {
      let q = qPedida;
      if (offline) {
        // sem estoque no sistema: baixa so o que existe (o saldo nunca fica negativo) e anota a falta
        const atual = Number((await client.query(`SELECT saldo FROM stock_balances WHERE product_id = $1 AND location_id = $2 AND tenant_id = $3 FOR UPDATE`, [productId, locationId, user.tenantId])).rows[0]?.saldo || 0);
        q = Math.max(0, Math.min(qPedida, atual));
        if (qPedida - q > 0.0005) faltasOffline.push({ tipo: 'produto', id: productId, quantidade: Number((qPedida - q).toFixed(3)) });
        if (q <= 0.0005) continue;
      }
      await client.query(
        `UPDATE stock_balances SET saldo = saldo - $1 WHERE product_id = $2 AND location_id = $3 AND tenant_id = $4`,
        [q, productId, locationId, user.tenantId]
      );
      let custoMov = null;
      if (peps) {
        const b = await lotes.baixar(client, { tenantId: user.tenantId, productId, locationId, qtd: q });
        ajustePeps += b.custoTotal - b.referencia;
        custoMov = b.custoUnitario;
      }
      await client.query(
        `INSERT INTO stock_movements (tenant_id, product_id, tipo, quantidade, location_origem_id, location_destino_id, motivo, usuario_id, sale_id, custo_unitario)
         VALUES ($1, $2, 'saida', $3, $4, NULL, $5, $6, $7, $8)`,
        [user.tenantId, productId, q, locationId, productId === item.product_id ? `Venda nº ${numero}` : `Venda nº ${numero} (${productMap.get(item.product_id).nome})`, user.id, saleId, custoMov]
      );
    }
    if (peps && Math.abs(ajustePeps) > 0.00005) {
      await client.query(`UPDATE sale_items SET custo_unitario = custo_unitario + $1 WHERE id = $2`, [Number((ajustePeps / item.quantidade).toFixed(4)), saleItem.rows[0].id]);
    }
    // Insumos (ficha tecnica do lanche, dos componentes do combo e dos adicionais), ligados ao item da venda.
    for (const [ingredientId, consumidoPedido] of consumo.insumos) {
      let consumido = consumidoPedido;
      if (offline) {
        const atual = Number((await client.query(`SELECT saldo FROM ingredient_balances WHERE ingredient_id = $1 AND location_id = $2 AND tenant_id = $3 FOR UPDATE`, [ingredientId, locationId, user.tenantId])).rows[0]?.saldo || 0);
        consumido = Math.max(0, Math.min(consumidoPedido, atual));
        if (consumidoPedido - consumido > 0.0005) faltasOffline.push({ tipo: 'insumo', id: ingredientId, quantidade: Number((consumidoPedido - consumido).toFixed(3)) });
        if (consumido <= 0.0005) continue;
      }
      await client.query(
        `UPDATE ingredient_balances SET saldo = saldo - $1 WHERE ingredient_id = $2 AND location_id = $3 AND tenant_id = $4`,
        [consumido, ingredientId, locationId, user.tenantId]
      );
      await client.query(
        `INSERT INTO ingredient_consumptions (tenant_id, sale_item_id, ingredient_id, quantidade_consumida, location_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [user.tenantId, saleItem.rows[0].id, ingredientId, consumido, locationId]
      );
    }
  }

  // Venda sem internet que vendeu sem estoque no sistema: guarda o aviso (nomes e quantidades somadas) para conferir.
  let avisoFaltas = null;
  if (faltasOffline.length) {
    const soma = new Map();
    for (const f of faltasOffline) { const k = `${f.tipo}:${f.id}`; soma.set(k, { ...f, quantidade: Number(((soma.get(k)?.quantidade || 0) + f.quantidade).toFixed(3)) }); }
    const lista = [...soma.values()];
    const nomesP = new Map((await client.query(`SELECT id, nome, unidade FROM products WHERE id = ANY($1::uuid[])`, [lista.filter((f) => f.tipo === 'produto').map((f) => f.id)])).rows.map((r) => [r.id, r]));
    const nomesI = new Map((await client.query(`SELECT id, nome, unidade FROM ingredients WHERE id = ANY($1::uuid[])`, [lista.filter((f) => f.tipo === 'insumo').map((f) => f.id)])).rows.map((r) => [r.id, r]));
    avisoFaltas = lista.map((f) => { const n = (f.tipo === 'produto' ? nomesP : nomesI).get(f.id) || {}; return { tipo: f.tipo, id: f.id, nome: n.nome || '?', unidade: n.unidade || '', quantidade: f.quantidade }; });
    await client.query(`UPDATE sales SET offline_faltas = $2 WHERE id = $1`, [saleId, JSON.stringify(avisoFaltas)]);
  }

  await logAudit(client, {
    tenantId: user.tenantId,
    usuarioId: user.id,
    acao: 'venda',
    recurso: 'sales',
    recursoId: saleId,
    detalhes: { numero, numero_pedido: numeroPedido, subtotal: subtotalVenda, desconto, total, forma_pagamento: formaPredominante,
      ...(offline ? { sem_internet: true, feita_em: offline.criado_em, ...(avisoFaltas ? { vendida_sem_estoque: avisoFaltas.map((f) => `${f.quantidade} ${f.unidade} ${f.nome}`) } : {}) } : {}), ...(usaPagamentos ? { pagamentos: pagamentosFinal.map((p) => ({ forma: p.forma, valor: p.valor })) } : {}), ...(taxaServico > 0 ? { taxa_servico: taxaServico } : {}) },
  });

  return {
    id: saleId,
    numero,
    numero_pedido: numeroPedido,
    subtotal: subtotalVenda,
    desconto,
    taxa_entrega: taxaEntrega,
    taxa_servico: taxaServico,
    total,
    troco,
    forma_pagamento: formaPredominante,
    pagamentos: pagamentosFinal.map((p) => ({ forma: p.forma, valor: p.valor, entra_no_caixa: p.entra_no_caixa })),
    criado_em: sale.rows[0].criado_em,
    ...(offline ? { offline_faltas: avisoFaltas } : {}),
  };
}

module.exports = { registrarVenda, agruparItens, assertReceitasPermitidas, FORMAS_PAGAMENTO };
