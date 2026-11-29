// Conferencia dos dominios proprios das lojas (Master > empresa > Loja virtual > Verificar dominio). Para cada dominio:
//  1. DNS: aponta para este servidor?
//     - LOJA_DNS_ALVO: nome para o CNAME (ex.: lojas.calutec.com.br) — o cliente cria "www CNAME lojas.calutec.com.br".
//     - LOJA_DNS_IP:   IP do servidor (para o dominio sem www, que usa registro A).
//     - Sem os dois: o proprio endereco do sistema (URL_PUBLICA / LOJA_DOMINIO_BASE) e o alvo.
//  2. Loja: o endereco chega no GiroStock e abre a loja CERTA (pergunta a loja pelo dominio e compara o id)?
//  3. Cadeado: o certificado (HTTPS) e valido para o dominio? Ate quando?
const dns = require('dns').promises;
const https = require('https');
const http = require('http');
const tls = require('tls');

function hostDe(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch (err) { return null; }
}
const alvo = () => {
  const cname = String(process.env.LOJA_DNS_ALVO || '').trim().toLowerCase() || null;
  const ip = String(process.env.LOJA_DNS_IP || '').trim() || null;
  // sem configuracao: o endereco do proprio sistema (ex.: girostock.calutec.com.br) serve de alvo
  const sistema = !cname && !ip ? (hostDe(process.env.URL_PUBLICA) || String(process.env.LOJA_DOMINIO_BASE || '').trim().toLowerCase() || null) : null;
  return { cname: cname || sistema, ip };
};

function comTempo(promessa, ms = 4000) {
  return Promise.race([promessa, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('tempo esgotado'), { code: 'ETIMEOUT' })), ms))]);
}
const tentar = async (fn) => { try { return await comTempo(fn()); } catch (err) { return err.code === 'ENODATA' || err.code === 'ENOTFOUND' ? [] : null; } };

// { dominio, situacao: 'ok' | 'aponta_outro' | 'sem_registro' | 'nao_configurado' | 'erro', cname: [], ips: [], mensagem }
async function conferir(dominio) {
  const a = alvo();
  if (!a.cname && !a.ip) return { dominio, situacao: 'nao_configurado', cname: [], ips: [], mensagem: 'servidor sem LOJA_DNS_ALVO/LOJA_DNS_IP: não dá para conferir' };
  const cname = await tentar(() => dns.resolveCname(dominio));
  const ips = await tentar(() => dns.resolve4(dominio));
  if (cname === null && ips === null) return { dominio, situacao: 'erro', cname: [], ips: [], mensagem: 'não foi possível consultar o DNS agora' };
  const nomes = (cname || []).map((c) => c.toLowerCase().replace(/\.$/, ''));
  if (a.cname && nomes.includes(a.cname)) return { dominio, situacao: 'ok', cname: nomes, ips: ips || [], mensagem: 'apontando corretamente' };
  let ipsAlvo = a.ip ? [a.ip] : [];
  if (!ipsAlvo.length && a.cname) ipsAlvo = (await tentar(() => dns.resolve4(a.cname))) || [];
  if ((ips || []).some((ip) => ipsAlvo.includes(ip))) return { dominio, situacao: 'ok', cname: nomes, ips, mensagem: 'apontando corretamente' };
  if (!nomes.length && !(ips || []).length) return { dominio, situacao: 'sem_registro', cname: [], ips: [], mensagem: 'domínio ainda sem registro no DNS' };
  return { dominio, situacao: 'aponta_outro', cname: nomes, ips: ips || [], mensagem: `aponta para ${nomes[0] || (ips || []).join(', ')}${ipsAlvo.length ? ` (o servidor é ${ipsAlvo.join(', ')})` : ''}` };
}

// GET /api/loja/v1/loja no dominio. conexao (testes): { protocolo: 'http', host: '127.0.0.1', porta: 3000 } — o Host continua
// sendo o dominio, como chega de verdade. Devolve { status, json } ou lanca o erro de rede/TLS.
function pedirLoja(dominio, conexao = {}) {
  const protocolo = conexao.protocolo || 'https';
  const mod = protocolo === 'http' ? http : https;
  return new Promise((ok, falha) => {
    const req = mod.request({
      host: conexao.host || dominio, port: conexao.porta || (protocolo === 'http' ? 80 : 443), path: '/api/loja/v1/loja', method: 'GET',
      servername: dominio, headers: { host: dominio, 'user-agent': 'GiroStock-verificacao' }, timeout: 8000,
    }, (res) => {
      let corpo = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (corpo.length < 200000) corpo += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(corpo); } catch (err) { /* pagina que nao e a do GiroStock */ } ok({ status: res.statusCode, json }); });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('tempo esgotado'), { code: 'ETIMEOUT' })));
    req.on('error', falha);
    req.end();
  });
}

