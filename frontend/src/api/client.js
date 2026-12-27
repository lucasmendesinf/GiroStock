const BASE_URL = '/api';

function getToken() {
  return localStorage.getItem('girostock_token');
}

// Acoes sensiveis do Master: quando o servidor pede o codigo do 2FA (403 precisa_codigo), a janela ConfirmarCodigo
// (registrada aqui) pede o codigo; confirmado, a mesma requisicao e repetida. Cancelado, o erro segue normalmente.
let pedidoDeCodigo = null;
export function definirPedidoDeCodigo(fn) { pedidoDeCodigo = fn; }
export async function confirmarCodigoSePreciso(dados) {
  if (!(dados && dados.precisa_codigo && pedidoDeCodigo)) return false;
  return pedidoDeCodigo();
}

// opcoes.token: token explicito (o token_mfa do 2FA, que nunca vai para o localStorage); nesse caso erros 401 nao derrubam a sessao.
async function request(path, opcoes = {}) {
  const { method = 'GET', body, token: tokenExplicito, semPedirCodigo } = opcoes;
  const headers = { 'Content-Type': 'application/json' };
  const token = tokenExplicito || getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // Sem conexao com o servidor (internet caiu): erro SEM status (o PDV usa isso para trabalhar sem internet).
    const erro = new Error('Sem conexão com o servidor: verifique a internet.');
    erro.semConexao = true;
    throw erro;
  }

  if (res.status === 204) return null;

  const data = await res.json().catch(() => null);
  if (res.status === 403 && !semPedirCodigo && (await confirmarCodigoSePreciso(data))) {
    return request(path, { ...opcoes, semPedirCodigo: true });
  }
  if (!res.ok) {
    // Sessao expirada/usuario desativado: volta para o login.
    // Sessao de suporte vencida/encerrada: volta ao painel Master com o token guardado (em vez de cair no login).
    if (res.status === 401 && token && !tokenExplicito && data && data.suporteTesteEncerrado && localStorage.getItem('girostock_suporte_token')) {
      // "Testar sem gravar" acabou (encerrado, 2 h parado ou suporte encerrado): volta ao token de suporte guardado.
      // Se o suporte tambem acabou, a proxima chamada cai no fluxo de suporte encerrado abaixo.
      localStorage.setItem('girostock_token', localStorage.getItem('girostock_suporte_token'));
      localStorage.setItem('girostock_user', localStorage.getItem('girostock_suporte_user') || '');
      localStorage.removeItem('girostock_suporte_token');
      localStorage.removeItem('girostock_suporte_user');
      try { sessionStorage.setItem('girostock_aviso_teste', data.erro || 'O teste foi encerrado.'); } catch { /* sem armazenamento */ }
      window.location.assign('/');
    } else if (res.status === 401 && token && !tokenExplicito && data && data.suporteEncerrado && voltarAoAdmin('A sessão de suporte foi encerrada.')) {
      // Sessao de suporte aberta pelo admin da Calutec: volta para o admin.
    } else if (res.status === 401 && token && !tokenExplicito && data && data.suporteEncerrado && localStorage.getItem('girostock_master_token')) {
      localStorage.setItem('girostock_token', localStorage.getItem('girostock_master_token'));
      localStorage.setItem('girostock_user', localStorage.getItem('girostock_master_user') || '');
      localStorage.removeItem('girostock_master_token');
      localStorage.removeItem('girostock_master_user');
      try { sessionStorage.setItem('girostock_aviso', 'A sessão de suporte foi encerrada.'); } catch { /* sem armazenamento */ }
      window.location.assign('/master/empresas');
    } else if (res.status === 401 && token && !tokenExplicito && !path.startsWith('/auth/login')) {
      clearSession();
      window.location.assign('/login');
    }
    // Permissao do modo teste retirada (ou modo teste indisponivel): o token de teste nao serve mais; volta ao login (producao).
    // Empresa suspensa pelo Master: a sessao cai na hora; o login mostra o aviso.
    if (data && data.empresaSuspensa && token) {
      try { sessionStorage.setItem('girostock_aviso', data.motivo ? `Empresa suspensa: ${data.motivo}` : 'Empresa suspensa. Fale com o suporte.'); } catch { /* sem armazenamento */ }
      clearSession();
      window.location.assign('/login');
    }
    // Modo manutencao: o servidor responde 503 com a mensagem; a tela de manutencao assume (o Master nunca recebe isso).
    if (res.status === 503 && data && data.manutencao && token && !path.startsWith('/auth/')) {
      try { sessionStorage.setItem('girostock_manutencao', data.erro || ''); } catch { /* sem armazenamento */ }
      window.location.assign('/manutencao');
    }
    if (data && data.modoTesteRevogado && token) {
      clearSession();
      window.location.assign('/login');
    }
    const erro = new Error((data && data.erro) || `Erro ${res.status}`);
    erro.status = res.status;
    erro.dados = data;
    throw erro;
  }
  return data;
}

export const api = {
  get: (path) => request(path),
  post: (path, body, opcoes) => request(path, { method: 'POST', body, ...opcoes }),
  put: (path, body) => request(path, { method: 'PUT', body }),
  patch: (path, body) => request(path, { method: 'PATCH', body }),
  del: (path) => request(path, { method: 'DELETE' }),
};

// Sessao (suporte ou modo teste do Master) aberta pelo admin da Calutec: encerra aqui e volta para o admin.
// Devolve false quando a sessao nao veio do admin (o fluxo antigo, com o Master logado no proprio GiroStock, segue igual).
export function voltarAoAdmin(aviso) {
  let url = null;
  try { url = localStorage.getItem('girostock_admin_url'); } catch { /* sem armazenamento */ }
  if (!url) return false;
  clearSession();
  localStorage.removeItem('girostock_admin_url');
  window.location.assign(aviso ? `${url}/?aviso=${encodeURIComponent(aviso)}` : url);
  return true;
}

// "Sair": encerra o token no servidor (melhor esforco: sem internet, a tela sai do mesmo jeito).
export function encerrarNoServidor(token) {
  if (!token) return;
  try {
    fetch(`${BASE_URL}/auth/sair`, { method: 'POST', keepalive: true, headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  } catch { /* sem conexao */ }
}

export function saveSession(token, usuario) {
  localStorage.setItem('girostock_token', token);
  localStorage.setItem('girostock_user', JSON.stringify(usuario));
}

export function updateStoredUser(usuario) {
  localStorage.setItem('girostock_user', JSON.stringify(usuario));
}

export function clearSession() {
  localStorage.removeItem('girostock_token');
  localStorage.removeItem('girostock_user');
  localStorage.removeItem('girostock_suporte_token');
  localStorage.removeItem('girostock_suporte_user');
}

export function getCurrentUser() {
  try {
    const raw = localStorage.getItem('girostock_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
