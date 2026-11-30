// e2e de Master > Dominios: acesso ao cPanel (token cifrado), adicionar dominio (cria no cPanel na pasta do GiroStock,
// pede o cadeado e liga a loja), trocar de loja, desligar, remover do servidor, erros do cPanel e permissoes.
// Precisa do simulador do cPanel (npm run cpanel:simulador, porta 4995). Uso: npm run test:e2e:master-dominios
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tokenDoMasterComDoisFatores } from './e2e-2fa-helper.mjs';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const SIM = process.env.CPANEL_SIM_URL || 'http://localhost:4995';
const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
const check = (n, c, i) => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FALHA ${n} -> ${String(JSON.stringify(i)).slice(0, 500)}`); } };
async function req(method, url, body, headers = {}) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined || body === null ? undefined : JSON.stringify(body) });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: res.status, j };
}
const api = (m, r, b, tok) => req(m, `${B}/api${r}`, b, tok ? { authorization: `Bearer ${tok}` } : {});
const sim = (m, r) => req(m, `${SIM}${r}`);
// a loja pelo dominio (como chega de um dominio proprio: Host trocado)
const lojaPorHost = (host) => new Promise((ok) => {
  const u = new URL(B);
  http.get({ hostname: u.hostname, port: u.port, path: '/api/loja/v1/loja', headers: { host } }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => { try { ok(JSON.parse(t)); } catch { ok(null); } }); }).on('error', () => ok(null));
});

const SENHA = crypto.randomBytes(9).toString('base64url');
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: 'e2e.dom.master@girostock.local', MASTER_PASSWORD: SENHA, MASTER_NOME: 'E2E Dom Master' } });
const MAS = await tokenDoMasterComDoisFatores(B, 'e2e.dom.master@girostock.local', SENHA);
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
const E1 = (await prod.query(`SELECT tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].tenant_id;
const suf = Date.now().toString(36);
const nova = await api('POST', '/master/empresas', { nome: `E2E DOM ${suf}`, plano: 'completo', loja_nome: 'Loja', admin: { nome: 'Admin Dom', email: `e2e.dom.${suf}@girostock.local` } }, MAS);
const E2 = nova.j.empresa && nova.j.empresa.id;
await sim('POST', '/_sim/reset');
await prod.query(`DELETE FROM config_global WHERE chave = 'cpanel'`);
const TOKEN = `TOKENCPANELSIMULADO${crypto.randomBytes(8).toString('hex').toUpperCase()}`;

console.log('\n# 1. Acesso ao cPanel');
let l = await api('GET', '/master/dominios', null, MAS);
check('sem acesso cadastrado: lista vazia e avisa', l.s === 200 && l.j.acesso.configurado === false && Array.isArray(l.j.empresas) && l.j.empresas.some((e) => e.id === E1), l.j);
check('adicionar sem acesso -> 409', (await api('POST', '/master/dominios', { dominio: 'x.com.br' }, MAS)).s === 409);
check('cliente (Administrador) não acessa -> 403', (await api('GET', '/master/dominios', null, A)).s === 403);
const base = { url: SIM, usuario: 'calutecc', pasta: '/home/calutecc/girostock/public' };
check('endereço sem https (fora do localhost) -> 400', (await api('PUT', '/master/dominios/acesso', { ...base, url: 'http://servidor.exemplo.com.br:2083', token: TOKEN }, MAS)).s === 400);
check('token recusado pelo cPanel -> 422', (await api('PUT', '/master/dominios/acesso', { ...base, token: 'TOKENinvalidoCPANEL000000' }, MAS)).s === 422);
const pe = await api('PUT', '/master/dominios/acesso', { ...base, pasta: 'pasta/errada', token: TOKEN }, MAS);
check('pasta que nenhum domínio usa -> 422 explicando', pe.s === 422 && /pasta/.test(pe.j.erro), pe.j);
const ok = await api('PUT', '/master/dominios/acesso', { ...base, token: TOKEN }, MAS);
check('acesso salvo e conferido (pasta relativa, domínio principal)', ok.s === 200 && ok.j.configurado && ok.j.pasta === 'girostock/public' && ok.j.dominio_principal === 'calutec.com.br', ok.j);
check('o token nunca volta para a tela', !JSON.stringify(ok.j).includes(TOKEN) && !JSON.stringify((await api('GET', '/master/dominios', null, MAS)).j).includes(TOKEN));
const guardado = (await prod.query(`SELECT valor FROM config_global WHERE chave = 'cpanel'`)).rows[0].valor;
check('token guardado cifrado no banco', guardado.token_cript && !JSON.stringify(guardado).includes(TOKEN));
check('trocar só a pasta mantém o token salvo', (await api('PUT', '/master/dominios/acesso', { pasta: 'girostock/public' }, MAS)).s === 200);