// Certificado do dominio: { ok, validade, emissor, mensagem }.
function certificado(dominio, conexao = {}) {
  return new Promise((ok) => {
    const s = tls.connect({ host: conexao.host || dominio, port: conexao.porta || 443, servername: dominio, rejectUnauthorized: false, timeout: 8000 }, () => {
      const c = s.getPeerCertificate() || {};
      const validade = c.valid_to ? new Date(c.valid_to).toISOString().slice(0, 10) : null;
      const emissor = c.issuer ? (c.issuer.O || c.issuer.CN || null) : null;
      const r = s.authorized
        ? { ok: true, validade, emissor, mensagem: `cadeado ativo${validade ? ` até ${validade.split('-').reverse().join('/')}` : ''}` }
        : { ok: false, validade, emissor, mensagem: `certificado inválido para o domínio (${s.authorizationError || 'não reconhecido'}): rode o AutoSSL no cPanel` };
      s.end();
      ok(r);
    });
    s.on('timeout', () => { s.destroy(); ok({ ok: false, mensagem: 'o servidor não respondeu na porta 443 (HTTPS)' }); });
    s.on('error', (err) => ok({ ok: false, mensagem: err.code === 'ENOTFOUND' ? 'o domínio ainda não existe no DNS' : err.code === 'ECONNREFUSED' ? 'o servidor recusou HTTPS (porta 443)' : `sem HTTPS (${err.code || err.message})` }));
  });
}

const TLS_ERRO = /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO|ERR_TLS|altnames|EPROTO/i;
// A loja abre neste dominio? { situacao: 'ok' | 'outra_loja' | 'nao_e_girostock' | 'loja_desconhecida' | 'nao_abre', https, mensagem }
async function conferirSite(dominio, lojaId, conexao) {
  const interpretar = (r, viaHttps) => {
    if (r.json && r.json.id === lojaId) return { situacao: 'ok', https: viaHttps, mensagem: viaHttps ? 'a loja abre neste endereço' : 'a loja abre, mas só sem o cadeado (http)' };
    if (r.json && r.json.id) return { situacao: 'outra_loja', https: viaHttps, mensagem: 'este endereço abre a loja de OUTRA empresa' };
    if (r.json && r.json.erro) return { situacao: 'loja_desconhecida', https: viaHttps, mensagem: `chega no GiroStock, mas a loja não abre: ${r.json.erro}` };
    return { situacao: 'nao_e_girostock', https: viaHttps, mensagem: `o endereço abre outro site (HTTP ${r.status}): no cPanel, a raiz do documento do domínio precisa ser a pasta do GiroStock` };
  };
  try {
    return interpretar(await pedirLoja(dominio, conexao), (conexao && conexao.protocolo) !== 'http');
  } catch (err) {
    const tlsErro = TLS_ERRO.test(`${err.code || ''} ${err.message || ''}`);
    if (tlsErro && !conexao) {
      // sem cadeado valido: tenta sem HTTPS so para saber se a loja chega no GiroStock
      try { const r = interpretar(await pedirLoja(dominio, { protocolo: 'http' }), false); return { ...r, mensagem: r.situacao === 'ok' ? 'a loja abre, mas o cadeado (HTTPS) ainda não está ativo' : r.mensagem }; } catch (e) { /* cai abaixo */ }
    }
    const motivo = err.code === 'ENOTFOUND' ? 'o domínio não existe no DNS' : err.code === 'ETIMEOUT' ? 'o servidor não respondeu' : err.code === 'ECONNREFUSED' ? 'conexão recusada' : (err.code || err.message);
    return { situacao: 'nao_abre', https: false, mensagem: `não abriu: ${motivo}` };
  }
}

// Tudo de um dominio. conexao: so nos testes.
async function verificar(dominio, lojaId, conexao) {
  const [d, site, cert] = await Promise.all([
    conexao ? Promise.resolve({ dominio, situacao: 'ok', cname: [], ips: [], mensagem: 'teste' }) : conferir(dominio),
    conferirSite(dominio, lojaId, conexao),
    conexao && conexao.protocolo === 'http' ? Promise.resolve({ ok: false, mensagem: 'teste sem HTTPS' }) : certificado(dominio, conexao),
  ]);
  const pronto = d.situacao === 'ok' && site.situacao === 'ok' && cert.ok;
  return { ...d, dns: { situacao: d.situacao, mensagem: d.mensagem }, site, ssl: cert, pronto };
}

module.exports = { alvo, conferir, conferirSite, certificado, verificar };
