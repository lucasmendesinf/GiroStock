// Integracoes de delivery (iFood e 99Food). Modulo "iFood e 99Food" (delivery_apps) obrigatorio.
// Conectar/desconectar: area Configuracoes. Pedidos (aceitar, vincular itens, cancelar, disputa): area Pedidos.
// No modo teste nada aqui funciona: o teste nunca fala com as plataformas de verdade.
// Os pedidos da 99Food chegam por webhook (routes/webhooks.routes.js), fora do login.
const express = require('express');
const pool = require('../db/pool');
const { requireArea, requireModulo } = require('../middleware/permissions');
const { HttpError } = require('../utils/http');
const { isUuid } = require('../utils/tenant');
const { assertLocationAccess, filtroLocais } = require('../utils/access');
const ifood = require('../integracoes/ifood/servico');
const api = require('../integracoes/ifood/api');
const api99 = require('../integracoes/food99/api');
const comum = require('../integracoes/comum');
const guardadas = require('../services/credenciaisDelivery');

const router = express.Router();
// Modo teste: o iFood e simulado dentro do servidor (integracoes/testeSimulado.js); a 99Food ainda nao tem simulacao.
router.use('/integracoes', requireModulo('delivery_apps'), (req, res, next) => {
  if (req.user.modoTeste && /99food/.test(req.path)) return next(new HttpError(409, 'a 99Food não funciona no modo teste (só o iFood é simulado)'));
  next();
});
const db = pool; // banco do contexto: producao, ou o de teste no modo teste (iFood simulado)
const configuracoes = requireArea('Configuracoes');
const pedidos = requireArea('Pedidos');

const STATUS_PUBLICO = 'id, location_id, plataforma, status, merchant_id, merchant_nome, ambiente, aceite_automatico, modo_teste, produto_teste_id, cardapio_enviado_em, codigo_vinculo, codigo_vinculo_expira_em, lojas_disponiveis, ultimo_polling_em, ultimo_erro, ultimo_erro_em, criado_em';

// ---------- conexoes por loja ----------
router.get('/integracoes', configuracoes, async (req, res) => {
  await guardadas.atualizar();
  const { rows } = await db.query(`SELECT ${STATUS_PUBLICO} FROM integracoes_delivery WHERE tenant_id = $1 ORDER BY criado_em`, [req.user.tenantId]);
  res.json({
    ifood_configurado: api.configurado(), ifood_ambientes: Object.fromEntries(api.AMBIENTES.map((a) => [a, api.configurado(a)])),
    food99_configurado: api99.configurado(), food99_ambientes: Object.fromEntries(comum.AMBIENTES.map((a) => [a, api99.configurado(a)])), integracoes: rows,
  });
});

router.post('/integracoes/:plataforma(ifood|99food)/conectar', configuracoes, async (req, res) => {
  const locationId = (req.body || {}).location_id;
  if (!isUuid(locationId)) throw new HttpError(400, 'escolha a loja');
  assertLocationAccess(req.user, locationId, `conectar o ${comum.NOME[req.params.plataforma]} nesta loja`);
  res.status(201).json(await comum.plataforma(req.params.plataforma).iniciarConexao(req.user, locationId, (req.body || {}).ambiente || undefined));
});

// iFood: cola o codigo de autorizacao do Portal do Parceiro. 99Food: confere se a loja ja autorizou o app.
router.post('/integracoes/:id/concluir', configuracoes, async (req, res) => {
  const integ = await comum.integracao(req.params.id, req.user.tenantId);
  res.json(await comum.plataforma(integ.plataforma).concluirConexao(req.user, req.params.id, (req.body || {}).codigo));
});

router.post('/integracoes/:id/loja', configuracoes, async (req, res) => {
  res.json(await ifood.escolherLoja(req.user, req.params.id, String((req.body || {}).merchant_id || '')));
});

// Trocar o ambiente da loja (teste / producao). Desconecta; depois e so conectar de novo.
router.post('/integracoes/:id/ambiente', configuracoes, async (req, res) => {
  const integ = await comum.integracao(req.params.id, req.user.tenantId);
  assertLocationAccess(req.user, integ.location_id, `trocar o ambiente do ${comum.NOME[integ.plataforma]} desta loja`);
  res.json(await comum.trocarAmbiente(req.user, integ, (req.body || {}).ambiente));
});

