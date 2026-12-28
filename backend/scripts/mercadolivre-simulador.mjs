// Simulador local da API do Mercado Livre (so desenvolvimento/testes): o necessario para conectar a conta (OAuth),
// sugerir categoria, ficha tecnica, comissao, publicar/atualizar/pausar anuncios e consultar a situacao.
//
// Uso:
//   node scripts/mercadolivre-simulador.mjs          # porta 4994 (SIM_PORT muda)
//   no backend/.env:  ML_API_URL=http://localhost:4994  ML_AUTH_URL=http://localhost:4994
//   App: client_id ML-SIM-APP e qualquer client_secret com 8+ caracteres (Master > Configuracoes > Mercado Livre).
//
// O login (/authorization) aprova sozinho e volta para o GiroStock com o codigo (?negar=1 na URL = o usuario recusou).
// Categorias: "bone/boné" -> MLB1234 Bonés; "refri" -> MLB5678 Refrigerantes; o resto -> MLB9999 Outros.
// Ficha: BRAND e MODEL obrigatorios; COLOR recomendado. Titulo com tabaco/cerveja/vape = produto proibido (recusa).
// Comissao: Classico 12% (+ R$ 6,00 abaixo de R$ 79), Premium 17%.
// Controle: GET /_sim/itens | GET /_sim/eventos | POST /_sim/itens/{id}/moderar (under_review) | /encerrar | POST /_sim/reset
// Vendas (etapa 3): POST /_sim/vendas { item_id, quantidade, cpf?, cep? } cria uma venda paga com Mercado Envios;
//   POST /_sim/envios/{id}/enviar | /entregar; POST /_sim/vendas/{id}/cancelar; GET /_sim/notas (XML recebidos).
// Rastreio do vendedor (envio por conta propria), com as regras da documentacao do Mercado Livre:
//   me1: POST /v2/shipments/{id}/seller_notifications; custom: PUT /shipments/{id}. GET /_sim/avisos-envio (o que chegou);
//   POST /_sim/falhar-aviso { vezes } faz as proximas notificacoes devolverem 503.
// A etiqueta (/shipment_labels) so sai depois do XML da NF-e (como no Mercado Livre para vendedor com CNPJ).
// CEP (ViaCEP de mentira, para a nota): GET /ws/{cep}/json/ (VIACEP_URL=http://localhost:4994).
import http from 'node:http';
import crypto from 'node:crypto';

import { createRequire } from 'node:module';
const { PDFDocument, StandardFonts } = createRequire(import.meta.url)('pdf-lib');
// PDF de verdade (uma pagina 10x15 cm com o texto), para o GiroStock juntar no lote
async function pdfSimulado(texto) {
  const d = await PDFDocument.create(); const pg = d.addPage([283, 425]); const f = await d.embedFont(StandardFonts.Helvetica);
  pg.drawText(texto, { x: 20, y: 380, size: 12, font: f });
  return Buffer.from(await d.save());
}

const PORTA = Number(process.env.SIM_PORT || 4994);
const USUARIO = { id: 900001, nickname: 'LOJA_TESTE_GIRO', email: 'loja.teste@mercadolivre.sim', site_id: 'MLB' };
let estado;
function reset() { estado = { codigos: new Map(), acessos: new Map(), refresh: new Map(), itens: new Map(), descricoes: new Map(), eventos: [], seq: 1000, pedidos: new Map(), envios: new Map(), notas: new Map(), avisos: [], falharAviso: 0, seqPedido: 2000000000, seqEnvio: 40000000 }; }
reset();
const rnd = () => crypto.randomBytes(12).toString('hex');
const CATS = {
  MLB1234: { id: 'MLB1234', name: 'Bonés', path_from_root: [{ id: 'MLB1430', name: 'Calçados, Roupas e Bolsas' }, { id: 'MLB1234', name: 'Bonés' }] },
  MLB5678: { id: 'MLB5678', name: 'Refrigerantes', path_from_root: [{ id: 'MLB1403', name: 'Alimentos e Bebidas' }, { id: 'MLB5678', name: 'Refrigerantes' }] },
  MLB9999: { id: 'MLB9999', name: 'Outros', path_from_root: [{ id: 'MLB1953', name: 'Mais Categorias' }, { id: 'MLB9999', name: 'Outros' }] },
};
const ATRIBUTOS = [
  { id: 'BRAND', name: 'Marca', value_type: 'string', tags: { required: true } },
  { id: 'MODEL', name: 'Modelo', value_type: 'string', tags: { required: true } },
  { id: 'COLOR', name: 'Cor', value_type: 'list', tags: {}, relevance: 1, values: [{ id: '52049', name: 'Preto' }, { id: '52055', name: 'Azul' }, { id: '52051', name: 'Vermelho' }] },
  { id: 'GTIN', name: 'Código universal de produto', value_type: 'string', tags: { required: true } },
  { id: 'ITEM_CONDITION', name: 'Condição do item', value_type: 'list', tags: { required: true } },
  { id: 'SELLER_SKU', name: 'SKU', value_type: 'string', tags: {} },
  { id: 'INTERNO_X', name: 'Interno', value_type: 'string', tags: { read_only: true } },
];

