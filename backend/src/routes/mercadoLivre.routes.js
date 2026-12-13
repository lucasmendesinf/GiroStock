// Mercado Livre (modulo "mercado_livre", quem gerencia a Loja virtual): conta, central de anuncios e regras.
// A volta do login do Mercado Livre (/api/mercadolivre/retorno) e publica: fica em publicoRouter.
const express = require('express');
const { requireArea, requireModulo } = require('../middleware/permissions');
const { HttpError } = require('../utils/http');
const mlSvc = require('../services/mercadoLivre');

const router = express.Router();
const baseUrl = (req) => (process.env.URL_PUBLICA || `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

router.use('/mercado-livre', requireModulo('mercado_livre'), requireArea('LojaVirtual'), (req, res, next) => {
  // o Mercado Livre e uma conta de verdade: nada de anuncio "de teste" saindo do modo teste
  if (req.user.modoTeste) return next(new HttpError(409, 'no modo teste o Mercado Livre fica desligado (os anúncios seriam reais)'));
  return next();
});

router.get('/mercado-livre/conta', async (req, res) => {
  res.json(await mlSvc.situacaoConta(req.user.tenantId));
});
router.post('/mercado-livre/conectar', async (req, res) => {
  res.json(await mlSvc.urlConectar(req.user, baseUrl(req)));
});
router.delete('/mercado-livre/conta', async (req, res) => {
  await mlSvc.desconectar(req.user);
  res.json(await mlSvc.situacaoConta(req.user.tenantId));
});
router.put('/mercado-livre/conta/estoque', async (req, res) => {
  await mlSvc.definirEstoque(req.user, (req.body || {}).location_id);
  res.json(await mlSvc.situacaoConta(req.user.tenantId));
});

router.get('/mercado-livre/anuncios', async (req, res) => {
  res.json(await mlSvc.listar(req.user.tenantId, req.query));
});
router.get('/mercado-livre/anuncios/:produto/preparar', async (req, res) => {
  res.json(await mlSvc.preparar(req.user.tenantId, req.params.produto));
});
router.get('/mercado-livre/anuncios/:produto/ficha', async (req, res) => {
  if (!/^MLB\d+$/.test(String(req.query.categoria || ''))) throw new HttpError(400, 'categoria inválida');
  res.json(await mlSvc.fichaDaCategoria(req.user.tenantId, req.params.produto, String(req.query.categoria)));
});
router.post('/mercado-livre/anuncios/:produto/previa', async (req, res) => {
  res.json(await mlSvc.previaPreco(req.user.tenantId, req.params.produto, req.body || {}));
});
router.put('/mercado-livre/anuncios/:produto', async (req, res) => {
  res.json(await mlSvc.publicar(req.user, req.params.produto, req.body || {}, baseUrl(req)));
});
router.post('/mercado-livre/anuncios/:produto/pausar', async (req, res) => {
  await mlSvc.pausarOuReativar(req.user, req.params.produto, true);
  res.json({ ok: true });
});
router.post('/mercado-livre/anuncios/:produto/reativar', async (req, res) => {
  await mlSvc.pausarOuReativar(req.user, req.params.produto, false);
  res.json({ ok: true });
});
router.delete('/mercado-livre/anuncios/:produto', async (req, res) => {
  await mlSvc.descartar(req.user, req.params.produto);
  res.status(204).end();
});
// Sincroniza agora (sem esperar a varredura)
router.post('/mercado-livre/sincronizar', async (req, res) => {
  res.json(await mlSvc.sincronizarEmpresa(req.user.tenantId));
});

router.get('/mercado-livre/categorias', async (req, res) => {
  res.json(await mlSvc.categorias(req.user.tenantId));
});
router.put('/mercado-livre/categorias/:id', async (req, res) => {
  await mlSvc.bloquearCategoria(req.user, req.params.id, !!(req.body || {}).bloqueada);
  res.json(await mlSvc.categorias(req.user.tenantId));
});

// ---------- publico: volta do login do Mercado Livre ----------
const publicoRouter = express.Router();
publicoRouter.get('/mercadolivre/retorno', async (req, res) => {
  try {
    await mlSvc.retorno({ code: req.query.code, state: req.query.state }, baseUrl(req));
    res.redirect('/mercado-livre?conectado=1');
  } catch (err) {
    const msg = err instanceof HttpError ? err.message : 'não foi possível conectar a conta do Mercado Livre agora';
    res.redirect(`/mercado-livre?erro=${encodeURIComponent(msg)}`);
  }
});

module.exports = { router, publicoRouter };
