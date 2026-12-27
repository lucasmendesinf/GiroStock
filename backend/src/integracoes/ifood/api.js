// Cliente da API do iFood (Merchant API). Todos os caminhos ficam aqui: se a homologacao apontar diferenca,
// o ajuste e neste arquivo.
//
// Credenciais dos apps (da Calutec, iguais para todas as empresas), uma por ambiente; cada loja escolhe o seu.
// Cadastradas no painel Master (services/credenciaisDelivery.js); sem cadastro, valem as variaveis
//   producao: IFOOD_CLIENT_ID / IFOOD_CLIENT_SECRET          teste: IFOOD_TESTE_CLIENT_ID / IFOOD_TESTE_CLIENT_SECRET
// So a autenticacao muda entre os ambientes (o token ja identifica o app nas demais chamadas).
// IFOOD_API_URL troca o endereco base (ex.: o simulador local, scripts/ifood-simulador.mjs).
// Fluxo do app distribuido: userCode -> a loja autoriza no Portal do Parceiro -> authorizationCode -> tokens.
// App centralizado (so no ambiente de teste): token direto com Client ID/Secret, sem refresh token.
const { requisicao, ErroPlataforma } = require('../http');

const teste = require('../testeSimulado');
const guardadas = require('../../services/credenciaisDelivery');

