// Cliente da API do Mercado Livre (site MLB). Todos os caminhos ficam aqui.
//
// App da Calutec (um so, vale para todas as empresas): Master > Configuracoes > Mercado Livre, ou ML_CLIENT_ID /
// ML_CLIENT_SECRET. Cada empresa conecta a PROPRIA conta do Mercado Livre (OAuth: autoriza o app e volta para o GiroStock).
// ML_API_URL / ML_AUTH_URL trocam os enderecos (ex.: o simulador local, scripts/mercadolivre-simulador.mjs).
// Testes de verdade: "usuarios de teste" do proprio Mercado Livre (mesma API, sem dinheiro real).
const { requisicao, ErroPlataforma } = require('./http');
const guardadas = require('../services/credenciaisDelivery');

const SITE = 'MLB';
const api = () => (process.env.ML_API_URL || 'https://api.mercadolibre.com').replace(/\/+$/, '');
const auth = () => (process.env.ML_AUTH_URL || 'https://auth.mercadolivre.com.br').replace(/\/+$/, '');
function credenciais() {
  const c = guardadas.obter('mercadolivre', 'producao');
  return { clientId: c.id, clientSecret: c.segredo };
}
const configurado = () => { const c = credenciais(); return !!(c.clientId && c.clientSecret); };

// Mensagem legivel do erro do Mercado Livre ({ message, error, cause: [{ code, message }] }).
function mensagemDe(corpo) {
  if (!corpo) return '';
  if (typeof corpo === 'string') return corpo.slice(0, 300);
  const causas = Array.isArray(corpo.cause) ? corpo.cause.filter((c) => c && (c.type !== 'warning')).map((c) => c.message || c.code).filter(Boolean) : [];
  return [corpo.message || corpo.error, ...causas].filter(Boolean).join(' · ').slice(0, 600);
}

async function chamar(metodo, caminho, { token, json, form, query, arquivo, bruto } = {}) {
  const url = new URL(`${api()}${caminho}`);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const r = await requisicao(metodo, url.toString(), { headers: token ? { authorization: `Bearer ${token}` } : {}, json, form, arquivo, bruto, timeoutMs: 30000 });
  if (r.status >= 200 && r.status < 300) return r.corpo;
  const e = new ErroPlataforma(r.status, `Mercado Livre (${r.status}): ${mensagemDe(r.corpo) || 'falha na operação'}`, r.corpo);
  e.causas = r.corpo && Array.isArray(r.corpo.cause) ? r.corpo.cause : [];
  throw e;
}