const CEPS = { '20040002': { ibge: '3304557', localidade: 'Rio de Janeiro', uf: 'RJ' }, '01310100': { ibge: '3550308', localidade: 'São Paulo', uf: 'SP' }, '80010000': { ibge: '4106902', localidade: 'Curitiba', uf: 'PR' } };
function responder(res, status, corpo) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(corpo === undefined ? '' : JSON.stringify(corpo));
}
async function corpo(req) {
  const partes = [];
  for await (const c of req) partes.push(c);
  const t = Buffer.concat(partes).toString('utf8');
  if (!t) return {};
  if ((req.headers['content-type'] || '').includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(t));
  try { return JSON.parse(t); } catch { return {}; }
}
const autorizado = (req) => {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  const a = estado.acessos.get(t);
  return a && a.expira > Date.now() ? a : null;
};
function emitir() {
  const access = `APP_USR-${rnd()}`;
  const refresh = `TG-${rnd()}`;
  const expira = Number(process.env.SIM_EXPIRA || 21600);
  estado.acessos.set(access, { expira: Date.now() + expira * 1000 });
  estado.refresh.set(refresh, true);
  return { access_token: access, token_type: 'Bearer', expires_in: expira, scope: 'offline_access read write', user_id: USUARIO.id, refresh_token: refresh };
}
const erroValidacao = (res, causas) => responder(res, 400, { message: 'Validation error', error: 'validation_error', status: 400, cause: causas.map(([code, message]) => ({ code, message, type: 'error' })) });