// Modo teste: o iFood e simulado dentro do servidor (integracoes/testeSimulado.js), sem credenciais e sem rede.
const base = () => (process.env.IFOOD_API_URL || 'https://merchant-api.ifood.com.br').replace(/\/+$/, '');
const AMBIENTES = ['producao', 'teste'];
// Fotos do cardapio do iFood: o item traz so o caminho (imagePath). IFOOD_IMAGENS_URL troca o endereco (simulador).
// Com IFOOD_API_URL apontando para o simulador, as fotos tambem vem dele.
const baseImagens = () => (process.env.IFOOD_IMAGENS_URL || (process.env.IFOOD_API_URL ? `${base()}/_sim/imagens` : 'https://static-images.ifood.com.br/image/upload/t_high/pratos')).replace(/\/+$/, '');
// Baixa a foto de um item (so jpg/png ate 5 MB; caminho relativo, nunca outro endereco). Falhou: null.
async function baixarImagem(caminho) {
  const c = String(caminho || '').replace(/^\/+/, '');
  if (!c || /:\/\/|\.\.|[\s?#\\]/.test(c) || c.length > 300) return null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    const r = await fetch(`${baseImagens()}/${c}`, { signal: ctrl.signal }).finally(() => clearTimeout(t));
    const mime = String(r.headers.get('content-type') || '').split(';')[0].trim();
    if (!r.ok || !['image/jpeg', 'image/png'].includes(mime)) return null;
    const dados = Buffer.from(await r.arrayBuffer());
    if (dados.length === 0 || dados.length > 5 * 1024 * 1024) return null;
    return { mime, dados };
  } catch {
    return null;
  }
}
function credenciais(ambiente = 'producao') {
  if (teste.ativo()) return { clientId: 'teste', clientSecret: 'teste' };
  const c = guardadas.obter('ifood', ambiente);
  return { clientId: c.id, clientSecret: c.segredo };
}
// Sem ambiente: ha algum app configurado.
function configurado(ambiente) {
  if (!ambiente) return AMBIENTES.some((a) => configurado(a));
  const c = credenciais(ambiente);
  return !!(c.clientId && c.clientSecret);
}

const CAMINHOS = {
  userCode: '/authentication/v1.0/oauth/userCode',
  token: '/authentication/v1.0/oauth/token',
  merchants: '/merchant/v1.0/merchants',
  polling: '/events/v1.0/events:polling',
  ack: '/events/v1.0/events/acknowledgment',
  pedido: (id) => `/order/v1.0/orders/${encodeURIComponent(id)}`,
  acao: (id, acao) => `/order/v1.0/orders/${encodeURIComponent(id)}/${acao}`,
  disputa: (id, acao) => `/order/v1.0/disputes/${encodeURIComponent(id)}/${acao}`,
  // Catalogo v2: status (AVAILABLE/UNAVAILABLE) de itens e complementos em lote pelo codigo PDV (externalCode).
  // A CONFIRMAR NA HOMOLOGACAO: o caminho e o formato do corpo (lista de { externalCode, status }).
  disponibilidade: (merchantId) => `/catalog/v2.0/merchants/${encodeURIComponent(merchantId)}/products/status`,
  // Catalog API v2 (developer.ifood.com.br > Catalog > Endpoints)
  catalogos: (m) => `/catalog/v2.0/merchants/${encodeURIComponent(m)}/catalogs`,
  categorias: (m) => `/catalog/v2.0/merchants/${encodeURIComponent(m)}/categories`,
  itens: (m) => `/catalog/v2.0/merchants/${encodeURIComponent(m)}/items`,
  // item completo (item, produtos, grupos de complementos e opcoes): A CONFIRMAR NA HOMOLOGACAO
  itemCompleto: (m, id) => `/catalog/v2.0/merchants/${encodeURIComponent(m)}/items/${encodeURIComponent(id)}/flat`,
  precos: (m) => `/catalog/v2.0/merchants/${encodeURIComponent(m)}/products/price`,
  // Shipping (Entrega Facil / Sob Demanda): pedido de outro canal + entregador iFood
  entregaCotacao: (m) => `/shipping/v1.0/merchants/${encodeURIComponent(m)}/deliveryAvailabilities`,
  entregaCriar: (m) => `/shipping/v1.0/merchants/${encodeURIComponent(m)}/orders`,
  entrega: (id, acao) => `/shipping/v1.0/orders/${encodeURIComponent(id)}/${acao}`,
  // Merchant API: situacao da loja no iFood e interrupcoes (pausas com inicio, fim e descricao)
  statusLoja: (m) => `/merchant/v1.0/merchants/${encodeURIComponent(m)}/status`,
  interrupcoes: (m) => `/merchant/v1.0/merchants/${encodeURIComponent(m)}/interruptions`,
  interrupcao: (m, id) => `/merchant/v1.0/merchants/${encodeURIComponent(m)}/interruptions/${encodeURIComponent(id)}`,
};

function mensagemDe(corpo) {
  if (!corpo) return '';
  if (typeof corpo === 'string') return corpo.slice(0, 200);
  const e = corpo.error || corpo;
  return String(e.message || e.description || e.code || JSON.stringify(corpo)).slice(0, 200);
}

async function chamar(metodo, caminho, { token, ...opcoes } = {}) {
  const headers = { ...(opcoes.headers || {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = teste.ativo() ? await teste.chamarIfood(metodo, caminho, { ...opcoes, headers }) : await requisicao(metodo, base() + caminho, { ...opcoes, headers });
  if (r.status >= 400) throw new ErroPlataforma(r.status, `iFood respondeu ${r.status}${mensagemDe(r.corpo) ? `: ${mensagemDe(r.corpo)}` : ''}`, r.corpo);
  return r;
}

// ---------- autenticacao ----------
async function gerarCodigoVinculo(ambiente) {
  await guardadas.atualizar();
  const { clientId } = credenciais(ambiente);
  const r = await chamar('POST', CAMINHOS.userCode, { form: { clientId } });
  return r.corpo; // { userCode, authorizationCodeVerifier, verificationUrl, verificationUrlComplete, expiresIn }
}

async function tokenPorCodigo(authorizationCode, authorizationCodeVerifier, ambiente) {
  await guardadas.atualizar();
  const { clientId, clientSecret } = credenciais(ambiente);
  const r = await chamar('POST', CAMINHOS.token, { form: { grantType: 'authorization_code', clientId, clientSecret, authorizationCode, authorizationCodeVerifier } });
  return r.corpo; // { accessToken, refreshToken, expiresIn, type }
}

async function renovarToken(refreshToken, ambiente) {
  await guardadas.atualizar();
  const { clientId, clientSecret } = credenciais(ambiente);
  const r = await chamar('POST', CAMINHOS.token, { form: { grantType: 'refresh_token', clientId, clientSecret, refreshToken } });
  return r.corpo;
}

const centralizado = (ambiente) => ambiente === 'teste' && !teste.ativo() && !!guardadas.obter('ifood', 'teste').centralizado;

async function tokenDoApp(ambiente) {
  await guardadas.atualizar();
  const { clientId, clientSecret } = credenciais(ambiente);
  const r = await chamar('POST', CAMINHOS.token, { form: { grantType: 'client_credentials', clientId, clientSecret } });
  return r.corpo; // { accessToken, expiresIn, type }
}

// ---------- lojas da conta ----------
async function lojas(token) {
  const r = await chamar('GET', CAMINHOS.merchants, { token });
  return Array.isArray(r.corpo) ? r.corpo.map((m) => ({ id: m.id, nome: m.name || m.corporateName || m.id })) : [];
}

// ---------- eventos (polling a cada 30 s; ACK so depois de gravar) ----------
async function eventos(token, merchantIds) {
  const r = await chamar('GET', CAMINHOS.polling, { token, headers: { 'x-polling-merchants': merchantIds.join(',') } });
  return r.status === 204 || !Array.isArray(r.corpo) ? [] : r.corpo;
}
async function confirmarRecebimento(token, ids) {
  if (ids.length === 0) return;
  for (let i = 0; i < ids.length; i += 1000) {
    await chamar('POST', CAMINHOS.ack, { token, json: ids.slice(i, i + 1000).map((id) => ({ id })) });
  }
}

// ---------- pedido ----------
async function pedido(token, id) {
  try {
    return (await chamar('GET', CAMINHOS.pedido(id), { token })).corpo;
  } catch (err) {
    // Pedidos gerados no Portal de Testes podem exigir o contexto de homologação para consultar os detalhes.
    // Tentamos apenas após 404; pedidos reais seguem no endpoint normal e esta chamada é somente leitura.
    if (!(err instanceof ErroPlataforma) || err.status !== 404) throw err;
    return (await chamar('GET', CAMINHOS.pedido(id), { token, headers: { 'x-request-homologation': 'true' } })).corpo;
  }
}
// Acoes respondem 202 (aceito); o resultado chega depois como evento (CFM, RTP, DSP, CAN...).
const acao = (nome) => (token, id, corpo) => chamar('POST', CAMINHOS.acao(id, nome), { token, json: corpo === undefined ? undefined : corpo });
const confirmar = acao('confirm');
const iniciarPreparo = acao('startPreparation');
const prontoParaRetirada = acao('readyToPickup');
const despachar = acao('dispatch');
async function motivosCancelamento(token, id) {
  const r = await chamar('GET', CAMINHOS.acao(id, 'cancellationReasons'), { token });
  return Array.isArray(r.corpo) ? r.corpo.map((m) => ({ codigo: String(m.cancelCodeId || m.code || m.cancellationCode), descricao: m.description || m.reason || '' })) : [];
}
async function solicitarCancelamento(token, id, codigo, motivo) {
  return chamar('POST', CAMINHOS.acao(id, 'requestCancellation'), { token, json: { reason: motivo, cancellationCode: codigo } });
}
// Plataforma de negociacao (o cliente pediu cancelamento depois de confirmado): aceitar ou recusar.
async function responderDisputa(token, disputaId, aceitar, motivo) {
  return chamar('POST', CAMINHOS.disputa(disputaId, aceitar ? 'accept' : 'reject'), { token, json: motivo ? { reason: motivo } : {} });
}

// ---------- cardapio: pausar / reativar pelo codigo PDV ----------
async function alterarDisponibilidade(token, merchantId, itens) {
  if (itens.length === 0) return null;
  const r = await chamar('PATCH', CAMINHOS.disponibilidade(merchantId), {
    token, json: itens.map((i) => ({ externalCode: i.codigo, status: i.status, resources: [i.tipo === 'complemento' ? 'OPTION' : 'ITEM'] })),
  });
  return r.corpo; // pode trazer um batchId (processamento assincrono no iFood)
}

// ---------- cardapio: enviar produtos (Catalog API v2) ----------
async function catalogos(token, merchantId) {
  const r = await chamar('GET', CAMINHOS.catalogos(merchantId), { token });
  return Array.isArray(r.corpo) ? r.corpo : [];
}
// Categorias com os itens (include_items=true): devolve tambem os itens ja no iFood por codigo PDV.
async function categorias(token, merchantId) {
  const r = await chamar('GET', `${CAMINHOS.categorias(merchantId)}?include_items=true`, { token });
  const lista = Array.isArray(r.corpo) ? r.corpo : (r.corpo && Array.isArray(r.corpo.categories) ? r.corpo.categories : []);
  return lista.map((c) => ({
    id: c.id, nome: c.name, status: c.status,
    itens: (Array.isArray(c.items) ? c.items : []).map((i) => ({
      id: i.id, codigo: i.externalCode ? String(i.externalCode).toUpperCase() : null,
      produtoId: i.productId || (i.product && i.product.id) || (Array.isArray(i.products) && i.products[0] ? i.products[0].id : null),
      // para importar o cardapio montado no portal (nome/descricao podem vir no item ou no produto dele)
      nome: i.name || (i.product && i.product.name) || (Array.isArray(i.products) && i.products[0] ? i.products[0].name : null) || null,
      descricao: i.description || (i.product && i.product.description) || (Array.isArray(i.products) && i.products[0] ? i.products[0].description : null) || '',
      preco: Number((i.price && i.price.value) ?? i.price ?? 0) || 0,
      imagem: i.imagePath || (i.product && i.product.imagePath) || (Array.isArray(i.products) && i.products[0] ? i.products[0].imagePath : null) || null,
      status: i.status || null,
    })),
  }));
}
async function criarCategoria(token, merchantId, nome) {
  const r = await chamar('POST', CAMINHOS.categorias(merchantId), { token, json: { name: nome, status: 'AVAILABLE', template: 'DEFAULT' } });
  return r.corpo; // { id, name, status, template }
}
// Item como esta no iFood ({ item, products, optionGroups, options }); nao existe mais: null.
async function itemCompleto(token, merchantId, itemId) {
  try {
    const r = await chamar('GET', CAMINHOS.itemCompleto(merchantId, itemId), { token });
    return r.corpo && r.corpo.item ? r.corpo : null;
  } catch (err) {
    if (err instanceof ErroPlataforma && err.status === 404) return null;
    throw err;
  }
}
// Adicionais de um item no formato "flat" do catalogo v2: o produto principal (item.productId) lista os grupos que
// oferece com minimo/maximo (products[].optionGroups [{ id, min, max }]); cada grupo (optionGroups[]) lista as opcoes
// (optionIds); cada opcao (options[]) tem preco, status, codigo PDV e o produto dela (onde fica o nome).
// Le com tolerancia (nome/codigo podem vir na opcao ou no produto dela; minimo/maximo no grupo).
function adicionaisDoItem(flat) {
  if (!flat || !flat.item) return [];
  const prods = new Map((Array.isArray(flat.products) ? flat.products : []).filter((x) => x && x.id).map((x) => [x.id, x]));
  const opcoes = new Map((Array.isArray(flat.options) ? flat.options : []).filter((x) => x && x.id).map((x) => [x.id, x]));
  const grupos = (Array.isArray(flat.optionGroups) ? flat.optionGroups : []).filter((g) => g && g.id);
  const principal = prods.get(flat.item.productId) || [...prods.values()].find((x) => Array.isArray(x.optionGroups)) || null;
  const limites = new Map((principal && Array.isArray(principal.optionGroups) ? principal.optionGroups : []).map((x) => [x.id, x]));
  const ordem = principal && Array.isArray(principal.optionGroups) ? principal.optionGroups.map((x) => x.id) : [];
  const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  return grupos
    .filter((g) => ordem.length === 0 || limites.has(g.id))
    .sort((a, b) => (ordem.indexOf(a.id) - ordem.indexOf(b.id)) || ((a.index || 0) - (b.index || 0)))
    .map((g) => {
      const lim = limites.get(g.id) || {};
      const ids = Array.isArray(g.optionIds) ? g.optionIds : (Array.isArray(g.options) ? g.options.map((o) => (typeof o === 'string' ? o : o.id)) : []);
      const minimo = num(lim.min ?? g.min) ?? 0;
      const maximo = num(lim.max ?? g.max) ?? Math.max(1, ids.length);
      return {
        id: String(g.id), nome: String(g.name || 'Adicionais').trim().slice(0, 80), codigo: g.externalCode ? String(g.externalCode).toUpperCase() : null,
        status: g.status || 'AVAILABLE', minimo: Math.max(0, Math.floor(minimo)), maximo: Math.max(1, Math.floor(maximo)),
        opcoes: ids.map((oid) => opcoes.get(oid)).filter(Boolean).sort((a, b) => (a.index || 0) - (b.index || 0)).map((o) => {
          const pr = prods.get(o.productId) || {};
          const codigo = o.externalCode || pr.externalCode;
          return {
            id: String(o.id), nome: String(o.name || pr.name || 'Opção').trim().slice(0, 80), codigo: codigo ? String(codigo).toUpperCase() : null,
            preco: Number(Number((o.price && o.price.value) ?? o.price ?? 0).toFixed(2)) || 0, status: o.status || 'AVAILABLE',
          };
        }),
      };
    })
    .filter((g) => g.opcoes.length > 0);
}

// Cria ou substitui o item inteiro (idempotente pelos ids). corpo = { item, products, optionGroups, options }
async function salvarItem(token, merchantId, corpo) {
  const r = await chamar('PUT', CAMINHOS.itens(merchantId), { token, json: corpo });
  return r.corpo;
}
// Precos em lote pelo codigo PDV: [{ codigo, preco }]
async function alterarPrecos(token, merchantId, itens) {
  if (itens.length === 0) return null;
  const r = await chamar('PATCH', CAMINHOS.precos(merchantId), { token, json: itens.map((i) => ({ externalCode: i.codigo, price: { value: i.preco }, resources: ['ITEM'] })) });
  return r.corpo;
}

// ---------- Shipping: entregador do iFood para pedido de outro canal ----------
async function cotarEntrega(token, merchantId, lat, lng) {
  const r = await chamar('GET', `${CAMINHOS.entregaCotacao(merchantId)}?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}`, { token });
  return r.corpo || {};
}
async function criarEntrega(token, merchantId, corpo) {
  const r = await chamar('POST', CAMINHOS.entregaCriar(merchantId), { token, json: corpo });
  return r.corpo || {}; // { id, trackingUrl }
}
async function motivosCancelarEntrega(token, id) {
  const r = await chamar('GET', CAMINHOS.entrega(id, 'cancellationReasons'), { token });
  return r.status === 204 || !Array.isArray(r.corpo) ? [] : r.corpo.map((m) => ({ codigo: String(m.cancelCodeId), descricao: m.description }));
}
async function cancelarEntrega(token, id, codigo, motivo) {
  await chamar('POST', CAMINHOS.entrega(id, 'cancel'), { token, json: { reason: motivo, cancellationCode: Number(codigo) } });
}
async function rastrearEntrega(token, id) {
  const r = await chamar('GET', CAMINHOS.entrega(id, 'tracking'), { token });
  return r.corpo || {};
}

// ---------- loja: situacao e interrupcoes ----------
// Situacao por operacao (DELIVERY, TAKEOUT...): { operation, available, state: OK|WARNING|CLOSED|ERROR, message, validations }
async function statusDaLoja(token, merchantId) {
  const r = await chamar('GET', CAMINHOS.statusLoja(merchantId), { token });
  return Array.isArray(r.corpo) ? r.corpo : r.corpo ? [r.corpo] : [];
}
async function interrupcoes(token, merchantId) {
  const r = await chamar('GET', CAMINHOS.interrupcoes(merchantId), { token });
  return Array.isArray(r.corpo) ? r.corpo : [];
}
// Pausa a loja no iFood de "inicio" ate "fim" (o iFood exige o fim). Devolve o id da interrupcao.
async function criarInterrupcao(token, merchantId, { inicio, fim, descricao }) {
  const r = await chamar('POST', CAMINHOS.interrupcoes(merchantId), {
    token, json: { description: String(descricao || 'Pausa pelo GiroStock').slice(0, 100), start: new Date(inicio).toISOString(), end: new Date(fim).toISOString() },
  });
  return r.corpo && r.corpo.id ? String(r.corpo.id) : null;
}
async function removerInterrupcao(token, merchantId, id) {
  try {
    await chamar('DELETE', CAMINHOS.interrupcao(merchantId, id), { token });
  } catch (err) {
    if (!(err instanceof ErroPlataforma) || err.status !== 404) throw err; // ja tinha acabado
  }
}

module.exports = {
  statusDaLoja, interrupcoes, criarInterrupcao, removerInterrupcao,
  cotarEntrega, criarEntrega, motivosCancelarEntrega, cancelarEntrega, rastrearEntrega,
  baixarImagem, itemCompleto, adicionaisDoItem, alterarDisponibilidade, catalogos, categorias, criarCategoria, salvarItem, alterarPrecos,
  AMBIENTES, configurado, centralizado, tokenDoApp, gerarCodigoVinculo, tokenPorCodigo, renovarToken, lojas, eventos, confirmarRecebimento, pedido,
  confirmar, iniciarPreparo, prontoParaRetirada, despachar, motivosCancelamento, solicitarCancelamento, responderDisputa, CAMINHOS,
};
