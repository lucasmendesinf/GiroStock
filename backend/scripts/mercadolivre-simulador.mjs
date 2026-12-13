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
import http from 'node:http';
import crypto from 'node:crypto';

const PORTA = Number(process.env.SIM_PORT || 4994);
const USUARIO = { id: 900001, nickname: 'LOJA_TESTE_GIRO', email: 'loja.teste@mercadolivre.sim', site_id: 'MLB' };
let estado;
function reset() { estado = { codigos: new Map(), acessos: new Map(), refresh: new Map(), itens: new Map(), descricoes: new Map(), eventos: [], seq: 1000 }; }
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