router.patch('/integracoes/:id', configuracoes, async (req, res) => {
  await comum.integracao(req.params.id, req.user.tenantId);
  const b = req.body || {};
  if (typeof b.aceite_automatico !== 'boolean' && typeof b.modo_teste !== 'boolean' && b.produto_teste_id === undefined) throw new HttpError(400, 'nada para alterar');
  // produto padrao de teste: precisa ser um produto ativo da empresa (null = nenhum)
  if (b.produto_teste_id !== undefined && b.produto_teste_id !== null) {
    if (!isUuid(b.produto_teste_id) || !(await db.query(`SELECT 1 FROM products WHERE id = $1 AND tenant_id = $2 AND ativo`, [b.produto_teste_id, req.user.tenantId])).rows.length) {
      throw new HttpError(400, 'produto de teste inválido');
    }
  }
  await db.query(
    `UPDATE integracoes_delivery SET aceite_automatico = COALESCE($2, aceite_automatico), modo_teste = COALESCE($3, modo_teste),
       produto_teste_id = CASE WHEN $4 THEN $5::uuid ELSE produto_teste_id END, atualizado_em = now() WHERE id = $1`,
    [req.params.id, typeof b.aceite_automatico === 'boolean' ? b.aceite_automatico : null, typeof b.modo_teste === 'boolean' ? b.modo_teste : null,
      b.produto_teste_id !== undefined, b.produto_teste_id || null]
  );
  res.json({ ok: true });
});

router.delete('/integracoes/:id', configuracoes, async (req, res) => {
  const integ = await comum.integracao(req.params.id, req.user.tenantId);
  await comum.plataforma(integ.plataforma).desconectar(req.user, req.params.id);
  res.status(204).end();
});

// iFood: buscar pedidos agora (alem do automatico a cada 30 s). 99Food: testar a conexao (os pedidos chegam sozinhos).
router.post('/integracoes/:id/sincronizar', pedidos, async (req, res) => {
  const integ = await comum.integracao(req.params.id, req.user.tenantId);
  if (integ.status !== 'conectado') throw new HttpError(409, `o ${comum.NOME[integ.plataforma]} não está conectado nesta loja`);
  try {
    res.json(await comum.plataforma(integ.plataforma).sincronizar(integ));
  } catch (err) {
    if (err.corpo !== undefined && err.status !== undefined && !(err instanceof HttpError)) throw new HttpError(502, `${comum.NOME[integ.plataforma]}: ${err.message}`);
    throw err;
  }
});

// Disponibilidade no cardapio: so o iFood por enquanto (a da 99Food sera ligada na homologacao).
async function integracaoIfood(req) {
  const integ = await ifood.integracao(req.params.id, req.user.tenantId);
  if (integ.plataforma !== 'ifood') throw new HttpError(409, 'a disponibilidade automática no cardápio ainda é só do iFood');
  if (integ.status !== 'conectado') throw new HttpError(409, 'o iFood não está conectado nesta loja');
  return integ;
}

// ---------- disponibilidade no cardapio do iFood ----------
// O que esta a venda/pausado (calculado agora) e o ultimo status enviado. "enviar" manda tudo de novo agora.
router.get('/integracoes/:id/disponibilidade', configuracoes, async (req, res) => {
  const integ = await integracaoIfood(req);
  res.json(await ifood.listaDisponibilidade(integ));
});
router.post('/integracoes/:id/disponibilidade/enviar', configuracoes, async (req, res) => {
  const integ = await integracaoIfood(req);
  try {
    res.json(await ifood.atualizarDisponibilidade(integ, { forcar: !!(req.body || {}).tudo }));
  } catch (err) {
    if (err.status && err.status < 600 && err.corpo !== undefined) throw new HttpError(502, `o iFood não aceitou a atualização do cardápio: ${err.message}`);
    throw err;
  }
});

