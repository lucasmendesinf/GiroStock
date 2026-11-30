// cPanel da conta onde o GiroStock roda: o Master gerencia os dominios das lojas sem entrar no cPanel.
// Acesso: endereco do cPanel (ex.: https://servidor.hostmidia.com.br:2083), usuario da conta e um token de API
// (cPanel > Seguranca > Gerenciar tokens de API). O token fica cifrado em config_global (chave 'cpanel').
// Chamadas:
//  - UAPI  DomainInfo/domains_data        lista os dominios da conta e a pasta (raiz) de cada um
//  - API2  AddonDomain/addaddondomain     cria o dominio adicional apontando para a pasta do GiroStock
//  - API2  AddonDomain/deladdondomain     remove o dominio adicional
//  - UAPI  SSL/start_autossl_check        pede o certificado (cadeado) para os dominios novos
const pool = require('../db/pool');
const totp = require('../services/totp');
const { HttpError } = require('../utils/http');

const CHAVE = 'cpanel';
const TEMPO_MS = 30000;

const semBarra = (s) => String(s || '').replace(/\/+$/, '');
// Pasta relativa a home da conta (o cPanel cria o dominio com o caminho relativo).
function pastaRelativa(pasta, usuario) {
  let p = String(pasta || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const home = `/home/${usuario}/`;
  if (p.startsWith(home)) p = p.slice(home.length);
  return p.replace(/^\/+/, '');
}

async function configuracao() {
  const { rows } = await pool.producao.query('SELECT valor FROM config_global WHERE chave = $1', [CHAVE]);
  const v = (rows[0] && rows[0].valor) || null;
  if (!v) return null;
  let token = '';
  if (v.token_cript) { try { token = totp.decifrar(v.token_cript); } catch (err) { /* chave TOTP_ENC_KEY trocada */ } }
  return { url: v.url, usuario: v.usuario, pasta: v.pasta, token, tokenSalvo: !!v.token_cript, conectado_em: v.conectado_em || null, dominio_principal: v.dominio_principal || null };
}

function validarUrl(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch (err) { throw new HttpError(400, 'endereço do cPanel inválido (ex.: https://servidor.suahospedagem.com.br:2083)'); }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new HttpError(400, 'use o endereço do cPanel com https (porta 2083)');
  return `${u.protocol}//${u.host}`;
}

async function chamar(cfg, caminho, params = {}) {
  const url = new URL(`${semBarra(cfg.url)}${caminho}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TEMPO_MS);
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: `cpanel ${cfg.usuario}:${cfg.token}` }, signal: ctl.signal });
  } catch (err) {
    throw new HttpError(502, `não foi possível falar com o cPanel (${err.name === 'AbortError' ? 'tempo esgotado' : err.cause ? err.cause.code || err.message : err.message})`);
  } finally { clearTimeout(t); }
  const texto = await res.text();
  if (res.status === 401 || res.status === 403) throw new HttpError(422, 'o cPanel recusou o acesso: confira o usuário e o token de API');
  let j;
  try { j = JSON.parse(texto); } catch (err) { throw new HttpError(502, `resposta inesperada do cPanel (HTTP ${res.status})`); }
  return j;
}

// UAPI: { status: 1, data, errors }
async function uapi(cfg, modulo, funcao, params) {
  const j = await chamar(cfg, `/execute/${modulo}/${funcao}`, params);
  if (!j || j.status !== 1) throw new HttpError(422, `cPanel: ${((j && j.errors) || []).join('; ') || 'falha na operação'}`);
  return j.data;
}
// API2: { cpanelresult: { data: [{ result, reason }], error } }
async function api2(cfg, modulo, funcao, params) {
  const j = await chamar(cfg, '/json-api/cpanel', { cpanel_jsonapi_user: cfg.usuario, cpanel_jsonapi_apiversion: 2, cpanel_jsonapi_module: modulo, cpanel_jsonapi_func: funcao, ...params });
  const r = j && j.cpanelresult;
  const d = r && Array.isArray(r.data) ? r.data[0] : null;
  if (!r || r.error || !d || Number(d.result) !== 1) {
    const motivo = String((d && d.reason) || (r && r.error) || 'falha na operação').replace(/^\(XID [^)]*\)\s*/, '');
    throw new HttpError(422, `cPanel: ${motivo}`);
  }
  return d;
}

// Dominios da conta: { principal, adicionais: [{ dominio, pasta }], subdominios, estacionados }
async function dominios(cfg) {
  const d = await uapi(cfg, 'DomainInfo', 'domains_data', { format: 'hash' });
  const rel = (x) => pastaRelativa(x.documentroot, cfg.usuario);
  return {
    principal: d.main_domain ? d.main_domain.domain : null,
    adicionais: (d.addon_domains || []).map((x) => ({ dominio: String(x.domain).toLowerCase(), pasta: rel(x) })),
    subdominios: (d.sub_domains || []).map((x) => ({ dominio: String(x.domain).toLowerCase(), pasta: rel(x) })),
    estacionados: (d.parked_domains || []).map((x) => String(x.domain || x).toLowerCase()),
  };
}

// Nome interno que o cPanel exige para o dominio adicional (vira <nome>.<dominio principal>).
const nomeInterno = (dominio) => dominio.replace(/[^a-z0-9]/g, '').slice(0, 50) || 'loja';

async function adicionar(cfg, dominio) {
  return api2(cfg, 'AddonDomain', 'addaddondomain', { newdomain: dominio, dir: pastaRelativa(cfg.pasta, cfg.usuario), subdomain: nomeInterno(dominio) });
}
async function remover(cfg, dominio, principal) {
  return api2(cfg, 'AddonDomain', 'deladdondomain', { domain: dominio, subdomain: `${nomeInterno(dominio)}_${principal}` });
}
async function pedirCadeado(cfg) {
  try { await uapi(cfg, 'SSL', 'start_autossl_check'); return true; } catch (err) { return false; }
}

module.exports = { CHAVE, configuracao, validarUrl, pastaRelativa, dominios, adicionar, remover, pedirCadeado, nomeInterno };
