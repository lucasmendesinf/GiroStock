// Mercado Livre (etapa 3): vendas -> GiroStock.
//  - A venda paga no Mercado Livre entra como pedido da loja online (Loja virtual > Pedidos do site, canal Mercado Livre):
//    reserva o estoque, mostra comprador, endereco, tarifa do Mercado Livre e quanto a loja recebe.
//  - Chega pelo aviso do Mercado Livre (webhook /api/webhooks/mercadolivre) e, por garantia, pela varredura (vendas dos
//    ultimos 3 dias). A mesma venda nunca entra duas vezes.
//  - Separar -> Embalado: sai a NF-e (com o Mercado Livre como intermediador) e o XML vai para o Mercado Livre sozinho.
//  - Etiqueta do Mercado Envios: o PDF vem do Mercado Livre. Quando o Mercado Livre marca o envio como enviado/entregue,
//    o pedido acompanha (vira venda ao sair, com a tarifa do Mercado Livre como taxa da forma de pagamento).
//  - Venda cancelada no Mercado Livre: o pedido e cancelado no GiroStock (e a NF-e, se houver).
const pool = require('../db/pool');
const ml = require('../integracoes/mercadolivre');
const mlSvc = require('./mercadoLivre');
const fiscal = require('./fiscal');
const pedidosSite = require('./pedidosSite');
const { criarPedido } = require('./pedidos');
const { usuarioSistema } = require('../integracoes/comum');
const { logAudit } = require('../utils/audit');
const { HttpError } = require('../utils/http');

const db = () => pool.producao;
const n2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const UF = (estado) => String((estado && (estado.id || estado.name)) || '').replace(/^BR-/, '').slice(0, 2).toUpperCase();

async function registrarErro(tenantId, msg) {
  console.error('mercado livre:', msg);
  await db().query(`UPDATE ml_contas SET ultimo_erro = $2, ultimo_erro_em = now() WHERE tenant_id = $1`, [tenantId, String(msg).slice(0, 300)]).catch(() => {});
}

// Quem fica como operador das vendas automaticas do Mercado Livre: quem conectou a conta (ou um administrador ativo).
async function usuarioDaConta(tenantId) {
  const u = await usuarioSistema(tenantId);
  const r = (await db().query(
    `SELECT u.id FROM users u LEFT JOIN ml_contas c ON c.tenant_id = u.tenant_id AND c.conectado_por = u.id
     WHERE u.tenant_id = $1 AND u.ativo ORDER BY (c.tenant_id IS NOT NULL) DESC, (u.perfil = 'Administrador') DESC, u.criado_em LIMIT 1`, [tenantId]
  )).rows[0];
  return { ...u, id: r ? r.id : null };
}

const pedidoGiro = async (tenantId, mlId) => (await db().query(`SELECT * FROM orders WHERE tenant_id = $1 AND origem = 'mercado_livre' AND origem_externa_id = $2`, [tenantId, String(mlId)])).rows[0] || null;

// Destinatario (endereco do Mercado Envios + CPF/CNPJ do faturamento) no formato da nota (frete_destino).
function destinoDe(mlPedido, envio, fat) {
  const end = (envio && envio.receiver_address) || {};
  const doc = String(((fat && (fat.billing_info || fat)) || {}).doc_number || '').replace(/\D/g, '');
  const comprador = mlPedido.buyer || {};
  return {
    nome: end.receiver_name || [comprador.first_name, comprador.last_name].filter(Boolean).join(' ') || comprador.nickname || 'Comprador Mercado Livre',
    documento: doc || null, telefone: String(end.receiver_phone || '').replace(/\D/g, '') || null, email: null,
    cep: String(end.zip_code || '').replace(/\D/g, ''), logradouro: end.street_name || '', numero: end.street_number || 'S/N', complemento: end.comment || '',
    bairro: (end.neighborhood && end.neighborhood.name) || '', cidade: (end.city && end.city.name) || '', uf: UF(end.state),
  };
}
const textoEndereco = (d) => `${d.logradouro}, ${d.numero}${d.complemento ? ` - ${d.complemento}` : ''} - ${d.bairro}, ${d.cidade}/${d.uf}`;