function validarItem(b) {
  const causas = [];
  if (!b.title) causas.push(['item.title.missing', 'title is required']);
  if (/tabaco|cigarr|cerveja|vape|vodka/i.test(b.title || '')) causas.push(['item.forbidden', 'Este produto não pode ser anunciado no Mercado Livre (proibido).']);
  if (!CATS[b.category_id]) causas.push(['item.category_id.invalid', `Category ${b.category_id} does not exist`]);
  if (!(Number(b.price) > 0)) causas.push(['item.price.invalid', 'price must be positive']);
  if (!(Number(b.available_quantity) >= 1)) causas.push(['item.available_quantity.invalid', 'available_quantity must be at least 1']);
  if (!Array.isArray(b.pictures) || !b.pictures.length) causas.push(['item.pictures.missing', 'pictures are required']);
  const ids = new Set((b.attributes || []).map((a) => a.id));
  const falta = ['BRAND', 'MODEL'].filter((x) => !ids.has(x));
  if (falta.length) causas.push(['item.attributes.missing_required', `The attributes [${falta.join(', ')}] are required for category ${b.category_id}`]);
  if (!['gold_special', 'gold_pro'].includes(b.listing_type_id)) causas.push(['item.listing_type_id.invalid', 'invalid listing type']);
  return causas;
}
const publico = (it) => ({ id: it.id, title: it.title, category_id: it.category_id, price: it.price, available_quantity: it.available_quantity, status: it.status, sub_status: it.sub_status, permalink: it.permalink, listing_type_id: it.listing_type_id, attributes: it.attributes, pictures: it.pictures });

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORTA}`);
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);
  // ---- controle ----
  if (p === '/_sim/reset' && req.method === 'POST') { reset(); return responder(res, 200, { ok: true }); }
  if (p === '/_sim/itens') return responder(res, 200, [...estado.itens.values()].map((it) => ({ ...publico(it), descricao: estado.descricoes.get(it.id) || null })));
  if (p === '/_sim/eventos') return responder(res, 200, estado.eventos);
  let m = /^\/_sim\/itens\/([^/]+)\/(moderar|encerrar)$/.exec(p);
  if (m && req.method === 'POST') {
    const it = estado.itens.get(m[1]);
    if (!it) return responder(res, 404, { message: 'item not found' });
    if (m[2] === 'moderar') { it.status = 'under_review'; it.sub_status = ['forbidden']; } else { it.status = 'closed'; it.sub_status = []; }
    return responder(res, 200, publico(it));
  }
  m = /^\/ws\/(\d{8})\/json\/?$/.exec(p);
  if (m) return responder(res, 200, CEPS[m[1]] ? { cep: m[1], ...CEPS[m[1]] } : { erro: true });
  if (p === '/_sim/avisos-envio') return responder(res, 200, estado.avisos);
  if (p === '/_sim/falhar-aviso' && req.method === 'POST') { estado.falharAviso = Number((await corpo(req)).vezes || 1); return responder(res, 200, { ok: true }); }
  if (p === '/_sim/notas') return responder(res, 200, [...estado.notas.entries()].map(([id, xml]) => ({ id, xml })));
  if (p === '/_sim/vendas' && req.method === 'POST') {
    const b = await corpo(req);
    const it = estado.itens.get(b.item_id);
    if (!it) return responder(res, 404, { message: 'item not found' });
    const qtd = Number(b.quantidade || 1);
    if (it.available_quantity < qtd) return responder(res, 400, { message: 'sem estoque no anúncio' });
    it.available_quantity -= qtd;
    const pct = it.listing_type_id === 'gold_pro' ? 17 : 12;
    const fixo = it.listing_type_id !== 'gold_pro' && it.price < 79 ? 6 : 0;
    const envioId = ++estado.seqEnvio;
    const pedidoId = ++estado.seqPedido;
    const cep = String(b.cep || '20040002');
    const cidade = CEPS[cep] || { localidade: 'Rio de Janeiro', uf: 'RJ' };
    estado.envios.set(String(envioId), {
      // b.modo: 'me1' (envio por conta do vendedor) ou 'full'; padrao Mercado Envios (agencia)
      id: envioId, order_id: pedidoId, status: 'ready_to_ship', substatus: ['me1', 'custom'].includes(b.modo) ? null : 'invoice_pending', mode: ['me1', 'custom'].includes(b.modo) ? b.modo : 'me2',
      logistic_type: b.modo === 'full' ? 'fulfillment' : ['me1', 'custom'].includes(b.modo) ? 'default' : 'drop_off', tracking_number: null,
      receiver_id: 77001, sender_id: USUARIO.id, date_created: new Date().toISOString(), site_id: 'MLB',
      receiver_address: { receiver_name: 'Marina Compradora', receiver_phone: '21988887777', street_name: 'Rua do Ouvidor', street_number: '50', comment: 'Apto 101',
        zip_code: cep, city: { name: cidade.localidade }, state: { id: `BR-${cidade.uf}`, name: cidade.uf }, neighborhood: { name: 'Centro' } },
      shipping_option: { name: 'Padrão', cost: 0, list_cost: b.frete_vendedor ? Number(b.frete_vendedor) : 0 },
    });
    const ped = {
      id: pedidoId, status: 'paid', date_created: new Date().toISOString(), total_amount: Math.round(it.price * qtd * 100) / 100, currency_id: 'BRL', pack_id: b.pack ? 2000000000000 + pedidoId : null,
      order_items: [{ item: { id: it.id, title: it.title }, quantity: qtd, unit_price: it.price, sale_fee: Math.round((it.price * pct / 100 + fixo) * 100) / 100 }],
      buyer: { id: 77001, nickname: 'MARINACOMPRA', first_name: 'Marina', last_name: 'Compradora' },
      shipping: { id: envioId }, payments: [{ id: 555, status: 'approved', total_paid_amount: Math.round(it.price * qtd * 100) / 100 }],
      cpf: b.cpf === undefined ? '52998224725' : b.cpf,
    };
    estado.pedidos.set(String(pedidoId), ped);
    return responder(res, 201, ped);
  }
  m = /^\/_sim\/envios\/([^/]+)\/(enviar|entregar)$/.exec(p);
  if (m && req.method === 'POST') {
    const e = estado.envios.get(m[1]);
    if (!e) return responder(res, 404, { message: 'shipment not found' });
    if (m[2] === 'enviar') { e.status = 'shipped'; e.substatus = null; e.tracking_number = e.tracking_number || `BR${e.id}ML`; } else { e.status = 'delivered'; e.substatus = null; }
    return responder(res, 200, e);
  }
  m = /^\/_sim\/vendas\/([^/]+)\/cancelar$/.exec(p);
  if (m && req.method === 'POST') {
    const o = estado.pedidos.get(m[1]);
    if (!o) return responder(res, 404, { message: 'order not found' });
    o.status = 'cancelled';
    const e = estado.envios.get(String(o.shipping.id)); if (e) e.status = 'cancelled';
    return responder(res, 200, o);
  }
  // ---- OAuth ----
  if (p === '/authorization') {
    if (q.client_id !== 'ML-SIM-APP') return responder(res, 400, { message: 'invalid client_id' });
    const volta = new URL(q.redirect_uri);
    if (q.negar) volta.searchParams.set('error', 'access_denied');
    else { const code = `TG-CODE-${rnd()}`; estado.codigos.set(code, q.redirect_uri); volta.searchParams.set('code', code); }
    volta.searchParams.set('state', q.state || '');
    res.writeHead(302, { location: volta.toString() });
    return res.end();
  }
  if (p === '/oauth/token' && req.method === 'POST') {
    const b = await corpo(req);
    if (b.client_id !== 'ML-SIM-APP' || String(b.client_secret || '').length < 8) return responder(res, 401, { message: 'invalid client', error: 'invalid_client' });
    if (b.grant_type === 'authorization_code') {
      const uri = estado.codigos.get(b.code);
      if (!uri || uri !== b.redirect_uri) return responder(res, 400, { message: 'invalid code or redirect_uri', error: 'invalid_grant' });
      estado.codigos.delete(b.code);
      estado.eventos.push({ tipo: 'token_codigo' });
      return responder(res, 200, emitir());
    }
    if (b.grant_type === 'refresh_token') {
      if (!estado.refresh.get(b.refresh_token)) return responder(res, 400, { message: 'invalid refresh_token', error: 'invalid_grant' });
      estado.refresh.delete(b.refresh_token); // uso unico
      estado.eventos.push({ tipo: 'token_renovado' });
      return responder(res, 200, emitir());
    }
    return responder(res, 400, { message: 'unsupported grant_type' });
  }
  // ---- API (precisa do token) ----
  if (!autorizado(req)) return responder(res, 401, { message: 'invalid access token', error: 'unauthorized', status: 401 });
  if (p === '/users/me') return responder(res, 200, USUARIO);
  // ---- vendas ----
  if (p === '/orders/search') {
    const lista = [...estado.pedidos.values()].filter((o) => String(q.seller) === String(USUARIO.id)).sort((a, b) => b.date_created.localeCompare(a.date_created));
    return responder(res, 200, { results: lista.map(({ cpf, ...o }) => o), paging: { total: lista.length, offset: 0, limit: 50 } });
  }
  m = /^\/orders\/(\d+)(\/billing_info)?$/.exec(p);
  if (m) {
    const o = estado.pedidos.get(m[1]);
    if (!o) return responder(res, 404, { message: 'order not found' });
    if (m[2]) return responder(res, 200, { billing_info: o.cpf ? { doc_type: 'CPF', doc_number: o.cpf } : {} });
    const { cpf, ...pub } = o;
    return responder(res, 200, pub);
  }
  // me1: notificacao do vendedor (V2). Regras da documentacao: service_id do pais (MLB = 11), date ISO, substatus sempre
  // presente (null JSON), tracking_number e tracking_url juntos, delivered/not_delivered finalizam, "shipped" antes do resto.
  m = /^\/v2\/shipments\/(\d+)\/seller_notifications$/.exec(p);
  if (m && req.method === 'POST') {
    const e = estado.envios.get(m[1]);
    if (!e) return responder(res, 404, { message: 'shipment not found' });
    if (estado.falharAviso > 0) { estado.falharAviso--; return responder(res, 503, { message: 'service unavailable' }); }
    const b = await corpo(req);
    const erro = (st, code, message) => responder(res, st, { status_code: st, error_code: code, message, timestamp: new Date().toISOString(), request_id: rnd() });
    if (e.sender_id !== USUARIO.id) return erro(403, 'forbidden_client', 'caller.id is not shipment sender');
    if (e.mode !== 'me1') return erro(400, 'shipment_mode_is_not_me1', 'Shipment mode is not ME1');
    const pl = b.payload || {};
    if (pl.service_id !== 11 || !pl.date || Number.isNaN(Date.parse(pl.date)) || !('substatus' in b) || b.substatus === 'null'
      || !['shipped', 'delivered', 'not_delivered'].includes(b.status) || !!b.tracking_number !== !!b.tracking_url) return erro(400, 'invalid_seller_json_format', 'Invalid json format from seller');
    if (Date.parse(pl.date) < Date.parse(e.date_created) - 1000) return erro(400, 'event_date_before_shipment_creation_date', 'Date value predates the shipment');
    if (['delivered', 'not_delivered'].includes(e.status) || (b.status !== 'shipped' && e.status !== 'shipped') || (b.status === 'shipped' && b.substatus !== null && e.status !== 'shipped')) return erro(403, 'bad_request', 'Status-substatus not allowed');
    e.status = b.status; e.substatus = b.substatus;
    if (b.tracking_number) { e.tracking_number = b.tracking_number; e.tracking_url = b.tracking_url; }
    estado.avisos.push({ envio: e.id, via: 'seller_notifications', status: b.status, substatus: b.substatus, tracking_number: b.tracking_number || null, tracking_url: b.tracking_url || null });
    return responder(res, 200, { status: 'OK' });
  }
  m = /^\/shipments\/(\d+)$/.exec(p);
  // custom (envio personalizado): PUT com receiver_id; pending -> shipped (exige tracking_number) -> delivered
  if (m && req.method === 'PUT') {
    const e = estado.envios.get(m[1]);
    if (!e) return responder(res, 404, { message: 'shipment not found' });
    if (estado.falharAviso > 0) { estado.falharAviso--; return responder(res, 503, { message: 'service unavailable' }); }
    const b = await corpo(req);
    if (e.mode !== 'custom') return responder(res, 400, { message: 'only custom shipments can be updated' });
    if (Number(b.receiver_id) !== e.receiver_id) return responder(res, 400, { message: 'invalid receiver_id' });
    if (e.status === 'cancelled') return responder(res, 400, { message: 'shipment cancelled' });
    if (b.status === 'shipped' && !b.tracking_number) return responder(res, 400, { message: 'tracking_number is required' });
    if (b.status && !['shipped', 'delivered'].includes(b.status)) return responder(res, 400, { message: 'invalid status' });
    if (b.status) e.status = b.status;
    if (b.tracking_number) e.tracking_number = String(b.tracking_number);
    estado.avisos.push({ envio: e.id, via: 'put', status: b.status || null, tracking_number: b.tracking_number || null, speed: b.speed || null });
    return responder(res, 200, e);
  }
  if (m) { const e = estado.envios.get(m[1]); return e ? responder(res, 200, e) : responder(res, 404, { message: 'shipment not found' }); }
  if (p === '/shipment_labels') {
    const e = estado.envios.get(String(q.shipment_ids));
    if (!e) return responder(res, 404, { message: 'shipment not found' });
    if (e.substatus === 'invoice_pending') return responder(res, 400, { message: 'invoice pending', cause: [{ code: 'shipment.invoice.pending', message: 'Invoice pending for this shipment' }] });
    if (e.mode === 'me1' || e.logistic_type === 'fulfillment') return responder(res, 400, { message: 'label not available for this shipment' });
    res.writeHead(200, { 'content-type': 'application/pdf' });
    return res.end(await pdfSimulado(`Etiqueta Mercado Envios ${e.id}`));
  }
  m = /^\/packs\/(\d+)\/fiscal_documents$/.exec(p);
  if (m && req.method === 'POST') {
    const partes = []; for await (const c of req) partes.push(c);
    const bruto = Buffer.concat(partes).toString('utf8');
    if (!/multipart\/form-data/.test(req.headers['content-type'] || '') || !/name="fiscal_document"/.test(bruto) || !/<infNFe/.test(bruto)) return responder(res, 400, { message: 'fiscal_document (XML) is required' });
    const ped = estado.pedidos.get(m[1]) || [...estado.pedidos.values()].find((o) => String(o.pack_id) === m[1]);
    if (!ped) return responder(res, 404, { message: 'pack not found' });
    estado.notas.set(String(ped.id), bruto.slice(bruto.indexOf('<')));
    const e = estado.envios.get(String(ped.shipping.id)); if (e && e.substatus === 'invoice_pending') e.substatus = 'ready_to_print';
    return responder(res, 201, { id: `nf-${ped.id}`, status: 'accepted' });
  }
  if (p === '/sites/MLB/domain_discovery/search') {
    const t = String(q.q || '').toLowerCase();
    const cat = /bon[eé]/.test(t) ? 'MLB1234' : /refri/.test(t) ? 'MLB5678' : 'MLB9999';
    return responder(res, 200, [{ domain_id: `MLB-${cat}`, domain_name: CATS[cat].name, category_id: cat, category_name: CATS[cat].name, attributes: [] }]);
  }
  m = /^\/categories\/([^/]+)(\/attributes)?$/.exec(p);
  if (m) {
    if (!CATS[m[1]]) return responder(res, 404, { message: 'category not found' });
    return responder(res, 200, m[2] ? ATRIBUTOS : CATS[m[1]]);
  }
  if (p === '/sites/MLB/listing_prices') {
    const preco = Number(q.price || 0);
    const pct = q.listing_type_id === 'gold_pro' ? 17 : 12;
    const fixo = q.listing_type_id !== 'gold_pro' && preco < 79 ? 6 : 0;
    return responder(res, 200, { listing_type_id: q.listing_type_id, sale_fee_amount: Math.round((preco * pct / 100 + fixo) * 100) / 100, sale_fee_details: { percentage_fee: pct, fixed_fee: fixo, gross_amount: preco } });
  }
  if (p === '/items/validate' && req.method === 'POST') {
    const c = validarItem(await corpo(req));
    if (c.length) return erroValidacao(res, c);
    res.writeHead(204); return res.end();
  }
  if (p === '/items' && req.method === 'POST') {
    const b = await corpo(req);
    const c = validarItem(b);
    if (c.length) return erroValidacao(res, c);
    const id = `MLB${++estado.seq}`;
    const it = { ...b, id, status: 'active', sub_status: [], permalink: `https://produto.mercadolivre.com.br/${id.replace('MLB', 'MLB-')}-sim` };
    estado.itens.set(id, it);
    estado.eventos.push({ tipo: 'publicar', id });
    return responder(res, 201, publico(it));
  }
  if (p === '/items' && req.method === 'GET') {
    const ids = String(q.ids || '').split(',').filter(Boolean);
    return responder(res, 200, ids.map((id) => (estado.itens.has(id) ? { code: 200, body: publico(estado.itens.get(id)) } : { code: 404, body: { message: 'not found', id } })));
  }
  m = /^\/items\/([^/]+)(\/description)?$/.exec(p);
  if (m) {
    const it = estado.itens.get(m[1]);
    if (!it) return responder(res, 404, { message: 'item not found' });
    if (m[2] && req.method === 'POST') { estado.descricoes.set(it.id, (await corpo(req)).plain_text || ''); return responder(res, 201, { plain_text: estado.descricoes.get(it.id) }); }
    if (req.method === 'GET') return responder(res, 200, publico(it));
    if (req.method === 'PUT') {
      const b = await corpo(req);
      if (it.status === 'closed') return responder(res, 400, { message: 'Item closed', cause: [{ code: 'item.closed', message: 'O anúncio está encerrado' }] });
      if (b.price !== undefined) it.price = Number(b.price);
      if (b.title !== undefined) it.title = b.title;
      if (b.attributes !== undefined) it.attributes = b.attributes;
      if (b.status === 'paused') { it.status = 'paused'; it.sub_status = []; it.pausado_pelo_vendedor = true; }
      if (b.status === 'active') { it.pausado_pelo_vendedor = false; it.status = it.available_quantity > 0 ? 'active' : 'paused'; it.sub_status = it.available_quantity > 0 ? [] : ['out_of_stock']; }
      if (b.available_quantity !== undefined) {
        it.available_quantity = Number(b.available_quantity);
        if (it.available_quantity === 0 && it.status === 'active') { it.status = 'paused'; it.sub_status = ['out_of_stock']; }
        if (it.available_quantity > 0 && it.status === 'paused' && !it.pausado_pelo_vendedor && (it.sub_status || []).includes('out_of_stock')) { it.status = 'active'; it.sub_status = []; }
      }
      estado.eventos.push({ tipo: 'atualizar', id: it.id, campos: Object.keys(b) });
      return responder(res, 200, publico(it));
    }
  }
  responder(res, 404, { message: 'resource not found (simulador)' });
}).listen(PORTA, () => console.log(`Simulador do Mercado Livre em http://localhost:${PORTA}`));