// ---------- OAuth ----------
function urlAutorizacao(redirectUri, state) {
  const u = new URL(`${auth()}/authorization`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', credenciais().clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  return u.toString();
}
// { access_token, refresh_token, expires_in, user_id }
function trocarCodigo(code, redirectUri) {
  const c = credenciais();
  return chamar('POST', '/oauth/token', { form: { grant_type: 'authorization_code', client_id: c.clientId, client_secret: c.clientSecret, code, redirect_uri: redirectUri } });
}
// O refresh token e de uso unico: guarde o novo que volta.
function renovar(refreshToken) {
  const c = credenciais();
  return chamar('POST', '/oauth/token', { form: { grant_type: 'refresh_token', client_id: c.clientId, client_secret: c.clientSecret, refresh_token: refreshToken } });
}
const eu = (token) => chamar('GET', '/users/me', { token });

// ---------- categorias ----------
// Sugestoes de categoria pelo titulo: [{ domain_id, domain_name, category_id, category_name }]
const sugerirCategorias = (token, q) => chamar('GET', `/sites/${SITE}/domain_discovery/search`, { token, query: { q, limit: 5 } });
const categoria = (token, id) => chamar('GET', `/categories/${encodeURIComponent(id)}`, { token });
// [{ id, name, value_type, tags: { required, catalog_required, ... }, values: [{ id, name }], allowed_units }]
const atributosDaCategoria = (token, id) => chamar('GET', `/categories/${encodeURIComponent(id)}/attributes`, { token });
// Comissao do Mercado Livre para um preco: { sale_fee_amount, sale_fee_details: { percentage_fee, fixed_fee } }
async function comissao(token, { preco, categoriaId, tipo }) {
  const r = await chamar('GET', `/sites/${SITE}/listing_prices`, { token, query: { price: preco, category_id: categoriaId, listing_type_id: tipo } });
  return Array.isArray(r) ? r.find((x) => x.listing_type_id === tipo) || r[0] : r;
}

// ---------- anuncios ----------
const validar = (token, item) => chamar('POST', '/items/validate', { token, json: item });
const publicar = (token, item) => chamar('POST', '/items', { token, json: item });
const descricao = (token, itemId, texto) => chamar('POST', `/items/${encodeURIComponent(itemId)}/description`, { token, json: { plain_text: texto } });
const atualizar = (token, itemId, campos) => chamar('PUT', `/items/${encodeURIComponent(itemId)}`, { token, json: campos });
// Varios anuncios de uma vez (ate 20): [{ code, body: { id, status, sub_status, price, available_quantity, permalink } }]
const varios = (token, ids) => chamar('GET', '/items', { token, query: { ids: ids.join(','), attributes: 'id,status,sub_status,price,available_quantity,permalink' } });

// ---------- vendas (etapa 3) ----------
const pedido = (token, id) => chamar('GET', `/orders/${encodeURIComponent(id)}`, { token });
// Vendas recentes da conta: { results: [pedido], paging }
const buscarPedidos = (token, vendedorId, desde) => chamar('GET', '/orders/search', { token, query: { seller: vendedorId, 'order.date_created.from': desde, sort: 'date_desc', limit: 50 } });
const envio = (token, id) => chamar('GET', `/shipments/${encodeURIComponent(id)}`, { token });
// Dados fiscais do comprador (CPF/CNPJ) para a nota
const faturamento = (token, pedidoId) => chamar('GET', `/orders/${encodeURIComponent(pedidoId)}/billing_info`, { token });
// Etiqueta do Mercado Envios em PDF (Buffer)
async function etiqueta(token, envioId) {
  return chamar('GET', '/shipment_labels', { token, query: { shipment_ids: envioId, response_type: 'pdf' }, bruto: true });
}
// XML da NF-e para o Mercado Livre (vai para o pack; sem pack, o proprio pedido)
// Rastreio do vendedor (envio por conta propria):
//  - me1: notificacao do vendedor (V2). service_id do Mercado Envios 1 no Brasil = 11.
//  - custom (envio personalizado): PUT no envio com o comprador (receiver_id).
const SERVICO_ME1 = 11;
const avisarEnvioMe1 = (token, envioId, corpo) => chamar('POST', `/v2/shipments/${encodeURIComponent(envioId)}/seller_notifications`, { token, json: corpo });
const atualizarEnvioPersonalizado = (token, envioId, campos) => chamar('PUT', `/shipments/${encodeURIComponent(envioId)}`, { token, json: campos });

const enviarNota = (token, packId, xml, chave) => chamar('POST', `/packs/${encodeURIComponent(packId)}/fiscal_documents`, { token, arquivo: { campo: 'fiscal_document', nome: `${chave || 'nfe'}.xml`, tipo: 'text/xml', conteudo: xml } });

module.exports = {
  pedido, buscarPedidos, envio, faturamento, etiqueta, enviarNota, avisarEnvioMe1, atualizarEnvioPersonalizado, SERVICO_ME1,
  SITE, configurado, credenciais, urlAutorizacao, trocarCodigo, renovar, eu,
  sugerirCategorias, categoria, atributosDaCategoria, comissao, validar, publicar, descricao, atualizar, varios, ErroPlataforma,
};
