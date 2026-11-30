// Simulador local do cPanel (so desenvolvimento/testes): o necessario para Master > Dominios.
//
// Uso:
//   npm run cpanel:simulador        # porta 4995 (SIM_PORT muda)
//   No Master > Dominios > Acesso ao cPanel: endereco http://localhost:4995, usuario "calutecc",
//   token com 20+ caracteres ("invalido" no texto = acesso recusado), pasta "girostock/public".
//
// Conta simulada: dominio principal calutec.com.br; girostock.calutec.com.br (subdominio) na pasta girostock/public;
// blog.com.br (adicional) em outra pasta. Dominio com "outra-conta" no nome = ja existe em outra conta da revenda;
// mais de 20 dominios adicionais = limite do plano.
//
// Endpoints: GET /execute/DomainInfo/domains_data, GET /execute/SSL/start_autossl_check,
//            GET /json-api/cpanel (API2 AddonDomain addaddondomain | deladdondomain)
// Controle:  GET /_sim/estado (dominios e quantas vezes o AutoSSL foi pedido), POST /_sim/reset
import http from 'node:http';

const PORTA = Number(process.env.SIM_PORT || 4995);
const USUARIO = 'calutecc';
const PRINCIPAL = 'calutec.com.br';
let estado;
function reset() {
  estado = {
    adicionais: [{ domain: 'blog.com.br', documentroot: `/home/${USUARIO}/public_html/blog`, subdomain: 'blogcombr' }],
    subdominios: [{ domain: 'girostock.calutec.com.br', documentroot: `/home/${USUARIO}/girostock/public` }],
    autossl: 0,
  };
}
reset();

function responder(res, status, corpo) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(corpo));
}
const autorizado = (req) => {
  const m = /^cpanel ([^:]+):(.+)$/.exec(req.headers.authorization || '');
  return !!m && m[1] === USUARIO && m[2].length >= 20 && !m[2].includes('invalido');
};
const api2 = (res, ok, reason, extra = {}) => responder(res, 200, { cpanelresult: { apiversion: 2, data: [{ result: ok ? 1 : 0, reason, ...extra }], event: { result: 1 } } });

http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORTA}`);
  const p = url.pathname;
  const q = Object.fromEntries(url.searchParams);
  if (p === '/_sim/estado') return responder(res, 200, estado);
  if (p === '/_sim/reset' && req.method === 'POST') { reset(); return responder(res, 200, { ok: true }); }
  if (!autorizado(req)) { res.writeHead(401, { 'content-type': 'text/plain' }); return res.end('Access denied'); }

  if (p === '/execute/DomainInfo/domains_data') {
    return responder(res, 200, { status: 1, errors: null, messages: null, data: {
      main_domain: { domain: PRINCIPAL, documentroot: `/home/${USUARIO}/public_html` },
      addon_domains: estado.adicionais.map((a) => ({ domain: a.domain, documentroot: a.documentroot, servername: a.domain, serveralias: `www.${a.domain}` })),
      sub_domains: estado.subdominios,
      parked_domains: [],
    } });
  }
  if (p === '/execute/SSL/start_autossl_check') { estado.autossl += 1; return responder(res, 200, { status: 1, errors: null, data: null }); }
  if (p === '/json-api/cpanel' && q.cpanel_jsonapi_module === 'AddonDomain') {
    if (q.cpanel_jsonapi_func === 'addaddondomain') {
      const d = String(q.newdomain || '').toLowerCase();
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return api2(res, false, `(XID sim01) “${d}” is not a valid domain.`);
      if (d.includes('outra-conta')) return api2(res, false, `(XID sim02) The domain “${d}” already exists in the userdata for the user “clienteoutro”.`);
      if (estado.adicionais.some((a) => a.domain === d)) return api2(res, false, `(XID sim03) The domain “${d}” already exists.`);
      if (estado.adicionais.length >= 20) return api2(res, false, '(XID sim04) Your account has reached the maximum number of addon domains.');
      if (!q.dir || !q.subdomain) return api2(res, false, 'dir e subdomain são obrigatórios');
      estado.adicionais.push({ domain: d, documentroot: `/home/${USUARIO}/${q.dir}`, subdomain: q.subdomain });
      return api2(res, true, `${d} was successfully parked on top of ${q.subdomain}.${PRINCIPAL}`);
    }
    if (q.cpanel_jsonapi_func === 'deladdondomain') {
      const d = String(q.domain || '').toLowerCase();
      const a = estado.adicionais.find((x) => x.domain === d);
      if (!a) return api2(res, false, `(XID sim05) The domain “${d}” does not exist.`);
      if (q.subdomain !== `${a.subdomain}_${PRINCIPAL}`) return api2(res, false, `(XID sim06) The subdomain “${q.subdomain}” does not match.`);
      estado.adicionais = estado.adicionais.filter((x) => x.domain !== d);
      return api2(res, true, `The addon domain “${d}” was successfully removed.`);
    }
  }
  responder(res, 404, { status: 0, errors: ['função desconhecida no simulador'] });
}).listen(PORTA, () => console.log(`Simulador do cPanel em http://localhost:${PORTA}`));
