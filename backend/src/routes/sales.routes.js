const express = require('express');
const pool = require('../db/pool');
const { requireArea } = require('../middleware/permissions');
const { logAudit } = require('../utils/audit');
const { getOwned, isUuid } = require('../utils/tenant');
const { assertLocationAccess, filtroLocais, canCancelSales } = require('../utils/access');
const autorizacaoCancelamento = require('../services/autorizacaoCancelamento');
const { isQuantidadeValidaParaUnidade } = require('../utils/validators');
const { HttpError } = require('../utils/http');
const lotes = require('../services/lotes');
const { configEfetiva } = require('../utils/cupom');
const { registrarVenda } = require('../services/vendas');
const { estornarRecebimentosDaVenda } = require('../services/recebimentos');
const fiscal = require('../services/fiscal');

const router = express.Router();
// voucher/outro: formas cadastradas pela empresa (com forma_id; a validacao da forma e feita em registrarVenda)
const FORMAS_PAGAMENTO = ['pix', 'cartao_credito', 'cartao_debito', 'dinheiro', 'voucher', 'outro'];
const MAX_FORMAS_PDV = 6;

// Pagamento misto do PDV. O front e cliente nao confiavel: so passam forma, valor e valor_recebido (dinheiro). Tudo o que e do fluxo do garcom
// (entra_no_caixa, comanda_pagamento_id, recebido_por) e descartado: no PDV todo dinheiro entra no caixa e quem recebeu e o operador.
function pagamentosDoPdv(body, user) {
  const lista = body.pagamentos;
  if (!Array.isArray(lista) || lista.length < 1) throw new HttpError(400, 'informe ao menos uma forma de pagamento');
  if (lista.length > MAX_FORMAS_PDV) throw new HttpError(400, `no máximo ${MAX_FORMAS_PDV} formas de pagamento por venda`);
  const temPar = (body.forma_pagamento !== undefined && body.forma_pagamento !== null && body.forma_pagamento !== '') || (body.valor_recebido !== undefined && body.valor_recebido !== null && body.valor_recebido !== '');
  if (temPar) throw new HttpError(400, 'envie "pagamentos" OU forma_pagamento/valor_recebido, não os dois');
  const dinheiroEm2Casas = (v) => Number.isFinite(v) && Math.round(v * 100) / 100 === v;
  return lista.map((p, i) => {
    const n = i + 1;
    if (!p || typeof p !== 'object') throw new HttpError(400, `pagamento ${n} inválido`);
    if (!FORMAS_PAGAMENTO.includes(p.forma)) throw new HttpError(400, `pagamento ${n}: forma inválida (use uma das formas de pagamento da empresa)`);
    const valor = Number(p.valor);
    if (!(valor > 0)) throw new HttpError(400, `pagamento ${n}: o valor deve ser maior que zero`);
    if (!dinheiroEm2Casas(valor)) throw new HttpError(400, `pagamento ${n}: o valor deve ter no máximo 2 casas decimais`);
    let recebido = null;
    if (p.forma === 'dinheiro') {
      const informado = p.valor_recebido !== undefined && p.valor_recebido !== null && p.valor_recebido !== '';
      recebido = informado ? Number(p.valor_recebido) : valor;
      if (!dinheiroEm2Casas(recebido)) throw new HttpError(400, `pagamento ${n}: o valor recebido deve ter no máximo 2 casas decimais`);
      if (Math.round(recebido * 100) < Math.round(valor * 100)) throw new HttpError(400, `pagamento ${n}: o valor recebido em dinheiro deve ser maior ou igual ao valor desta forma`);
    }
    return { forma: p.forma, forma_id: p.forma_id || null, valor, valor_recebido: recebido, entra_no_caixa: true, recebido_por: user.id };
  });
}


