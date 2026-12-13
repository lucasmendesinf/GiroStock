// Webhooks das plataformas de delivery (sem login: a autenticidade vem da assinatura).
// Montado ANTES do express.json: a assinatura da 99Food e calculada sobre o corpo bruto.
const express = require('express');
const food99 = require('../integracoes/food99/servico');
const lojaVirtual = require('../services/lojaVirtual');
const monitoramento = require('../services/monitoramento');
const whatsapp = require('../integracoes/whatsapp');

const router = express.Router();

// 99Food: um evento por POST. Responder { errno: 0 } em ate 6 s; qualquer outra resposta faz a 99Food reenviar.
router.post('/99food', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  try {
    const r = await food99.receberWebhook(Buffer.isBuffer(req.body) ? req.body : Buffer.from(''), req.get('didi-header-sign'));
    res.json({ errno: 0, errmsg: r.motivo || 'ok' });
  } catch (err) {
    const status = err.status && err.status < 500 ? err.status : 500;
    if (status >= 500) { console.error(err); monitoramento.registrarErro(req, status, err); }
    res.status(status).json({ errno: status, errmsg: status >= 500 ? 'erro interno' : err.message });
  }
});

// Mercado Pago (loja virtual): aviso de pagamento. A situacao e sempre conferida na API do Mercado Pago com o token do
// lojista; com o segredo do webhook configurado, a assinatura (x-signature) tambem e exigida. Responder 2xx para
// nao haver reenvio (inclusive quando o aviso nao e de um pagamento nosso).
router.post('/mercadopago/:lojaId', express.json({ limit: '200kb' }), async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.lojaId)) return res.status(200).json({ ok: true });
    const r = await lojaVirtual.receberAvisoMp(req.params.lojaId, req.body || {}, req.query || {}, {
      'x-signature': req.get('x-signature'), 'x-request-id': req.get('x-request-id'),
    });
    res.status(200).json(r);
  } catch (err) {
    const status = err.status && err.status < 500 ? err.status : 500;
    if (status >= 500) { console.error(err); monitoramento.registrarErro(req, status, err); }
    res.status(status).json({ erro: status >= 500 ? 'erro interno' : err.message });
  }
});

// WhatsApp (Meta): verificacao do endereco (GET, hub.challenge) e avisos de entregue/lida/falhou (POST, corpo bruto
// assinado com o segredo do app em X-Hub-Signature-256). Responder 200 rapido para nao haver reenvio.
router.get('/whatsapp', (req, res) => {
  const token = whatsapp.meta().verifyToken;
  if (req.query['hub.mode'] === 'subscribe' && token && req.query['hub.verify_token'] === token) return res.status(200).send(String(req.query['hub.challenge'] || ''));
  return res.status(403).send('verificação recusada');
});
// Mercado Livre: aviso de venda/envio ({ topic, resource, user_id }). Responde na hora (o Mercado Livre exige rapidez) e
// busca os dados pela API com o token da empresa: o aviso e so uma dica, nao confiamos no corpo.
router.post('/mercadolivre', express.json({ limit: '100kb' }), async (req, res) => {
  res.status(200).json({ ok: true });
  require('../services/mercadoLivreVendas').receberAviso(req.body).catch((err) => console.error('mercado livre: aviso', err.message));
});

router.post('/whatsapp', express.raw({ type: () => true, limit: '2mb' }), async (req, res) => {
  try {
    res.status(200).json(await whatsapp.receberWebhook(Buffer.isBuffer(req.body) ? req.body : Buffer.from(''), req.get('x-hub-signature-256')));
  } catch (err) {
    const status = err.status && err.status < 500 ? err.status : 500;
    if (status >= 500) { console.error(err); monitoramento.registrarErro(req, status, err); }
    res.status(status).json({ erro: status >= 500 ? 'erro interno' : err.message });
  }
});

module.exports = router;