// Importa (ou atualiza) uma venda do Mercado Livre. Devolve o pedido do GiroStock (ou null se nao entrou).
async function importar(tenantId, mlPedidoId) {
  const conta = (await db().query(`SELECT * FROM ml_contas WHERE tenant_id = $1`, [tenantId])).rows[0];
  if (!conta) return null;
  const tk = await mlSvc.token(tenantId);
  const p = await ml.pedido(tk, mlPedidoId);
  const existente = await pedidoGiro(tenantId, p.id);
  if (existente) { await atualizar(tenantId, existente, p, tk); return pedidoGiro(tenantId, p.id); }
  // so venda paga (as nao pagas e as canceladas antes de entrar nao viram pedido)
  if (!['paid', 'confirmed'].includes(p.status) || !(p.payments || []).some((x) => x.status === 'approved')) return null;
  if (!conta.location_id) { await registrarErro(tenantId, `venda ${p.id} do Mercado Livre não entrou: escolha o estoque do Mercado Livre (Conta)`); return null; }
  const ids = (p.order_items || []).map((oi) => oi.item && oi.item.id);
  const anuncios = new Map((await db().query(`SELECT item_id, product_id FROM ml_anuncios WHERE tenant_id = $1 AND item_id = ANY($2::text[])`, [tenantId, ids])).rows.map((r) => [r.item_id, r.product_id]));
  const fora = (p.order_items || []).filter((oi) => !anuncios.has(oi.item.id));
  if (fora.length) { await registrarErro(tenantId, `venda ${p.id} do Mercado Livre não entrou: o anúncio ${fora[0].item.id} não foi publicado pelo GiroStock`); return null; }
  const envio = p.shipping && p.shipping.id ? await ml.envio(tk, p.shipping.id).catch(() => null) : null;
  const fat = await ml.faturamento(tk, p.id).catch(() => null);
  const destino = destinoDe(p, envio, fat);
  const tarifa = n2((p.order_items || []).reduce((t, oi) => t + Number(oi.sale_fee || 0) * Number(oi.quantity || 1), 0));
  const freteVendedor = envio && envio.shipping_option ? n2(Math.max(0, Number(envio.shipping_option.list_cost || 0) - Number(envio.shipping_option.cost || 0))) : 0;
  const user = await usuarioSistema(tenantId);
  const client = await db().connect();
  let orderId;
  try {
    await client.query('BEGIN');
    const r = await criarPedido(client, user, {
      location_id: conta.location_id, origem: 'mercado_livre', tipo: 'entrega', endereco: textoEndereco(destino), taxa_entrega: 0,
      forma_pagamento_prevista: 'online', pago: true, cliente_nome: destino.nome, cliente_telefone: destino.telefone || '',
      observacao: `Mercado Livre nº ${p.id}${p.pack_id ? ` (carrinho ${p.pack_id})` : ''}`,
      itens: p.order_items.map((oi) => ({ product_id: anuncios.get(oi.item.id), quantidade: Number(oi.quantity), preco_unitario: Number(oi.unit_price) })),
    }, { externo: { externo_id: String(p.id), codigo_externo: String(p.pack_id || p.id) } });
    orderId = r.orderId;
    await client.query(
      `UPDATE orders SET lv_fluxo = 'ecommerce', pagamento_online = 'mercado_livre', pagamento_status = 'aprovado',
              frete_servico_nome = CASE WHEN $12 IN ('me1', 'custom', 'not_specified', 'sem_envio') THEN NULL ELSE 'Mercado Envios' END,
              frete_destino = $2, ml_pack_id = $3, ml_shipment_id = $4, ml_envio_status = $5, ml_envio_substatus = $6, ml_logistica = $7,
              ml_tarifa = $8, ml_frete_vendedor = $9, ml_comprador = $10, rastreio_codigo = $11, ml_envio_modo = $12 WHERE id = $1`,
      [orderId, JSON.stringify(destino), p.pack_id ? String(p.pack_id) : null, envio ? String(envio.id) : null, envio ? envio.status : null, envio ? envio.substatus || null : null,
        envio ? envio.logistic_type || null : null, tarifa, freteVendedor, (p.buyer && p.buyer.nickname) || null, envio ? envio.tracking_number || null : null,
        envio ? envio.mode || 'me2' : 'sem_envio']
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return pedidoGiro(tenantId, p.id); // entrou ao mesmo tempo pelo aviso e pela varredura
    await registrarErro(tenantId, `venda ${p.id} do Mercado Livre não entrou: ${err.message}`);
    throw err;
  } finally {
    client.release();
  }
  await logAudit(db(), { tenantId, usuarioId: null, acao: 'ml_venda_recebida', recurso: 'orders', recursoId: orderId, detalhes: { ml_pedido: String(p.id), total: Number(p.total_amount), tarifa } });
  // faturar ao entrar (se a loja escolheu assim para o Mercado Livre): a nota sai e o XML vai para o Mercado Livre
  const novo = await pedidoGiro(tenantId, p.id);
  const quem = await usuarioDaConta(tenantId);
  await require('./faturamento').aoEvento(quem, novo, 'entrou', (err) => pedidosSite.registrarFalhaNFe(db(), quem, novo, err)).catch((err) => registrarErro(tenantId, `nota da venda ${p.id}: ${err.message}`));
  return pedidoGiro(tenantId, p.id);
}

// Acompanha a venda: cancelamento no Mercado Livre e o envio (enviado -> pedido enviado/venda; entregue -> entregue).
async function atualizar(tenantId, o, p, tk) {
  if (['finalizado', 'cancelado'].includes(o.status)) return;
  const user = await usuarioDaConta(tenantId);
  if (p.status === 'cancelled') {
    if (o.sale_id) { await registrarErro(tenantId, `a venda ${p.id} foi cancelada no Mercado Livre depois de enviada: confira a devolução`); return; }
    await fiscal.cancelarNotaDoPedido(user, o.id, 'venda cancelada no Mercado Livre').catch(() => {});
    await db().query(`UPDATE orders SET status = 'cancelado', cancelado_em = now(), motivo_cancelamento = 'Cancelada no Mercado Livre', atualizado_em = now() WHERE id = $1`, [o.id]);
    await db().query(`INSERT INTO order_status_log (order_id, de, para, usuario_id) VALUES ($1, $2, 'cancelado', NULL)`, [o.id, o.status]);
    await logAudit(db(), { tenantId, usuarioId: null, acao: 'ml_venda_cancelada', recurso: 'orders', recursoId: o.id, detalhes: { ml_pedido: String(p.id) } });
    return;
  }
  if (!o.ml_shipment_id) return;
  const e = await ml.envio(tk, o.ml_shipment_id).catch(() => null);
  if (!e) return;
  await db().query(`UPDATE orders SET ml_envio_status = $2, ml_envio_substatus = $3, rastreio_codigo = COALESCE($4, rastreio_codigo), ml_envio_modo = COALESCE(ml_envio_modo, $5) WHERE id = $1`, [o.id, e.status, e.substatus || null, e.tracking_number || null, e.mode || null]);
  if (!usaMercadoEnvios(o)) return; // envio por conta do vendedor: a etiqueta e o andamento sao do GiroStock (Melhor Envio)
  const alvo = e.status === 'delivered' ? 'finalizado' : e.status === 'shipped' ? 'saiu_entrega' : null;
  if (!alvo) return;
  // anda as etapas que faltam (a nota sai ao embalar, se a loja emite NF-e)
  const ordem = ['novo', 'em_preparo', 'pronto', 'saiu_entrega', 'finalizado'];
  for (let atual = (await pedidoGiro(tenantId, p.id)).status; ordem.indexOf(atual) < ordem.indexOf(alvo); atual = (await pedidoGiro(tenantId, p.id)).status) {
    const para = ordem[ordem.indexOf(atual) + 1];
    try {
      await pedidosSite.avancar(db(), user, o.id, { para, transportadora: 'Mercado Envios', rastreio_codigo: e.tracking_number || undefined });
    } catch (err) { await registrarErro(tenantId, `pedido nº ${o.numero} (Mercado Livre): ${err.message}`); return; }
  }
}

// XML da NF-e autorizada para o Mercado Livre (uma vez). Erro fica no pedido.
async function enviarNota(tenantId, orderId) {
  const o = (await db().query(`SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 AND origem = 'mercado_livre'`, [orderId, tenantId])).rows[0];
  if (!o || o.ml_nota_enviada_em) return false;
  const n = (await db().query(`SELECT chave, xml FROM notas_fiscais WHERE order_id = $1 AND modelo = 55 AND finalidade = 1 AND situacao = 'autorizada' ORDER BY emitida_em DESC LIMIT 1`, [orderId])).rows[0];
  if (!n || !n.xml) return false;
  try {
    const tk = await mlSvc.token(tenantId);
    await ml.enviarNota(tk, o.ml_pack_id || o.origem_externa_id, n.xml, n.chave);
    await db().query(`UPDATE orders SET ml_nota_enviada_em = now(), ml_nota_erro = NULL WHERE id = $1`, [orderId]);
    return true;
  } catch (err) {
    await db().query(`UPDATE orders SET ml_nota_erro = $2 WHERE id = $1`, [orderId, String(err.message).slice(0, 400)]);
    return false;
  }
}

// A etiqueta e do Mercado Livre (Mercado Envios: coleta, agencia ou Flex)? Full: o Mercado Livre envia (sem etiqueta).
// me1/custom/sem envio: o vendedor envia por conta propria -> etiqueta do Melhor Envio pelo GiroStock.
const usaMercadoEnvios = (o) => !!o.ml_shipment_id && !['me1', 'custom', 'not_specified', 'sem_envio'].includes(o.ml_envio_modo || 'me2');

// PDF da etiqueta do Mercado Envios.
async function etiqueta(tenantId, orderId) {
  const o = (await db().query(`SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 AND origem = 'mercado_livre'`, [orderId, tenantId])).rows[0];
  if (!o) throw new HttpError(404, 'pedido do Mercado Livre não encontrado');
  if (!usaMercadoEnvios(o)) throw new HttpError(409, 'esta venda não usa o Mercado Envios: a etiqueta sai pelo Melhor Envio (Faturar e gerar etiquetas)');
  if (o.ml_logistica === 'fulfillment') throw new HttpError(409, 'venda do Full: quem envia é o Mercado Livre');
  const tk = await mlSvc.token(tenantId);
  try {
    return await ml.etiqueta(tk, o.ml_shipment_id); // Buffer do PDF
  } catch (err) {
    throw new HttpError(422, /invoice|nota|fiscal/i.test(err.message) ? 'o Mercado Livre só libera a etiqueta depois da NF-e: emita a nota (Embalado) e aguarde o envio do XML' : err.message);
  }
}

// Varredura de uma empresa: vendas dos ultimos 3 dias, andamento das abertas e XML pendente.
async function varrerEmpresa(tenantId) {
  const conta = (await db().query(`SELECT * FROM ml_contas WHERE tenant_id = $1`, [tenantId])).rows[0];
  if (!conta) return;
  const tk = await mlSvc.token(tenantId);
  const desde = new Date(Date.now() - 3 * 86400e3).toISOString();
  const busca = await ml.buscarPedidos(tk, conta.ml_user_id, desde).catch(() => ({ results: [] }));
  for (const p of busca.results || []) {
    try { if (!(await pedidoGiro(tenantId, p.id))) await importar(tenantId, p.id); } catch (err) { /* registrado em ml_contas */ }
  }
  const abertos = (await db().query(`SELECT * FROM orders WHERE tenant_id = $1 AND origem = 'mercado_livre' AND status NOT IN ('finalizado', 'cancelado') ORDER BY criado_em LIMIT 100`, [tenantId])).rows;
  for (const o of abertos) {
    try { await atualizar(tenantId, o, await ml.pedido(tk, o.origem_externa_id), tk); } catch (err) { /* proxima rodada */ }
  }
  const semNota = (await db().query(
    `SELECT o.id FROM orders o WHERE o.tenant_id = $1 AND o.origem = 'mercado_livre' AND o.ml_nota_enviada_em IS NULL AND o.status <> 'cancelado'
       AND EXISTS (SELECT 1 FROM notas_fiscais n WHERE n.order_id = o.id AND n.modelo = 55 AND n.situacao = 'autorizada') LIMIT 50`, [tenantId]
  )).rows;
  for (const o of semNota) await enviarNota(tenantId, o.id);
}

// Aviso do Mercado Livre: { topic, resource, user_id }. So uma dica: os dados vem da API com o token da empresa.
async function receberAviso(corpo) {
  const b = corpo || {};
  const conta = (await db().query(`SELECT tenant_id FROM ml_contas WHERE ml_user_id = $1`, [String(b.user_id || '')])).rows[0];
  if (!conta) return { ignorado: true };
  const recurso = String(b.resource || '');
  if (['orders_v2', 'orders'].includes(b.topic)) {
    const m = /\/orders\/(\d+)/.exec(recurso);
    if (m) await importar(conta.tenant_id, m[1]);
  } else if (b.topic === 'shipments') {
    const m = /\/shipments\/(\d+)/.exec(recurso);
    const o = m ? (await db().query(`SELECT * FROM orders WHERE tenant_id = $1 AND ml_shipment_id = $2`, [conta.tenant_id, m[1]])).rows[0] : null;
    if (o) { const tk = await mlSvc.token(conta.tenant_id); await atualizar(conta.tenant_id, o, await ml.pedido(tk, o.origem_externa_id), tk); }
  }
  return { ok: true };
}

module.exports = { importar, atualizar, enviarNota, etiqueta, varrerEmpresa, receberAviso, usaMercadoEnvios };