router.post('/sales', requireArea('Vendas'), async (req, res) => {
  const body = req.body || {};
  // chave: identificador da venda gerado no PDV. Se a internet cair no meio do envio, o PDV guarda a venda com a MESMA chave
  // e manda de novo depois: ela nunca entra duas vezes.
  if (isUuid(body.chave)) {
    const ja = (await pool.query(`SELECT id, numero, total, criado_em FROM sales WHERE tenant_id = $1 AND offline_id = $2`, [req.user.tenantId, body.chave])).rows[0];
    if (ja) return res.json({ ...ja, ja_existia: true });
  }
  const descontoInformado = Number(body.desconto || 0);
  if (descontoInformado > 0 && !(req.user.areas && req.user.areas.Desconto)) {
    return res.status(403).json({ erro: 'Seu usuário não tem permissão para dar desconto' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const misto = body.pagamentos !== undefined && body.pagamentos !== null;
    const venda = await registrarVenda(client, req.user, {
      terminal_id: body.terminal_id, itens: body.itens, desconto: descontoInformado, chave: isUuid(body.chave) ? body.chave : null,
      ...(misto ? { pagamentos: pagamentosDoPdv(body, req.user) } : { forma_pagamento: body.forma_pagamento, forma_id: body.forma_id || null, valor_recebido: body.valor_recebido }),
    });
    await client.query('COMMIT');
    res.status(201).json(venda);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// PDV SEM INTERNET: venda feita offline e enviada quando a internet volta. Mesmo corpo do POST /sales, com:
//  - offline: { id (uuid gerado no PDV), criado_em (hora real da venda), operador_id (quem vendeu) }
//  - itens com preco_unitario / preco_tabela / faixa_rotulo / subtotal: o preco cobrado na hora (mudar o preco depois nao altera).
// A mesma venda nunca entra duas vezes (offline_id). Sem estoque no sistema: entra assim mesmo e devolve o aviso (offline_faltas).
router.post('/sales/offline', requireArea('Vendas'), async (req, res) => {
  const body = req.body || {};
  const off = body.offline || {};
  if (!isUuid(off.id)) throw new HttpError(400, 'venda offline sem identificador');
  const ja = (await pool.query(`SELECT id, numero, total, criado_em FROM sales WHERE tenant_id = $1 AND offline_id = $2`, [req.user.tenantId, off.id])).rows[0];
  if (ja) return res.json({ ...ja, ja_existia: true });
  const descontoInformado = Number(body.desconto || 0);
  if (descontoInformado > 0 && !(req.user.areas && req.user.areas.Desconto)) {
    return res.status(403).json({ erro: 'Seu usuário não tem permissão para dar desconto' });
  }
  // hora real da venda (nunca no futuro: relogio do computador adiantado vira "agora")
  let criadoEm = new Date(off.criado_em);
  if (Number.isNaN(criadoEm.getTime())) throw new HttpError(400, 'hora da venda offline inválida');
  if (criadoEm.getTime() > Date.now()) criadoEm = new Date();
  // quem vendeu (o login pode ter expirado e outra pessoa entrou): precisa ser usuario ativo da empresa
  let operadorId = req.user.id;
  if (off.operador_id && off.operador_id !== req.user.id) {
    const op = isUuid(off.operador_id) ? (await pool.query(`SELECT id FROM users WHERE id = $1 AND tenant_id = $2`, [off.operador_id, req.user.tenantId])).rows[0] : null;
    if (op) operadorId = op.id;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const misto = body.pagamentos !== undefined && body.pagamentos !== null;
    const venda = await registrarVenda(client, req.user, {
      terminal_id: body.terminal_id, itens: body.itens, desconto: descontoInformado, precos_do_pedido: true,
      offline: { id: off.id, criado_em: criadoEm.toISOString(), operador_id: operadorId },
      ...(misto ? { pagamentos: pagamentosDoPdv(body, req.user) } : { forma_pagamento: body.forma_pagamento, forma_id: body.forma_id || null, valor_recebido: body.valor_recebido }),
    });
    await client.query('COMMIT');
    res.status(201).json(venda);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505' && String(err.constraint || '').includes('offline')) {
      const r = (await pool.query(`SELECT id, numero, total, criado_em FROM sales WHERE tenant_id = $1 AND offline_id = $2`, [req.user.tenantId, off.id])).rows[0];
      if (r) return res.json({ ...r, ja_existia: true });
    }
    throw err;
  } finally {
    client.release();
  }
});

// Dados que o PDV guarda no computador para vender SEM INTERNET (alem do catalogo, que vem de /products/search?catalogo=1):
// codigos de barras de pack, formas de pagamento ativas, dados do cupom da loja e do terminal.
router.get('/pdv/offline/dados', requireArea('Vendas'), async (req, res) => {
  const t = await getOwned(pool, 'terminals', req.query.terminal_id, req.user.tenantId, { columns: 'id, nome, location_id' });
  assertLocationAccess(req.user, t.location_id, 'vender neste local');
  const loja = (await pool.query(
    `SELECT l.id, l.nome, l.usa_comanda, l.cupom_config, tn.nome AS empresa_nome FROM locations l JOIN tenants tn ON tn.id = l.tenant_id WHERE l.id = $1`, [t.location_id]
  )).rows[0];
  const packs = (await pool.query(
    `SELECT DISTINCT ON (f.ean_pack) f.ean_pack AS ean, f.product_id, f.id AS faixa_id, f.quantidade_minima
     FROM produto_faixas f WHERE f.tenant_id = $1 AND f.ativo AND f.ean_pack IS NOT NULL AND (f.location_id = $2 OR f.location_id IS NULL)
     ORDER BY f.ean_pack, (f.location_id IS NULL)`, [req.user.tenantId, t.location_id]
  )).rows;
  const formas = await require('../services/formasPagamento').listar(pool, req.user.tenantId, { ativas: true });
  res.json({
    gerado_em: new Date().toISOString(), terminal: { id: t.id, nome: t.nome }, loja: { id: loja.id, nome: loja.nome, usa_comanda: loja.usa_comanda },
    empresa_nome: loja.empresa_nome, cupom_config: configEfetiva(loja.cupom_config), packs, formas,
  });
});

// Vendas sem internet que entraram sem estoque no sistema (aviso para conferir o estoque).
router.get('/sales/offline/avisos', requireArea('Vendas'), async (req, res) => {
  const locais = filtroLocais(req.user, req.query.location_id || null);
  const { rows } = await pool.query(
    `SELECT s.id, s.numero, s.criado_em, s.offline_sincronizada_em, s.offline_faltas, l.nome AS location_nome
     FROM sales s JOIN locations l ON l.id = s.location_id
     WHERE s.tenant_id = $1 AND s.offline_faltas IS NOT NULL AND s.status = 'concluida'
       AND s.offline_sincronizada_em > now() - interval '30 days' AND ($2::uuid[] IS NULL OR s.location_id = ANY($2::uuid[]))
     ORDER BY s.criado_em DESC LIMIT 100`,
    [req.user.tenantId, locais]
  );
  res.json(rows);
});

// Cancela uma venda devolvendo o estoque (produtos e insumos) ao local da venda.
// So enquanto o caixa da venda estiver aberto, para nao alterar um fechamento ja conferido.
router.post('/sales/:id/cancel', requireArea('Vendas'), async (req, res) => {
  const motivo = String((req.body && req.body.motivo) || '').trim();
  if (motivo.length < 3) throw new HttpError(400, 'motivo do cancelamento é obrigatório (mínimo 3 caracteres)');
  // Sem a permissao "Cancelar vendas": um administrador/gerente da empresa (ou o Master) autoriza com a propria senha.
  let autorizador = null;
  if (!canCancelSales(req.user)) {
    const autorizacao = req.body && req.body.autorizacao;
    if (!autorizacao) {
      throw new HttpError(403, 'seu usuário não tem permissão para cancelar vendas: peça a autorização de um administrador ou gerente', { precisa_autorizacao: true });
    }
    const loc = (await pool.query(`SELECT location_id FROM sales WHERE id = $1 AND tenant_id = $2`, [isUuid(req.params.id) ? req.params.id : null, req.user.tenantId])).rows[0];
    if (!loc) throw new HttpError(404, 'venda não encontrada');
    autorizador = await autorizacaoCancelamento.verificar(pool, {
      tenantId: req.user.tenantId, solicitanteId: req.user.id, locationId: loc.location_id, autorizacao,
      reautenticarTotp: require('./auth.routes').reautenticarTotp,
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const sale = await getOwned(client, 'sales', req.params.id, req.user.tenantId, {
      columns: 'id, numero, status, location_id, cash_session_id, total',
      lock: true,
    });
    if (sale.status !== 'concluida') throw new HttpError(400, 'esta venda já foi cancelada');
    assertLocationAccess(req.user, sale.location_id, 'cancelar vendas deste local');

    // Venda de pedido pago no site nao tem caixa (sem fechamento a proteger).
    const session = sale.cash_session_id ? await client.query(
      `SELECT fechado_em FROM cash_sessions WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [sale.cash_session_id, req.user.tenantId]
    ) : { rows: [{ fechado_em: null }] };
    if (session.rows[0].fechado_em) {
      throw new HttpError(400, 'o caixa desta venda já foi fechado; não e possível cancelá-la');
    }

    // Nota fiscal da venda: cancela na SEFAZ antes de estornar. Fora do prazo (a SEFAZ recusa), a venda cancela assim mesmo
    // e a nota fica pendente de devolucao; sem resposta da SEFAZ, a venda nao cancela (tentar de novo).
    const nota = await fiscal.cancelarNotaDaVenda(req.user, sale.id, sale.numero, motivo,
      { simular: process.env.FISCAL_SIMULADOR === '1' && req.body && req.body.simular_nota ? String(req.body.simular_nota) : undefined });

    const itens = await client.query(
      `SELECT si.id, si.product_id, si.quantidade FROM sale_items si
       WHERE si.sale_id = $1 AND si.tenant_id = $2`,
      [sale.id, req.user.tenantId]
    );
    // Mesma ordem de travas da venda: produtos -> saldos.
    await client.query(
      `SELECT id FROM products WHERE id = ANY($1::uuid[]) AND tenant_id = $2 ORDER BY id FOR UPDATE`,
      [itens.rows.map((i) => i.product_id), req.user.tenantId]
    );

    // Produtos com estoque proprio: estorna exatamente as saidas feitas pela venda.
    const saidas = await client.query(
      `SELECT product_id, location_origem_id, SUM(quantidade) AS quantidade, SUM(quantidade * custo_unitario) / NULLIF(SUM(quantidade) FILTER (WHERE custo_unitario IS NOT NULL), 0) AS custo
       FROM stock_movements
       WHERE sale_id = $1 AND tenant_id = $2 AND tipo = 'saida'
       GROUP BY product_id, location_origem_id
       ORDER BY product_id`,
      [sale.id, req.user.tenantId]
    );
    const peps = await lotes.usaPeps(client, req.user.tenantId);
    for (const saida of saidas.rows) {
      if (peps) {
        const custo = saida.custo !== null ? Number(saida.custo) : Number((await client.query(`SELECT preco_custo FROM products WHERE id = $1`, [saida.product_id])).rows[0].preco_custo);
        await lotes.entrar(client, { tenantId: req.user.tenantId, productId: saida.product_id, locationId: saida.location_origem_id, qtd: saida.quantidade, custo, data: await lotes.dataDoLoteComCusto(client, req.user.tenantId, saida.product_id, saida.location_origem_id, custo, sale.criado_em || null), origem: 'estorno' });
      }
      await client.query(
        `INSERT INTO stock_balances (product_id, location_id, tenant_id, saldo) VALUES ($1, $2, $3, 0)
         ON CONFLICT (product_id, location_id) DO NOTHING`,
        [saida.product_id, saida.location_origem_id, req.user.tenantId]
      );
      await client.query(
        `UPDATE stock_balances SET saldo = saldo + $1 WHERE product_id = $2 AND location_id = $3 AND tenant_id = $4`,
        [saida.quantidade, saida.product_id, saida.location_origem_id, req.user.tenantId]
      );
      await client.query(
        `INSERT INTO stock_movements (tenant_id, product_id, tipo, quantidade, location_origem_id, location_destino_id, motivo, usuario_id, sale_id)
         VALUES ($1, $2, 'entrada', $3, NULL, $4, $5, $6, $7)`,
        [req.user.tenantId, saida.product_id, saida.quantidade, saida.location_origem_id,
          `Estorno do cancelamento da venda nº ${sale.numero}: ${motivo}`, req.user.id, sale.id]
      );
    }

    // Insumos consumidos pela ficha tecnica voltam para o local onde foram consumidos.
    const consumos = await client.query(
      `SELECT ic.ingredient_id, COALESCE(ic.location_id, $3::uuid) AS location_id, SUM(ic.quantidade_consumida) AS quantidade
       FROM ingredient_consumptions ic
       WHERE ic.sale_item_id = ANY($1::uuid[]) AND ic.tenant_id = $2
       GROUP BY ic.ingredient_id, COALESCE(ic.location_id, $3::uuid)
       ORDER BY ic.ingredient_id`,
      [itens.rows.map((i) => i.id), req.user.tenantId, sale.location_id]
    );
    for (const consumo of consumos.rows) {
      await client.query(
        `INSERT INTO ingredient_balances (ingredient_id, location_id, tenant_id, saldo) VALUES ($1, $2, $3, $4)
         ON CONFLICT (ingredient_id, location_id) DO UPDATE SET saldo = ingredient_balances.saldo + EXCLUDED.saldo`,
        [consumo.ingredient_id, consumo.location_id, req.user.tenantId, consumo.quantidade]
      );
    }

    const { rows } = await client.query(
      `UPDATE sales SET status = 'cancelada', cancelado_em = now(), cancelado_por = $1, motivo_cancelamento = $2, cancelamento_autorizado_por = $5
       WHERE id = $3 AND tenant_id = $4
       RETURNING id, status, cancelado_em, motivo_cancelamento, total`,
      [req.user.id, motivo, sale.id, req.user.tenantId, autorizador ? autorizador.id : null]
    );

    // Venda de comanda com recebimentos do garcom: estorna os recebimentos (e a prestacao ja feita, por sangria no caixa da venda).
    const estornoRecebimentos = await estornarRecebimentosDaVenda(client, req.user, { id: sale.id, numero: sale.numero, cash_session_id: sale.cash_session_id });

    await logAudit(client, {
      tenantId: req.user.tenantId,
      usuarioId: req.user.id,
      acao: 'cancelar_venda',
      recurso: 'sales',
      recursoId: sale.id,
      detalhes: {
        motivo,
        total: Number(sale.total),
        ...(autorizador ? { autorizado_por: autorizador.nome, autorizado_por_id: autorizador.id, autorizado_pelo_master: autorizador.master } : {}),
        estorno_produtos: saidas.rows.length,
        estorno_insumos: consumos.rows.length,
        ...(nota && nota.cancelada ? { nfce_cancelada: nota.cancelada.numero } : {}),
        ...(nota && nota.pendente ? { nfce_pendente_devolucao: nota.pendente.numero } : {}),
        ...(estornoRecebimentos.recebimentos > 0 ? { recebimentos_estornados: estornoRecebimentos.recebimentos, sangria_prestacao: estornoRecebimentos.sangria } : {}),
      },
    });

    await client.query('COMMIT');
    res.json({ ...rows[0], nfce_cancelada: nota && nota.cancelada ? { numero: nota.cancelada.numero } : null,
      nfce_pendente: nota && nota.pendente ? nota.pendente : null });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

function filtrosVendas(req) {
  const { location_id, operador_id, forma_pagamento, status } = req.query;
  const params = [req.user.tenantId];
  let where = 's.tenant_id = $1';
  const locais = filtroLocais(req.user, location_id);
  if (locais) {
    params.push(locais);
    where += ` AND s.location_id = ANY($${params.length}::uuid[])`;
  }
  if (req.query.cash_session_id) {
    params.push(req.query.cash_session_id);
    where += ` AND s.cash_session_id = $${params.length}`;
  }
  if (operador_id) {
    params.push(operador_id);
    where += ` AND s.operador_id = $${params.length}`;
  }
  if (forma_pagamento) {
    params.push(forma_pagamento);
    where += ` AND EXISTS (SELECT 1 FROM v_sale_pagamentos vp WHERE vp.sale_id = s.id AND vp.forma::text = $${params.length})`;
  }
  if (status !== 'todas') {
    params.push(status === 'cancelada' ? 'cancelada' : 'concluida');
    where += ` AND s.status = $${params.length}`;
  }
  return { params, where };
}

router.get('/sales', requireArea('Vendas'), async (req, res) => {
  const { params, where } = filtrosVendas(req);
  const { rows } = await pool.query(
    `SELECT s.id, s.numero, s.criado_em, u.nome AS operador_nome, COALESCE(t.nome, 'Loja virtual (site)') AS terminal_nome, l.nome AS location_nome,
            s.forma_pagamento, s.subtotal, s.desconto, s.total, s.status,
            (SELECT COUNT(*)::int FROM v_sale_pagamentos vp WHERE vp.sale_id = s.id) AS qtd_formas,
            (SELECT fp.nome FROM sale_payments sp JOIN formas_pagamento fp ON fp.id = sp.forma_id
              WHERE sp.sale_id = s.id AND sp.forma = s.forma_pagamento ORDER BY sp.valor DESC LIMIT 1) AS forma_nome
     FROM sales s
     JOIN users u ON u.id = s.operador_id
     LEFT JOIN terminals t ON t.id = s.terminal_id
     JOIN locations l ON l.id = s.location_id
     WHERE ${where}
     ORDER BY s.criado_em DESC LIMIT 500`,
    params
  );
  res.json(rows);
});

// Quem pode autorizar o cancelamento desta venda (janela "Autorização para cancelar").
router.get('/sales/:id/autorizadores', requireArea('Vendas'), async (req, res) => {
  const v = await getOwned(pool, 'sales', req.params.id, req.user.tenantId, { columns: 'id, location_id' });
  res.json(await autorizacaoCancelamento.autorizadores(pool, req.user.tenantId, v.location_id, req.user.id));
});

// Detalhe da venda com os itens (aberto para quem vende e para quem ve relatorios).
router.get('/sales/:id', async (req, res) => {
  if (!req.user.areas.Vendas && !req.user.areas.Relatorios) {
    throw new HttpError(403, 'Seu usuário não tem acesso a vendas');
  }
  await getOwned(pool, 'sales', req.params.id, req.user.tenantId);
  const venda = await pool.query(
    `SELECT s.id, s.numero, s.numero_pedido, s.criado_em, s.status, s.forma_pagamento, s.valor_recebido, s.troco, s.subtotal, s.desconto, s.taxa_entrega, s.taxa_servico, s.total, s.comanda_id,
            tn.nome AS empresa_nome, l.usa_comanda, l.cupom_config,
            s.location_id, l.nome AS location_nome, COALESCE(t.nome, 'Loja virtual (site)') AS terminal_nome, u.nome AS operador_nome,
            s.cash_session_id, (s.cash_session_id IS NULL OR cs.fechado_em IS NULL) AS caixa_aberto,
            s.cancelado_em, s.motivo_cancelamento, uc.nome AS cancelado_por_nome, ua.nome AS cancelamento_autorizado_por_nome,
            s.offline_sincronizada_em IS NOT NULL AS feita_sem_internet, s.offline_sincronizada_em, s.offline_faltas
     FROM sales s
     JOIN locations l ON l.id = s.location_id
     LEFT JOIN terminals t ON t.id = s.terminal_id
     JOIN users u ON u.id = s.operador_id
     LEFT JOIN cash_sessions cs ON cs.id = s.cash_session_id
     JOIN tenants tn ON tn.id = s.tenant_id
     LEFT JOIN users uc ON uc.id = s.cancelado_por
     LEFT JOIN users ua ON ua.id = s.cancelamento_autorizado_por
     WHERE s.id = $1 AND s.tenant_id = $2`,
    [req.params.id, req.user.tenantId]
  );
  const v = venda.rows[0];
  assertLocationAccess(req.user, v.location_id, 'ver vendas deste local');

  const itens = await pool.query(
    `SELECT si.id, si.product_id, p.nome AS product_nome, p.codigo_interno, si.quantidade,
            p.unidade, si.preco_unitario, si.custo_unitario, si.subtotal, si.observacao, COALESCE(si.complementos, '[]'::jsonb) AS complementos,
            (EXISTS(SELECT 1 FROM product_ingredients pi WHERE pi.product_id = p.id AND pi.tenant_id = p.tenant_id)
              OR EXISTS(SELECT 1 FROM combo_itens ci WHERE ci.combo_id = p.id) OR si.complementos IS NOT NULL) AS preparo
     FROM sale_items si JOIN products p ON p.id = si.product_id
     WHERE si.sale_id = $1 AND si.tenant_id = $2
     ORDER BY p.nome, si.id`,
    [req.params.id, req.user.tenantId]
  );
  // Partes pagas (uma ou varias formas). Venda antiga sem partes: uma so, com o total.
  // nome: o da forma cadastrada (ex.: "VR Refeição"); taxa: a gravada na venda.
  const pagamentos = (await pool.query(
    `SELECT vp.forma, vp.valor, vp.entra_no_caixa, vp.forma_id, vp.taxa_valor AS taxa, fp.nome
     FROM v_sale_pagamentos vp LEFT JOIN formas_pagamento fp ON fp.id = vp.forma_id
     WHERE vp.sale_id = $1 ORDER BY vp.valor DESC, vp.forma`, [v.id]
  )).rows.map((p) => ({ ...p, taxa: Number(p.taxa) }));
  const { cupom_config: cfgSalva, ...resto } = v;
  const notaFiscal = await fiscal.notaParaCupom(pool, req.user.tenantId, v.id).catch(() => null);
  res.json({ ...resto, pagamentos, nota_fiscal: notaFiscal, cupom_config: configEfetiva(cfgSalva), pode_cancelar: v.status === 'concluida' && v.caixa_aberto && canCancelSales(req.user),
    // sem a permissao: pode pedir o cancelamento com a senha de quem autoriza (quem vende: area Vendas)
    pode_pedir_cancelamento: v.status === 'concluida' && v.caixa_aberto && !canCancelSales(req.user) && !!req.user.areas.Vendas, itens: itens.rows });
});

module.exports = router;