console.log('\n# 2. Adicionar domínio e ligar à loja');
await api('PATCH', `/master/empresas/${E1}`, { recursos: { loja_virtual: true } }, MAS);
l = await api('GET', '/master/dominios', null, MAS);
check('domínio de outra pasta da conta (blog) não aparece', l.j.dominios.every((d) => d.dominio !== 'blog.com.br'), l.j.dominios);
const ad = await api('POST', '/master/dominios', { dominio: 'https://WWW.LojaTeste.com.br/', empresa_id: E1 }, MAS);
check('adiciona: cria no cPanel, pede o cadeado e liga à loja', ad.s === 201 && ad.j.dominio === 'lojateste.com.br' && ad.j.criado_no_servidor && ad.j.cadeado_pedido, ad.j);
const st = (await sim('GET', '/_sim/estado')).j;
check('no cPanel: domínio adicional na pasta do GiroStock e AutoSSL pedido', st.adicionais.some((a) => a.domain === 'lojateste.com.br' && a.documentroot === '/home/calutecc/girostock/public') && st.autossl === 1, st);
const lig = (await prod.query(`SELECT d.dominio, l.tenant_id FROM lv_dominios d JOIN lv_lojas l ON l.id = d.loja_id WHERE d.dominio LIKE '%lojateste.com.br' ORDER BY d.dominio`)).rows;
check('loja ligada com e sem www', lig.length === 2 && lig.every((x) => x.tenant_id === E1), lig);
const pub = await lojaPorHost('www.lojateste.com.br');
check('o endereço já abre a loja da empresa', pub && pub.id === (await prod.query(`SELECT id FROM lv_lojas WHERE tenant_id = $1`, [E1])).rows[0].id, pub);
l = await api('GET', '/master/dominios', null, MAS);
const item = l.j.dominios.find((d) => d.dominio === 'lojateste.com.br');
check('lista mostra no servidor e a loja/empresa', item && item.no_servidor && item.loja && item.loja.empresa_id === E1, item);
const de = await api('POST', '/master/dominios', { dominio: 'lojateste.com.br', empresa_id: E1 }, MAS);
check('adicionar de novo não cria outra vez no cPanel', de.s === 201 && de.j.criado_no_servidor === false && (await sim('GET', '/_sim/estado')).j.adicionais.filter((a) => a.domain === 'lojateste.com.br').length === 1, de.j);
const livre = await api('POST', '/master/dominios', { dominio: 'livre-teste.com.br' }, MAS);
check('adicionar sem loja: fica livre (no servidor, sem loja)', livre.s === 201 && (await api('GET', '/master/dominios', null, MAS)).j.dominios.find((d) => d.dominio === 'livre-teste.com.br').loja === null, livre.j);

console.log('\n# 3. Erros do cPanel');
const oc = await api('POST', '/master/dominios', { dominio: 'cliente-outra-conta.com.br', empresa_id: E1 }, MAS);
check('domínio de outra conta da revenda -> 422 com o motivo do cPanel', oc.s === 422 && /outra|clienteoutro/i.test(oc.j.erro), oc.j);
check('domínio de outra pasta nesta conta -> 409', (await api('POST', '/master/dominios', { dominio: 'blog.com.br' }, MAS)).s === 409);
check('domínio inválido -> 400', (await api('POST', '/master/dominios', { dominio: 'semponto' }, MAS)).s === 400);
check('subdomínio do sistema (girostock.calutec.com.br) -> 409', (await api('POST', '/master/dominios', { dominio: 'girostock.calutec.com.br' }, MAS)).s === 409);

console.log('\n# 4. Trocar de loja, desligar, verificar e remover');
const tr = await api('PUT', '/master/dominios/lojateste.com.br', { empresa_id: E2 }, MAS);
const lig2 = (await prod.query(`SELECT l.tenant_id FROM lv_dominios d JOIN lv_lojas l ON l.id = d.loja_id WHERE d.dominio LIKE '%lojateste.com.br'`)).rows;
check('trocar de loja: os dois endereços passam para a outra empresa', tr.s === 200 && lig2.length === 2 && lig2.every((x) => x.tenant_id === E2), lig2);
const pub2 = await lojaPorHost('lojateste.com.br');
check('o endereço passa a abrir a loja da outra empresa', pub2 && pub2.id === (await prod.query(`SELECT id FROM lv_lojas WHERE tenant_id = $1`, [E2])).rows[0].id || (pub2 && /indispon/.test(pub2.erro || '')), pub2);
const ds = await api('PUT', '/master/dominios/lojateste.com.br', { empresa_id: null }, MAS);
check('desligar: continua no servidor, sem loja', ds.s === 200 && (await prod.query(`SELECT 1 FROM lv_dominios WHERE dominio LIKE '%lojateste.com.br'`)).rows.length === 0 && (await sim('GET', '/_sim/estado')).j.adicionais.some((a) => a.domain === 'lojateste.com.br'));
const vf = await api('GET', '/master/dominios/lojateste.com.br/verificar', null, MAS);
check('verificar: domínio e www com DNS, loja e cadeado', vf.s === 200 && vf.j.resultados.length === 2 && vf.j.resultados.every((r) => r.dns && r.site && r.ssl), vf.j);
const rm = await api('DELETE', '/master/dominios/lojateste.com.br', null, MAS);
check('remover do servidor (cPanel)', rm.s === 200 && rm.j.removido_do_servidor && !(await sim('GET', '/_sim/estado')).j.adicionais.some((a) => a.domain === 'lojateste.com.br'), rm.j);
check('remover domínio de outra pasta (não é do GiroStock) -> 409', (await api('DELETE', '/master/dominios/blog.com.br', null, MAS)).s === 409);
await api('DELETE', '/master/dominios/livre-teste.com.br', null, MAS);
check('pedir o cadeado de novo (AutoSSL)', (await api('POST', '/master/dominios/cadeado', {}, MAS)).j.pedido === true);
const aud = (await prod.query(`SELECT acao FROM audit_logs WHERE acao LIKE 'master_dominio_%' OR acao LIKE 'master_cpanel_%'`)).rows.map((r) => r.acao);
check('tudo na auditoria', ['master_cpanel_acesso_salvar', 'master_dominio_adicionar', 'master_dominio_ligar', 'master_dominio_desligar', 'master_dominio_remover'].every((a) => aud.includes(a)), [...new Set(aud)]);
const rmA = await api('DELETE', '/master/dominios/acesso', null, MAS);
check('remover o acesso ao cPanel', rmA.s === 200 && rmA.j.configurado === false);

console.log(`\n${pass} ok, ${fail} falha(s)`);
await prod.end();
process.exit(fail ? 1 : 0);
