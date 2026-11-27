// Formas de pagamento da empresa: lista (qualquer usuario: o PDV, comandas e pedidos precisam) e cadastro (Configuracoes).
const express = require('express');
const pool = require('../db/pool');
const { requireArea } = require('../middleware/permissions');
const { logAudit } = require('../utils/audit');
const formas = require('../services/formasPagamento');

const router = express.Router();

router.get('/formas-pagamento', async (req, res) => {
  res.json(await formas.listar(pool, req.user.tenantId, { ativas: req.query.ativas === '1' }));
});

router.post('/formas-pagamento', requireArea('Configuracoes'), async (req, res) => {
  const f = await formas.criar(pool, req.user.tenantId, req.body || {});
  await logAudit(pool, { tenantId: req.user.tenantId, usuarioId: req.user.id, acao: 'forma_pagamento_criar', recurso: 'formas_pagamento', recursoId: f.id, detalhes: { nome: f.nome, tipo: f.tipo, taxa_pct: f.taxa_pct, taxa_fixa: f.taxa_fixa } });
  res.status(201).json(f);
});

router.patch('/formas-pagamento/:id', requireArea('Configuracoes'), async (req, res) => {
  const f = await formas.editar(pool, req.user.tenantId, req.params.id, req.body || {});
  await logAudit(pool, { tenantId: req.user.tenantId, usuarioId: req.user.id, acao: 'forma_pagamento_editar', recurso: 'formas_pagamento', recursoId: f.id, detalhes: { nome: f.nome, ativo: f.ativo, taxa_pct: f.taxa_pct, taxa_fixa: f.taxa_fixa, prazo_dias: f.prazo_dias } });
  res.json(f);
});

router.delete('/formas-pagamento/:id', requireArea('Configuracoes'), async (req, res) => {
  await formas.excluir(pool, req.user.tenantId, req.params.id);
  await logAudit(pool, { tenantId: req.user.tenantId, usuarioId: req.user.id, acao: 'forma_pagamento_excluir', recurso: 'formas_pagamento', recursoId: req.params.id });
  res.status(204).end();
});

module.exports = router;
