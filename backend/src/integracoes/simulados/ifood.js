// Simulador da API do iFood (Merchant API) reutilizavel: o script scripts/ifood-simulador.mjs (servidor HTTP para os testes
// automaticos) e o MODO TESTE do GiroStock (iFood de mentira dentro do servidor, sem rede) usam este mesmo codigo.
// Cada chamada de criarSimulador() tem o seu estado em memoria (lojas, pedidos, eventos, cardapio, entregas).
'use strict';
const crypto = require('crypto');

function criarSimulador(opcoes = {}) {
const BASE = opcoes.base || 'http://simulador-ifood.local';
const LOJAS = opcoes.lojas ? opcoes.lojas.map((l) => ({ ...l })) : [{ id: 'sim-loja-1', name: 'Lanchonete Simulada' }];
// leniente (modo teste do GiroStock): o estado fica so em memoria; depois de reiniciar o servidor os tokens, lojas e pedidos
// antigos continuam aceitos (nada de "reconecte o iFood" a cada atualizacao do sistema).
const leniente = !!opcoes.leniente;
const tokenLoja = new Map(); // token/refresh -> merchantId (vinculo feito para uma loja so)
const garantirLoja = (mid) => { if (leniente && mid && !LOJAS.some((l) => l.id === mid)) LOJAS.push({ id: mid, name: 'Loja (teste)' }); };
const pontoDa = (mid) => { const l = LOJAS.find((x) => x.id === mid); return l && l.ponto ? l.ponto : LOJA_PONTO; };
const id = () => crypto.randomUUID();
const codigos = new Map(); // userCode -> { verificador, autorizacao }
const autorizacoes = new Map(); // authorizationCode -> verificador
const tokens = new Set();
const refreshs = new Set();
const pedidos = new Map(); // id -> payload
let eventos = []; // { id, code, fullCode, orderId, merchantId, createdAt, metadata }
const acoes = [];
const disputas = new Map(); // disputeId -> orderId
const catalogo = new Map(); // merchantId -> Map(externalCode -> { status, em })
const categoriasSim = new Map(); // merchantId -> [{ id, name, status, template }]
const itensSim = new Map(); // merchantId -> Map(externalCode -> { itemId, productId, nome, preco, status, categoryId, imagem })
const interrupcoesSim = new Map(); // merchantId -> [{ id, description, start, end }]
const bloqueioSim = new Map(); // merchantId -> motivo (loja indisponivel pelo proprio iFood)
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let display = 1000;

const FULL = { PLC: 'PLACED', CFM: 'CONFIRMED', RTP: 'READY_TO_PICKUP', DSP: 'DISPATCHED', CON: 'CONCLUDED', CAN: 'CANCELLED', HSD: 'HANDSHAKE_DISPUTE', HSS: 'HANDSHAKE_SETTLEMENT' };
function evento(code, pedido, metadata) {
  eventos.push({ id: id(), code, fullCode: FULL[code] || code, orderId: pedido.id, merchantId: pedido.merchant.id, createdAt: new Date().toISOString(), salesChannel: 'IFOOD', metadata });
}
// ---------- Shipping (Entrega Facil / Sob Demanda) ----------
// Loja simulada na Praca da Se (SP). Cotacao: R$ 5,00 + R$ 1,50 por km; acima de 10 km -> DeliveryDistanceTooHigh.
const LOJA_PONTO = { lat: -23.55052, lng: -46.633308 };
const cotacoesSim = new Map(); // quoteId -> { merchantId, lat, lng, valor }
const entregasSim = new Map(); // id -> { merchantId, corpo, status, rastreio }
let shippingDesligado = false;
let falharBuscas = 0; // controle de teste: as proximas N buscas de pedido respondem 500 (o GiroStock nao pode perder o evento)
const CURTO = { REQUEST_DRIVER: 'RDR', ASSIGN_DRIVER: 'ADR', REQUEST_DRIVER_SUCCESS: 'RDS', REQUEST_DRIVER_FAILED: 'RDF', GOING_TO_ORIGIN: 'GTO', ARRIVED_AT_ORIGIN: 'AAO',
  COLLECTED: 'CLT', DELIVERY_IN_TRANSIT: 'DIT', ARRIVED_AT_DESTINATION: 'AAD', DELIVERY_DROP_CODE_REQUESTED: 'DDCR', DELIVERY_CONCLUDED: 'CON', CANCELLATION_REQUESTED: 'CAR', CANCELLED: 'CAN' };
function eventoEntrega(fullCode, idEntrega, metadata) {
  const e = entregasSim.get(idEntrega);
  eventos.push({ id: id(), code: CURTO[fullCode] || fullCode, fullCode, orderId: idEntrega, merchantId: e.merchantId, createdAt: new Date().toISOString(), salesChannel: 'POS', metadata });
}
function distanciaKm(a, b) {
  const r = 6371; const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat); const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}
