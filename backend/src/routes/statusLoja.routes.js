// Status da loja (abrir / pausar / fechar o recebimento de pedidos no site, iFood e 99Food), por estabelecimento.
// Quem pode: quem trabalha com Pedidos ou com a Loja virtual.
const express = require('express');
const status = require('../services/statusLoja');

const router = express.Router();

router.use('/status-loja', (req, res, next) => {
  const a = (req.user && req.user.areas) || {};
  if (!a.Pedidos && !a.LojaVirtual) return res.status(403).json({ erro: 'Seu usuário não tem acesso ao status da loja' });
  next();
});

router.get('/status-loja', async (req, res) => {
  res.json(await status.situacao(req.user, req.query.location_id, { atualizar: req.query.atualizar === '1' }));
});
router.get('/status-loja/avisos', async (req, res) => {
  res.json(await status.avisos(req.user));
});
router.post('/status-loja/pausar', async (req, res) => {
  res.status(201).json(await status.parar(req.user, { ...(req.body || {}), tipo: 'pausa' }));
});
router.post('/status-loja/fechar', async (req, res) => {
  res.status(201).json(await status.parar(req.user, { ...(req.body || {}), tipo: 'fechada' }));
});
router.post('/status-loja/abrir', async (req, res) => {
  res.json(await status.abrir(req.user, req.body || {}));
});
router.delete('/status-loja/registros/:id', async (req, res) => {
  res.json(await status.cancelar(req.user, req.params.id));
});

module.exports = router;