// ---------- so no modo teste (iFood simulado) ----------
const testeAcoes = require('../integracoes/testeAcoes');
router.post('/integracoes/ifood/conectar-teste', configuracoes, async (req, res) => { res.json(await testeAcoes.conectarIfood(req.user, (req.body || {}).location_id)); });
router.post('/integracoes/:id/teste/pedido', pedidos, async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'conexão não encontrada');
  res.status(201).json(await testeAcoes.gerarPedido(req.user, req.params.id, req.body || {}));
});
router.post('/integracoes/teste/pedidos/:orderId/cliente/:acao', pedidos, async (req, res) => {
  if (!isUuid(req.params.orderId)) throw new HttpError(404, 'pedido não encontrado');
  res.json(await testeAcoes.acaoCliente(req.user, req.params.orderId, req.params.acao));
});
router.post('/integracoes/entregas/pedidos/:orderId/teste/avancar', pedidos, async (req, res) => {
  if (!isUuid(req.params.orderId)) throw new HttpError(404, 'pedido não encontrado');
  res.json(await testeAcoes.avancarEntregador(req.user, req.params.orderId));
});

// ---------- entregador do iFood (Entrega Facil / Sob Demanda) para pedido de outro canal: area Pedidos ----------
const entregas = require('../integracoes/ifood/entregas');
const idPedido = (req) => { if (!isUuid(req.params.orderId)) throw new HttpError(404, 'pedido não encontrado'); return req.params.orderId; };
router.get('/integracoes/entregas/cep/:cep', pedidos, async (req, res) => { res.json(await entregas.buscarCep(req.params.cep)); });
router.get('/integracoes/entregas/pedidos/:orderId', pedidos, async (req, res) => { res.json(await entregas.preparar(req.user, idPedido(req))); });
router.post('/integracoes/entregas/pedidos/:orderId/cotar', pedidos, async (req, res) => { res.json(await entregas.cotar(req.user, idPedido(req), req.body || {})); });
router.post('/integracoes/entregas/pedidos/:orderId/chamar', pedidos, async (req, res) => { res.status(201).json(await entregas.solicitar(req.user, idPedido(req), req.body || {})); });
router.get('/integracoes/entregas/pedidos/:orderId/rastreio', pedidos, async (req, res) => { res.json(await entregas.rastrear(req.user, idPedido(req))); });
router.get('/integracoes/entregas/pedidos/:orderId/motivos', pedidos, async (req, res) => { res.json(await entregas.motivosCancelar(req.user, idPedido(req))); });
router.post('/integracoes/entregas/pedidos/:orderId/cancelar', pedidos, async (req, res) => { res.json(await entregas.cancelar(req.user, idPedido(req), req.body || {})); });

// ---------- cardapio do iFood: enviar os produtos do GiroStock ----------
router.get('/integracoes/:id/cardapio', configuracoes, async (req, res) => {
  const integ = await integracaoIfood(req);
  res.json({ produtos: await ifood.listaCardapio(integ), enviado_em: integ.cardapio_enviado_em });
});
router.post('/integracoes/:id/cardapio/enviar', configuracoes, async (req, res) => {
  const integ = await integracaoIfood(req);
  const ids = Array.isArray((req.body || {}).product_ids) ? req.body.product_ids.filter(isUuid).slice(0, 500) : null;
  res.json(await ifood.enviarCardapio(req.user, integ, ids));
});

// ---------- importar o cardapio que ja esta montado no iFood ----------
router.get('/integracoes/:id/cardapio/importar', configuracoes, async (req, res) => {
  res.json(await ifood.previaImportacao(await integracaoIfood(req)));
});
router.post('/integracoes/:id/cardapio/importar', configuracoes, async (req, res) => {
  const integ = await integracaoIfood(req);
  res.json(await ifood.importarCardapio(req.user, integ, (req.body || {}).itens));
});
// adicionais (grupos de complementos) dos itens do iFood -> grupos de complementos do GiroStock
router.get('/integracoes/:id/cardapio/adicionais', configuracoes, async (req, res) => {
  res.json(await ifood.previaAdicionais(req.user, await integracaoIfood(req)));
});
router.post('/integracoes/:id/cardapio/adicionais', configuracoes, async (req, res) => {
  const integ = await integracaoIfood(req);
  res.json(await ifood.importarAdicionais(req.user, integ, req.body || {}));
});