// Passos do entregador (o teste manda um a um; o modo teste avanca sozinho em ~3 minutos ou pelo botao "avancar").
function passosEntrega(idEnt, e, tel) {
  const loja = pontoDa(e.merchantId);
  const dest = () => { const d = e.corpo.delivery.deliveryAddress.coordinates; return { lat: d.latitude, lng: d.longitude }; };
  return {
    alocar: () => { e.status = 'alocado'; e.rastreio = { lat: loja.lat + 0.004, lng: loja.lng + 0.003 }; e.desde = Date.now(); eventoEntrega('ASSIGN_DRIVER', idEnt, { workerName: 'Carlos Entregador' }); },
    a_caminho: () => { e.status = 'indo_loja'; e.desde = Date.now(); eventoEntrega('GOING_TO_ORIGIN', idEnt, {}); },
    na_loja: () => { e.status = 'na_loja'; e.rastreio = { ...loja }; e.desde = Date.now(); eventoEntrega('ARRIVED_AT_ORIGIN', idEnt, {}); },
    coletar: () => { e.status = 'em_rota'; const d = dest(); e.rastreio = { lat: (loja.lat + d.lat) / 2, lng: (loja.lng + d.lng) / 2 }; e.desde = Date.now(); eventoEntrega('COLLECTED', idEnt, {}); },
    codigo: () => { eventoEntrega('DELIVERY_DROP_CODE_REQUESTED', idEnt, { CODE: String((tel || {}).number || '').slice(-4) }); },
    no_destino: () => { e.status = 'no_destino'; e.rastreio = dest(); e.desde = Date.now(); eventoEntrega('ARRIVED_AT_DESTINATION', idEnt, {}); },
    concluir: () => { e.status = 'entregue'; e.rastreio = dest(); eventoEntrega('DELIVERY_CONCLUDED', idEnt, {}); },
    falhar: () => { e.status = 'falhou'; eventoEntrega('REQUEST_DRIVER_FAILED', idEnt, { reason: 'sem entregadores na região' }); },
  };
}
const SEQUENCIA = [['solicitada', 'alocar'], ['alocado', 'a_caminho'], ['indo_loja', 'na_loja'], ['na_loja', 'coletar'], ['em_rota', 'no_destino'], ['no_destino', 'concluir']];
function avancarEntrega(idEnt) {
  const e = entregasSim.get(idEnt);
  if (!e) return null;
  const passo = (SEQUENCIA.find(([st]) => st === e.status) || [])[1];
  if (!passo) return e.status;
  const tel = e.corpo.customer.phone || {};
  const ps = passosEntrega(idEnt, e, tel);
  ps[passo]();
  if (passo === 'coletar') ps.codigo();
  return e.status;
}
// Entrega automatica: cada passo depois de alguns segundos (so avanca se ainda estiver no passo anterior).
function agendarEntrega(idEnt) {
  const tempos = opcoes.entregaAutomatica;
  if (!tempos) return;
  SEQUENCIA.forEach(([st], i) => {
    const t = setTimeout(() => { const e = entregasSim.get(idEnt); if (e && e.status === st) avancarEntrega(idEnt); }, tempos[i]);
    if (t.unref) t.unref();
  });
}
// Posicao do entregador entre dois pontos conforme o tempo (modo teste: o motoboy "anda" no mapa).
function posicao(e) {
  if (!opcoes.entregaAutomatica || !e.desde) return e.rastreio;
  const loja = pontoDa(e.merchantId);
  const d = e.corpo.delivery.deliveryAddress.coordinates;
  const dest = { lat: d.latitude, lng: d.longitude };
  const ini = { lat: loja.lat + 0.004, lng: loja.lng + 0.003 };
  const tempos = opcoes.entregaAutomatica;
  const frac = (ms) => Math.max(0, Math.min(1, (Date.now() - e.desde) / ms));
  const entre = (a, b, f) => ({ lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f });
  if (e.status === 'indo_loja') return entre(ini, loja, frac(tempos[2] - tempos[1]));
  if (e.status === 'em_rota') return entre(loja, dest, frac(tempos[4] - tempos[3]));
  return e.rastreio;
}
const erroShip = (code, msg) => responder(400, { error: { code, message: msg || code } });

function emitirTokens(loja) {
  const accessToken = 'sim-at-' + crypto.randomBytes(12).toString('hex');
  const refreshToken = 'sim-rt-' + crypto.randomBytes(12).toString('hex');
  tokens.add(accessToken); refreshs.add(refreshToken);
  if (loja) { tokenLoja.set(accessToken, loja); tokenLoja.set(refreshToken, loja); }
  return { accessToken, refreshToken, type: 'bearer', expiresIn: Number(process.env.SIM_EXPIRA || 21600) };
}

