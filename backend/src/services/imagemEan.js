// Busca de imagem de produto pelo codigo de barras (EAN/GTIN). Roda SO no servidor (nunca no navegador do cliente), com cache.
//   1) Open Food Facts (gratis, sem chave; alimentos e bebidas): imagem frontal do produto.
//   2) Cosmos (Bluesoft), se COSMOS_TOKEN estiver configurado no ambiente: maior base brasileira de EAN (miniatura).
// A imagem vem em data URL para o painel mostrar e o usuario CONFIRMAR antes de salvar (o envio segue o upload normal do produto).
// Seguranca: so baixa de dominios conhecidos (https), limite de tamanho e tipo (jpeg/png/webp). Nada de dados da empresa vai ao servico.
const TIMEOUT_MS = 8000;
const LIMITE_BYTES = 2.5 * 1024 * 1024;
const TTL_ACHOU = 24 * 3600 * 1000;
const TTL_NAO_ACHOU = 3600 * 1000;
const cache = new Map();
const UA = process.env.IMAGEM_EAN_USER_AGENT || 'GiroStock/1.0 (busca de imagem de produto por EAN)';

const HOSTS_IMAGEM = [/^images\.openfoodfacts\.org$/, /^static\.openfoodfacts\.org$/, /^images\.openfoodfacts\.net$/, /(^|\.)bluesoft\.com\.br$/];
const hostPermitido = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && HOSTS_IMAGEM.some((r) => r.test(x.hostname)); } catch { return false; } };

async function buscar(url, opcoes = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try { return await fetch(url, { ...opcoes, signal: ctl.signal, headers: { 'user-agent': UA, accept: 'application/json,image/*', ...(opcoes.headers || {}) } }); } finally { clearTimeout(t); }
}

async function baixarImagem(url) {
  if (!hostPermitido(url)) return null;
  const r = await buscar(url).catch(() => null);
  if (!r || !r.ok) return null;
  const tipo = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^image\/(jpeg|png|webp)$/.test(tipo)) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length === 0 || buf.length > LIMITE_BYTES) return null;
  return { tipo, base64: buf.toString('base64'), bytes: buf.length };
}

async function openFoodFacts(ean) {
  const r = await buscar(`https://world.openfoodfacts.org/api/v2/product/${ean}.json?fields=product_name,brands,image_front_url,image_url`).catch(() => null);
  if (!r || !r.ok) return null;
  const j = await r.json().catch(() => null);
  const p = j && j.status === 1 ? j.product : null;
  const url = p && (p.image_front_url || p.image_url);
  if (!url) return null;
  const img = await baixarImagem(url);
  return img ? { fonte: 'Open Food Facts', nome: [p.product_name, p.brands].filter(Boolean).join(' · ') || null, ...img } : null;
}

async function cosmos(ean) {
  const token = String(process.env.COSMOS_TOKEN || '').trim();
  if (!token) return null;
  const r = await buscar(`https://api.cosmos.bluesoft.com.br/gtins/${ean}`, { headers: { 'X-Cosmos-Token': token } }).catch(() => null);
  if (!r || !r.ok) return null;
  const j = await r.json().catch(() => null);
  const url = j && (j.thumbnail || j.image);
  if (!url) return null;
  const img = await baixarImagem(url);
  return img ? { fonte: 'Cosmos (Bluesoft)', nome: j.description || null, ...img } : null;
}

function status() {
  return { open_food_facts: true, cosmos: !!String(process.env.COSMOS_TOKEN || '').trim() };
}

// Devolve { encontrado, fonte, nome, imagem } (imagem = data URL) ou { encontrado: false }. Nunca lanca por falha do servico externo.
async function imagemPorEan(ean) {
  const chave = String(ean);
  const c = cache.get(chave);
  if (c && c.ate > Date.now()) return c.valor;
  let r = null;
  try { r = await openFoodFacts(chave); } catch { r = null; }
  if (!r) { try { r = await cosmos(chave); } catch { r = null; } }
  const valor = r ? { encontrado: true, fonte: r.fonte, nome: r.nome, imagem: `data:${r.tipo};base64,${r.base64}` } : { encontrado: false };
  cache.set(chave, { valor, ate: Date.now() + (r ? TTL_ACHOU : TTL_NAO_ACHOU) });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return valor;
}

module.exports = { imagemPorEan, status, hostPermitido };