// ---------- pedidos das plataformas que precisam de atencao ----------
// Aguardando vinculo de itens ou com erro: a equipe vincula os itens (ou recusa na plataforma).
router.get('/integracoes/pendencias', pedidos, async (req, res) => {
  const { rows } = await db.query(
    `SELECT pe.id, pe.location_id, l.nome AS location_nome, pe.plataforma, pe.externo_id, pe.codigo_externo, pe.situacao, pe.status_externo,
            pe.erro, pe.payload, pe.criado_em
     FROM pedidos_externos pe JOIN locations l ON l.id = pe.location_id
     WHERE pe.tenant_id = $1 AND pe.situacao IN ('aguardando_vinculo', 'erro') AND COALESCE(pe.status_externo, '') <> 'CANCELLED'
       AND ($2::uuid[] IS NULL OR pe.location_id = ANY($2::uuid[]))
     ORDER BY pe.criado_em`,
    [req.user.tenantId, filtroLocais(req.user, null)]
  );
  const lista = [];
  for (const r of rows) {
    const dados = comum.plataforma(r.plataforma).mapear(r.payload);
    const client = await db.connect();
    let produtos;
    try { produtos = await comum.produtosDosItens(client, req.user.tenantId, dados.itens, r.plataforma); } finally { client.release(); }
    lista.push({
      id: r.id, location_id: r.location_id, location_nome: r.location_nome, plataforma: r.plataforma, codigo_externo: r.codigo_externo,
      situacao: r.situacao, erro: r.erro, criado_em: r.criado_em, cliente_nome: dados.cliente_nome, tipo: dados.tipo,
      total: Number(dados.itens.reduce((s, i) => s + i.preco_unitario * i.quantidade, 0).toFixed(2)),
      itens: dados.itens.map((i) => ({ chave: i.chave, nome: i.nome, codigo_externo: i.codigo_externo, quantidade: i.quantidade, preco_unitario: i.preco_unitario, observacao: i.observacao, product_id: produtos.get(i.chave) || null })),
    });
  }
  res.json(lista);
});

router.post('/integracoes/pedidos/:id/vincular', pedidos, async (req, res) => {
  const pe = await comum.pedidoExterno(req.user.tenantId, req.params.id);
  assertLocationAccess(req.user, pe.location_id, 'tratar pedidos desta loja');
  const r = await comum.vincular(req.user, pe, (req.body || {}).itens);
  res.json({ situacao: r.situacao, order_id: r.order_id || null, erro: r.erro || null, faltas_estoque: r.faltas_estoque || null });
});

router.post('/integracoes/pedidos/:id/aceitar', pedidos, async (req, res) => {
  const pe = await comum.pedidoExterno(req.user.tenantId, req.params.id);
  assertLocationAccess(req.user, pe.location_id, 'tratar pedidos desta loja');
  await comum.plataforma(pe.plataforma).aceitar(req.user, pe);
  res.json({ ok: true });
});

router.get('/integracoes/pedidos/:id/motivos-cancelamento', pedidos, async (req, res) => {
  const pe = await comum.pedidoExterno(req.user.tenantId, req.params.id);
  res.json(await comum.plataforma(pe.plataforma).motivos(req.user, pe));
});

router.post('/integracoes/pedidos/:id/cancelar', pedidos, async (req, res) => {
  const pe = await comum.pedidoExterno(req.user.tenantId, req.params.id);
  assertLocationAccess(req.user, pe.location_id, 'cancelar pedidos desta loja');
  const b = req.body || {};
  await comum.plataforma(pe.plataforma).solicitarCancelamento(req.user, pe, b.codigo, b.motivo);
  res.json({ ok: true, status_externo: (await comum.pedidoExterno(req.user.tenantId, pe.id)).status_externo });
});

// Cliente pediu para cancelar depois de confirmado (negociacao do iFood): aceitar ou recusar. A 99Food nao tem.
router.post('/integracoes/pedidos/:id/disputa', pedidos, async (req, res) => {
  const pe = await comum.pedidoExterno(req.user.tenantId, req.params.id);
  assertLocationAccess(req.user, pe.location_id, 'tratar pedidos desta loja');
  if (typeof (req.body || {}).aceitar !== 'boolean') throw new HttpError(400, 'informe se aceita ou recusa o cancelamento');
  await comum.plataforma(pe.plataforma).responderDisputa(req.user, pe, req.body.aceitar);
  res.json({ ok: true });
});

module.exports = router;