function novoPedido(b) {
  const merchant = LOJAS.find((l) => l.id === (b.merchantId || 'sim-loja-1')) || LOJAS[0];
  const itens = (b.itens || [{ nome: 'X-Burguer', codigo: 'PRD-0004', quantidade: 1, preco: 25 }]).map((it, i) => {
    const opcoes = (it.opcoes || []).map((o, j) => ({ index: j, id: id(), name: o.nome, externalCode: o.codigo || null, quantity: o.quantidade || 1, unitPrice: o.preco || 0, price: (o.preco || 0) * (o.quantidade || 1) }));
    const opPreco = opcoes.reduce((s, o) => s + o.price, 0);
    const q = it.quantidade || 1;
    return {
      index: i, id: it.idCatalogo || id(), uniqueId: id(), name: it.nome, externalCode: it.codigo || null, ean: it.ean || null, unit: 'UN', quantity: q,
      unitPrice: it.preco, optionsPrice: opPreco, totalPrice: Number(((it.preco + opPreco) * q).toFixed(2)), price: it.preco * q, observations: it.observacao || null, options: opcoes,
    };
  });
  const subTotal = Number(itens.reduce((s, i) => s + i.totalPrice, 0).toFixed(2));
  const tipo = b.tipo || 'DELIVERY';
  const entregaIfood = b.entrega_ifood !== false;
  const taxa = tipo === 'DELIVERY' ? (b.taxa ?? 7) : 0;
  const desconto = b.desconto_loja || 0;
  const online = b.pago_online !== false;
  const total = Number((subTotal + taxa - desconto).toFixed(2));
  const p = {
    id: id(), displayId: String(++display), orderType: tipo, orderTiming: 'IMMEDIATE', salesChannel: 'IFOOD', category: 'FOOD', createdAt: new Date().toISOString(), isTest: true,
    merchant: { id: merchant.id, name: merchant.name },
    customer: { id: id(), name: b.cliente || 'Maria Cliente', documentNumber: null, phone: { number: '0800 705 0050', localizer: '12345678', localizerExpiration: new Date(Date.now() + 3 * 3600e3).toISOString() } },
    items: itens,
    benefits: desconto ? [{ value: desconto, target: 'CART', sponsorshipValues: [{ name: 'MERCHANT', value: desconto }, { name: 'IFOOD', value: 0 }] }] : [],
    total: { subTotal, deliveryFee: taxa, benefits: desconto, orderAmount: total, additionalFees: 0 },
    payments: online
      ? { prepaid: total, pending: 0, methods: [{ value: total, currency: 'BRL', method: 'CREDIT', type: 'ONLINE', card: { brand: 'VISA' } }] }
      : { prepaid: 0, pending: total, methods: [{ value: total, currency: 'BRL', method: b.metodo || 'CASH', type: 'OFFLINE', ...(b.troco_para ? { cash: { changeFor: b.troco_para } } : {}) }] },
    ...(tipo === 'DELIVERY' ? { delivery: { mode: 'DEFAULT', deliveredBy: entregaIfood ? 'IFOOD' : 'MERCHANT', deliveryDateTime: new Date(Date.now() + 45 * 60e3).toISOString(), pickupCode: '4321', observations: b.obs_entrega || null,
      deliveryAddress: { streetName: 'Rua XV de Novembro', streetNumber: '700', formattedAddress: 'Rua XV de Novembro, 700', neighborhood: 'Centro', complement: 'Apto 12', reference: 'Perto da praça', postalCode: '80020310', city: 'Curitiba', state: 'PR', country: 'BR' } } } : {}),
    ...(tipo === 'TAKEOUT' ? { takeout: { mode: 'DEFAULT', takeoutDateTime: new Date(Date.now() + 30 * 60e3).toISOString() } } : {}),
  };
  pedidos.set(p.id, p);
  evento('PLC', p);
  return p;
}


const autorizado = (headers) => { const t = String(headers.authorization || '').replace(/^Bearer /, ''); return tokens.has(t) || (leniente && /^sim-at-/.test(t)); };
function responder(status, corpo) { return { status, corpo: corpo === undefined ? null : corpo }; }

// Atende uma chamada como a API do iFood. endereco: caminho com query (ex.: /order/v1.0/orders/x); corpo ja interpretado.
async function atender(metodo, endereco, headers = {}, corpo = {}) {
  const url = new URL(endereco, BASE);
  const c = url.pathname;
  const b = corpo === undefined || corpo === null ? {} : corpo;
  try {
    // ---------- controle do simulador ----------
    if (c === '/_sim/pedidos' && metodo === 'POST') { const p = novoPedido(b); return responder(201, { id: p.id, displayId: p.displayId }); }
    if (c === '/_sim/autorizar') {
      const r = codigos.get(url.searchParams.get('userCode'));
      if (!r) return responder(404, { error: { message: 'código de vínculo inválido' } });
      r.autorizacao = r.autorizacao || 'SIM-' + crypto.randomBytes(4).toString('hex').toUpperCase();
      if (url.searchParams.get('merchantId')) r.loja = url.searchParams.get('merchantId');
      autorizacoes.set(r.autorizacao, { verificador: r.verificador, loja: r.loja || null });
      return responder(200, { authorizationCode: r.autorizacao, mensagem: 'Cole este código de autorização no GiroStock' });
    }
    if (c === '/_sim/acoes') return responder(200, acoes);
    if (c === '/_sim/entregas' && metodo === 'GET') return responder(200, Object.fromEntries(entregasSim));
    if (c === '/_sim/entregas/config' && metodo === 'POST') { shippingDesligado = !!b.desligado; return responder(200, { desligado: shippingDesligado }); }
    let me = c.match(/^\/_sim\/entregas\/([^/]+)\/([a-z_]+)$/);
    if (me && metodo === 'POST') {
      const e = entregasSim.get(me[1]);
      if (!e) return responder(404, { error: { message: 'entrega não encontrada' } });
      const passo = me[2];
      const tel = e.corpo.customer.phone || {};
      if (passo === 'proximo') { avancarEntrega(me[1]); return responder(200, { ok: true, status: e.status }); }
      const mapa = passosEntrega(me[1], e, tel);
      if (!mapa[passo]) return responder(400, { error: { message: 'passo inválido' } });
      mapa[passo]();
      return responder(200, { ok: true, status: e.status });
    }
    if (c === '/_sim/eventos') return responder(200, eventos);
    // controle de teste: o proprio iFood deixa a loja indisponivel (ex.: "Loja suspensa por atraso"); sem motivo = libera
    if (c === '/_sim/loja/bloqueio' && metodo === 'POST') { if (b.motivo) bloqueioSim.set(b.merchantId, String(b.motivo)); else bloqueioSim.delete(b.merchantId); return responder(200, { ok: true }); }
    if (c === '/_sim/interrupcoes') return responder(200, Object.fromEntries(interrupcoesSim));
    // controles de teste: falhar buscas de pedido, apagar as categorias do cardapio (como apagar no portal)
    if (c === '/_sim/falhar-buscas' && metodo === 'POST') { falharBuscas = Number(b.vezes) || 1; return responder(200, { falharBuscas }); }
    if (c === '/_sim/cardapio/apagar-categorias' && metodo === 'POST') {
      const mer = url.searchParams.get('merchantId');
      categoriasSim.set(mer, []);
      if (itensSim.has(mer)) itensSim.set(mer, new Map());
      return responder(200, { ok: true });
    }
    // controle de teste: cardapio montado a mao no portal do iFood (itens com ou sem codigo PDV, com fotos e complementos)
    if (c === '/_sim/cardapio/montar' && metodo === 'POST') {
      const mer = b.merchantId;
      categoriasSim.set(mer, []);
      itensSim.set(mer, new Map());
      for (const cat of b.categorias || []) {
        const nova = { id: id(), name: cat.name, status: 'AVAILABLE', template: 'DEFAULT' };
        categoriasSim.get(mer).push(nova);
        for (const i of cat.itens || []) {
          const itemId = i.id || id();
          itensSim.get(mer).set(i.externalCode || `__id:${itemId}`, {
            itemId, productId: id(), nome: i.name, descricao: i.description || '', preco: Number(i.price), status: i.status || 'AVAILABLE', categoryId: nova.id,
            imagePath: i.imagePath, imagem: !!i.imagePath, optionGroups: i.optionGroups || [], options: i.options || [],
            // formato completo dos adicionais: grupos do produto principal (min/max) e os produtos das opcoes (nome)
            limites: i.productOptionGroups || null, produtosOpcoes: i.optionProducts || [],
          });
        }
      }
      return responder(200, { ok: true, categorias: categoriasSim.get(mer) });
    }
    // fotos do cardapio (IFOOD_IMAGENS_URL aponta para ca nos testes): .png devolve uma imagem, o resto 404
    if (c.startsWith('/_sim/imagens/') && metodo === 'GET') {
      if (!c.endsWith('.png')) return responder(404, { error: { message: 'sem foto' } });
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      return { status: 200, binario: png, tipo: 'image/png' };
    }
    if (c === '/_sim/cardapio') return responder(200, Object.fromEntries([...itensSim].map(([mm, mapa]) => [mm, { categorias: categoriasSim.get(mm) || [], itens: Object.fromEntries(mapa) }])));
    if (c === '/_sim/catalogo') return responder(200, Object.fromEntries([...catalogo].map(([m, mapa]) => [m, Object.fromEntries(mapa)])));
    let m = c.match(/^\/_sim\/pedidos\/([^/]+)\/(cancelar-cliente|disputa|concluir|repetir)$/);
    if (m && metodo === 'POST') {
      const p = pedidos.get(m[1]);
      if (!p) return responder(404, {});
      if (m[2] === 'repetir') evento('PLC', p); // o iFood pode entregar o mesmo pedido mais de uma vez
      if (m[2] === 'cancelar-cliente') evento('CAN', p, { reason: 'Cliente desistiu' });
      if (m[2] === 'concluir') evento('CON', p);
      if (m[2] === 'disputa') { const disputeId = id(); disputas.set(disputeId, p.id); evento('HSD', p, { disputeId, action: 'CANCELLATION', message: 'Cliente pediu para cancelar', timeoutAction: 'ACCEPT_CANCELLATION', expiresAt: new Date(Date.now() + 5 * 60e3).toISOString(), acceptCancellationReasons: ['CUSTOMER_REQUEST'] }); }
      return responder(202, { ok: true });
    }

    // ---------- autenticacao ----------
    if (c === '/authentication/v1.0/oauth/userCode' && metodo === 'POST') {
      if (!b.clientId) return responder(400, { error: { message: 'clientId obrigatório' } });
      const userCode = crypto.randomBytes(3).toString('hex').toUpperCase();
      const verificador = crypto.randomBytes(16).toString('hex');
      codigos.set(userCode, { verificador });
      acoes.push({ acao: 'userCode', clientId: b.clientId });
      return responder(200, { userCode, authorizationCodeVerifier: verificador, verificationUrl: `${BASE}/_sim/autorizar`, verificationUrlComplete: `${BASE}/_sim/autorizar?userCode=${userCode}`, expiresIn: 600 });
    }
    if (c === '/authentication/v1.0/oauth/token' && metodo === 'POST') {
      if (!b.clientId || !b.clientSecret) return responder(401, { error: { message: 'credenciais do app inválidas' } });
      acoes.push({ acao: 'token', clientId: b.clientId, grantType: b.grantType });
      if (b.grantType === 'authorization_code') {
        const au = autorizacoes.get(b.authorizationCode);
        if (!au || au.verificador !== b.authorizationCodeVerifier) return responder(400, { error: { message: 'authorizationCode inválido' } });
        autorizacoes.delete(b.authorizationCode);
        return responder(200, emitirTokens(au.loja));
      }
      if (b.grantType === 'refresh_token') {
        if (!refreshs.has(b.refreshToken) && !(leniente && /^sim-rt-/.test(String(b.refreshToken || '')))) return responder(401, { error: { message: 'refreshToken inválido' } });
        refreshs.delete(b.refreshToken);
        return responder(200, emitirTokens(tokenLoja.get(b.refreshToken)));
      }
      // app centralizado (no simulador: Client ID com "central"): so o access token
      if (b.grantType === 'client_credentials') {
        if (!/central/.test(b.clientId)) return responder(401, { error: { message: 'Grant type not authorized for client' } });
        const { accessToken, expiresIn } = emitirTokens();
        return responder(200, { accessToken, expiresIn, type: 'bearer' });
      }
      return responder(400, { error: { message: 'grantType inválido' } });
    }

    if (!autorizado(headers)) return responder(401, { error: { message: 'token inválido' } });

    // ---------- lojas, eventos ----------
    if (c === '/merchant/v1.0/merchants') {
      const so = tokenLoja.get(String(headers.authorization || '').replace(/^Bearer /, ''));
      return responder(200, (so ? LOJAS.filter((l) => l.id === so) : LOJAS).map((l) => ({ id: l.id, name: l.name })));
    }
    // ---------- situacao da loja e interrupcoes ----------
    let mst = c.match(/^\/merchant\/v1\.0\/merchants\/([^/]+)\/(status|interruptions)(?:\/([^/]+))?$/);
    if (mst) {
      const [, mer, rec, intId] = mst;
      if (!LOJAS.some((l) => l.id === mer) && !leniente) return responder(404, { error: { message: 'merchant não encontrado' } });
      const lista = interrupcoesSim.get(mer) || [];
      const agora = Date.now();
      const valendo = lista.filter((x) => new Date(x.start).getTime() <= agora && new Date(x.end).getTime() > agora);
      if (rec === 'status' && metodo === 'GET') {
        const bloq = bloqueioSim.get(mer);
        const state = bloq ? 'ERROR' : valendo.length ? 'CLOSED' : 'OK';
        const validations = [];
        if (valendo.length) validations.push({ id: 'unavailabilities', code: 'during.interruption', state: 'CLOSED', message: { title: 'Loja pausada', subtitle: valendo[0].description } });
        if (bloq) validations.push({ id: 'is-connected', code: 'bloqueio', state: 'ERROR', message: { title: bloq, subtitle: bloq } });
        return responder(200, [{ operation: 'DELIVERY', salesChannel: 'IFOOD', available: state === 'OK', state, message: { title: state === 'OK' ? 'Loja aberta' : validations[0].message.title, subtitle: state === 'OK' ? '' : validations[0].message.subtitle }, validations }]);
      }
      if (rec === 'interruptions' && !intId && metodo === 'GET') return responder(200, lista.filter((x) => new Date(x.end).getTime() > agora));
      if (rec === 'interruptions' && !intId && metodo === 'POST') {
        if (!b.start || !b.end || !(new Date(b.end) > new Date(b.start))) return responder(400, { error: { message: 'start e end são obrigatórios (end depois de start)' } });
        const novo = { id: id(), description: String(b.description || ''), start: b.start, end: b.end };
        interrupcoesSim.set(mer, [...lista, novo]);
        acoes.push({ acao: 'interrupcao_criar', merchantId: mer, ...novo });
        return responder(201, novo);
      }
      if (rec === 'interruptions' && intId && metodo === 'DELETE') {
        if (!lista.some((x) => x.id === intId)) return responder(404, { error: { message: 'interrupção não encontrada' } });
        interrupcoesSim.set(mer, lista.filter((x) => x.id !== intId));
        acoes.push({ acao: 'interrupcao_remover', merchantId: mer, id: intId });
        return responder(204);
      }
      return responder(405, { error: { message: 'método não suportado' } });
    }
    if (c === '/events/v1.0/events:polling') {
      const lojas = String(headers['x-polling-merchants'] || '').split(',').filter(Boolean);
      const lista = eventos.filter((e) => lojas.length === 0 || lojas.includes(e.merchantId));
      return lista.length ? responder(200, lista) : responder(204);
    }
    if (c === '/events/v1.0/events/acknowledgment' && metodo === 'POST') {
      const ids = new Set((Array.isArray(b) ? b : []).map((x) => x.id));
      eventos = eventos.filter((e) => !ids.has(e.id));
      return responder(202);
    }

    // ---------- shipping (Sob Demanda) ----------
    let ms = c.match(/^\/shipping\/v1\.0\/merchants\/([^/]+)\/deliveryAvailabilities$/);
    if (ms && metodo === 'GET') {
      const lat = Number(url.searchParams.get('latitude')); const lng = Number(url.searchParams.get('longitude'));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return erroShip('BadRequest');
      const km = distanciaKm(pontoDa(ms[1]), { lat, lng });
      if (km > 10) return erroShip('DeliveryDistanceTooHigh');
      const valor = Math.round((5 + 1.5 * km) * 100) / 100;
      const qid = crypto.randomUUID();
      cotacoesSim.set(qid, { merchantId: ms[1], lat, lng, valor });
      return responder(200, {
        id: qid, expirationAt: new Date(Date.now() + 86400e3).toISOString(), createdAt: new Date().toISOString(), distance: Math.round(km * 1000), preparationTime: 600,
        quote: { grossValue: valor, discount: 0, raise: 0, netValue: valor }, deliveryTime: { min: 1200, max: 1800 }, hasPaymentMethods: true,
        paymentMethods: [{ id: id(), brand: 'Visa', liability: 'IFOOD', paymentType: 'OFFLINE', method: 'CREDIT' }, { id: id(), brand: 'Mastercard', liability: 'IFOOD', paymentType: 'OFFLINE', method: 'DEBIT' }, { id: id(), liability: 'IFOOD', paymentType: 'OFFLINE', method: 'CASH' }],
      });
    }
    ms = c.match(/^\/shipping\/v1\.0\/merchants\/([^/]+)\/orders$/);
    if (ms && metodo === 'POST') {
      if (shippingDesligado) return erroShip('MerchantEasyDeliveryDisabled');
      const cu = b.customer || {}; const d = b.delivery || {}; const a = d.deliveryAddress || {}; const co = a.coordinates || {};
      if (!cu.name || !cu.phone || !/^\d{2}$/.test(cu.phone.areaCode || '') || !/^\d{7,9}$/.test(cu.phone.number || '')) return erroShip('BadRequestCustomer');
      if (!/^\d{8}$/.test(a.postalCode || '') || !a.streetName || !a.streetNumber || !a.neighborhood || !a.city || !/^[A-Z]{2}$/.test(a.state || '') || a.country !== 'BR') return erroShip('BadRequest', 'endereço incompleto');
      if (!Number.isFinite(co.latitude) || !Number.isFinite(co.longitude)) return erroShip('BadRequest', 'sem coordenadas');
      if (typeof d.merchantFee !== 'number') return erroShip('BadRequest', 'merchantFee');
      if (!cotacoesSim.has(d.quoteId)) return erroShip('BadRequest', 'quoteId inválido');
      const its = Array.isArray(b.items) ? b.items : [];
      if (!its.length || its.some((i) => !i.id || !i.name || !(Number.isInteger(i.quantity) && i.quantity > 0) || Math.abs(i.price - i.quantity * i.unitPrice) > 0.05 || Math.abs(i.totalPrice - i.price - i.optionsPrice) > 0.001)) return erroShip('BadRequest', 'itens inválidos');
      const totalItens = its.reduce((s, i) => s + i.totalPrice, 0) + d.merchantFee;
      if (b.payments) {
        const ps = b.payments.methods || [];
        if (ps.some((p) => !['CREDIT', 'DEBIT', 'CASH'].includes(p.method) || p.type !== 'OFFLINE' || ((p.method === 'CREDIT' || p.method === 'DEBIT') && !(p.card && p.card.brand)) || (p.method === 'CASH' && !(p.cash && p.cash.changeFor >= p.value)))) return erroShip('PaymentMethodNotFound');
        if (Math.abs(ps.reduce((s, p) => s + p.value, 0) - totalItens) > 0.01) return erroShip('PaymentTotalInvalid');
      }
      const novo = crypto.randomUUID();
      entregasSim.set(novo, { merchantId: ms[1], corpo: b, status: 'solicitada', rastreio: null });
      eventoEntrega('REQUEST_DRIVER', novo, {});
      agendarEntrega(novo);
      acoes.push({ acao: 'entrega_criar', entrega: novo, corpo: b, em: new Date().toISOString() });
      return responder(202, { id: novo, trackingUrl: `https://meupedido.ifood.com.br/${novo}` });
    }
    ms = c.match(/^\/shipping\/v1\.0\/orders\/([^/]+)\/(tracking|cancellationReasons|cancel)$/);
    if (ms) {
      const e = entregasSim.get(ms[1]);
      if (!e) return responder(404, { error: { code: 'OrderNotFound' } });
      if (ms[2] === 'tracking') {
        if (!e.rastreio) return responder(404, { error: { code: 'NotFound' } });
        const pos = posicao(e);
        return responder(200, { latitude: Number(pos.lat.toFixed(6)), longitude: Number(pos.lng.toFixed(6)), expectedDelivery: new Date(Date.now() + 900e3).toISOString(), pickupEtaStart: 120, deliveryEtaEnd: 900, trackDate: new Date().toISOString() });
      }
      const podeCancelar = ['solicitada', 'alocado', 'indo_loja', 'na_loja'].includes(e.status);
      if (ms[2] === 'cancellationReasons') return podeCancelar ? responder(200, [{ cancelCodeId: '817', description: 'O cliente cancelou o pedido' }, { cancelCodeId: '818', description: 'Impossível preparar o pedido' }]) : responder(204);
      if (metodo !== 'POST' || !b.reason || !Number.isInteger(b.cancellationCode)) return erroShip('BadRequest');
      if (!podeCancelar) return erroShip('BadRequest', 'não pode mais cancelar');
      e.status = 'cancelada';
      acoes.push({ acao: 'entrega_cancelar', entrega: ms[1], corpo: b, em: new Date().toISOString() });
      eventoEntrega('CANCELLATION_REQUESTED', ms[1], {});
      eventoEntrega('CANCELLED', ms[1], {});
      return responder(202);
    }

    // ---------- pedido ----------
    m = c.match(/^\/order\/v1\.0\/orders\/([^/]+)(?:\/([A-Za-z]+))?$/);
    if (m) {
      const p = pedidos.get(m[1]);
      if (!p && leniente && m[2] && m[2] !== 'cancellationReasons') return responder(202, { status: 'ACCEPTED' });
      if (!p) return responder(404, { error: { message: 'pedido não encontrado' } });
      const a = m[2];
      if (!a && metodo === 'GET') {
        if (falharBuscas > 0) { falharBuscas -= 1; return responder(500, { error: { message: 'erro temporário (simulado)' } }); }
        return responder(200, p);
      }
      if (a === 'cancellationReasons') return responder(200, [{ cancelCodeId: '501', description: 'Problemas de sistema' }, { cancelCodeId: '503', description: 'Item indisponível' }, { cancelCodeId: '506', description: 'Loja fechada' }]);
      acoes.push({ acao: a, pedido: p.id, displayId: p.displayId, corpo: b, em: new Date().toISOString() });
      if (a === 'confirm') evento('CFM', p);
      else if (a === 'readyToPickup') evento('RTP', p);
      else if (a === 'dispatch') evento('DSP', p);
      else if (a === 'requestCancellation') { if (!b.cancellationCode) return responder(400, { error: { message: 'cancellationCode obrigatório' } }); evento('CAN', p, { reason: b.reason }); }
      else if (a !== 'startPreparation') return responder(404, {});
      return responder(202, { status: 'ACCEPTED' });
    }
    m = c.match(/^\/order\/v1\.0\/disputes\/([^/]+)\/(accept|reject)$/);
    if (m && metodo === 'POST') {
      const p = pedidos.get(disputas.get(m[1]));
      if (!p) return responder(404, { error: { message: 'disputa não encontrada' } });
      disputas.delete(m[1]);
      acoes.push({ acao: `disputa_${m[2]}`, disputa: m[1], corpo: b, em: new Date().toISOString() });
      evento('HSS', p);
      if (m[2] === 'accept') evento('CAN', p, { reason: 'Cancelamento aceito pela loja' });
      return responder(202, { status: 'ACCEPTED' });
    }
    // ---------- cardapio: catalogos, categorias, itens e precos (Catalog API v2) ----------
    m = c.match(/^\/catalog\/v2\.0\/merchants\/([^/]+)\/(catalogs|categories|items|products\/price)$/);
    if (m) {
      garantirLoja(m[1]);
      if (!LOJAS.some((l) => l.id === m[1])) return responder(403, { error: { message: 'loja não autorizada' } });
      const mer = m[1];
      if (!categoriasSim.has(mer)) categoriasSim.set(mer, []);
      if (!itensSim.has(mer)) itensSim.set(mer, new Map());
      if (m[2] === 'catalogs' && metodo === 'GET') return responder(200, [{ catalogId: `cat-${mer}`, context: ['DEFAULT'], status: 'AVAILABLE' }]);
      if (m[2] === 'categories' && metodo === 'GET') {
        const comItens = url.searchParams.get('include_items') === 'true';
        return responder(200, categoriasSim.get(mer).map((cat) => (comItens ? { ...cat, items: [...itensSim.get(mer)].filter(([, i]) => i.categoryId === cat.id).map(([codigo, i]) => ({
          id: i.itemId, externalCode: codigo.startsWith('__id:') ? undefined : codigo, productId: i.productId, status: i.status, price: { value: i.preco },
          name: i.nome, description: i.descricao || '', imagePath: i.imagePath || undefined,
        })) } : cat)));
      }
      if (m[2] === 'categories' && metodo === 'POST') {
        if (!b.name || b.template !== 'DEFAULT') return responder(400, { error: { message: 'name e template obrigatórios' } });
        const cat = { id: id(), name: b.name, status: b.status || 'AVAILABLE', template: b.template };
        categoriasSim.get(mer).push(cat);
        return responder(201, cat);
      }
      if (m[2] === 'items' && metodo === 'PUT') {
        const it = b.item || {};
        const prod = (b.products || [])[0] || {};
        if (!UUID4.test(it.id || '') || !UUID4.test(prod.id || '')) return responder(404, { error: { message: 'id inválido (precisa ser UUID v4)' } });
        if (!Array.isArray(b.optionGroups) || !Array.isArray(b.options)) return responder(400, { error: { message: 'optionGroups e options obrigatórios' } });
        if (it.type !== 'DEFAULT' || !['AVAILABLE', 'UNAVAILABLE'].includes(it.status) || !(Number(it.price && it.price.value) > 0) || !it.externalCode || !prod.name) {
          return responder(400, { error: { message: 'item incompleto' } });
        }
        if (!categoriasSim.get(mer).some((x) => x.id === it.categoryId)) return responder(400, { error: { message: 'categoria inexistente' } });
        const dono = itensSim.get(mer).get(it.externalCode);
        if (dono && dono.itemId !== it.id) return responder(409, { error: { message: 'externalCode já usado por outro item' } });
        // mesmo item com outro codigo (ou sem codigo, montado no portal): sai da chave antiga
        let antes = null;
        for (const [k, x] of itensSim.get(mer)) if (x.itemId === it.id && k !== it.externalCode) { antes = x; itensSim.get(mer).delete(k); }
        antes = antes || dono || {};
        itensSim.get(mer).set(it.externalCode, {
          itemId: it.id, productId: prod.id, nome: prod.name, descricao: prod.description || '', preco: Number(it.price.value), status: it.status, categoryId: it.categoryId,
          imagem: !!prod.image || !!antes.imagem, imagePath: antes.imagePath, optionGroups: b.optionGroups, options: b.options,
          limites: prod.optionGroups || null, produtosOpcoes: (b.products || []).slice(1),
        });
        acoes.push({ acao: 'cardapio_item', codigo: it.externalCode, em: new Date().toISOString() });
        return responder(200, { ok: true });
      }
      if (m[2] === 'products/price' && metodo === 'PATCH') {
        if (!Array.isArray(b) || b.some((x) => !x.externalCode || !(Number(x.price && x.price.value) > 0))) return responder(400, { error: { message: 'corpo inválido' } });
        for (const x of b) { const i = itensSim.get(mer).get(x.externalCode); if (i) i.preco = Number(x.price.value); }
        acoes.push({ acao: 'precos', corpo: b, em: new Date().toISOString() });
        return responder(202, { batchId: id() });
      }
    }
    m = c.match(/^\/catalog\/v2\.0\/merchants\/([^/]+)\/items\/([^/]+)\/flat$/);
    if (m && metodo === 'GET') {
      const mapa = itensSim.get(m[1]) || new Map();
      const achado = [...mapa].find(([, x]) => x.itemId === m[2]);
      if (!achado) return responder(404, { error: { message: 'item não encontrado' } });
      const [codigo, x] = achado;
      const ext = codigo.startsWith('__id:') ? undefined : codigo;
      return responder(200, {
        item: { id: x.itemId, type: 'DEFAULT', categoryId: x.categoryId, status: x.status, price: { value: x.preco }, externalCode: ext, productId: x.productId },
        products: [{ id: x.productId, name: x.nome, description: x.descricao || '', externalCode: ext, imagePath: x.imagePath, ...(x.limites ? { optionGroups: x.limites } : {}) }, ...(x.produtosOpcoes || [])],
        optionGroups: x.optionGroups || [], options: x.options || [],
      });
    }
    // ---------- cardapio: status por codigo PDV ----------
    m = c.match(/^\/catalog\/v2\.0\/merchants\/([^/]+)\/products\/status$/);
    if (m && metodo === 'PATCH') {
      garantirLoja(m[1]);
      if (!LOJAS.some((l) => l.id === m[1])) return responder(403, { error: { message: 'loja não autorizada' } });
      if (!Array.isArray(b) || b.some((x) => !x.externalCode || !['AVAILABLE', 'UNAVAILABLE'].includes(x.status))) return responder(400, { error: { message: 'corpo inválido' } });
      if (!catalogo.has(m[1])) catalogo.set(m[1], new Map());
      for (const x of b) catalogo.get(m[1]).set(x.externalCode, { status: x.status, em: new Date().toISOString() });
      acoes.push({ acao: 'disponibilidade', corpo: b, em: new Date().toISOString() });
      return responder(202, { batchId: id() });
    }
    return responder(404, { error: { message: `rota não simulada: ${metodo} ${c}` } });
  } catch (err) {
    return responder(500, { error: { message: err.message } });
  }

}

return {
  atender, LOJAS, pedidos, entregasSim, itensSim, categoriasSim, acoes,
  get eventos() { return eventos; },
  novoPedido, eventoEntrega, distanciaKm, avancarEntrega, garantirLoja, tokenLoja,
};
}

module.exports = { criarSimulador };
