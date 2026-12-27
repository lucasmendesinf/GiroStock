// Teste ponta a ponta do pacote de seguranca (revisao do Master):
//  - limite de tentativas erradas no login (por e-mail e por IP), sem barrar quem entra certo;
//  - tempo igual para e-mail inexistente e senha errada;
//  - senha minima (8; 12 para o Master) e senhas faceis recusadas;
//  - trocar a senha derruba as outras sessoes (esta continua com o token novo); "Sair" encerra o token no servidor;
//  - acoes sensiveis do Master pedem o codigo do 2FA recente; suporte sempre pede o codigo;
//  - IP real de quem acessa (ultimo endereco do X-Forwarded-For), mostrado no Master > Saude.
// Uso (API rodando em http://localhost:3000): npm run test:e2e:seguranca. Somente em banco de DESENVOLVIMENTO.
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { masterComSegredo, totpIndependente } from './e2e-2fa-helper.mjs';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const rnd = () => crypto.randomBytes(9).toString('base64url');
const SUF = Date.now().toString(36);
const EMAIL_MASTER = 'e2e.seg.master@girostock.local';
const SENHA_MASTER = rnd();
const email = (q) => `e2e.seg.${q}.${SUF}@girostock.local`;
let n = 0;
const IP = () => `10.77.${Math.floor(n / 250)}.${(n++ % 250) + 1}`; // cada bloco do teste finge um visitante diferente

const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
const check = (nome, cond, info) => {
  if (cond) { pass++; console.log(`  ok   ${nome}`); } else { fail++; console.log(`  FALHA ${nome} -> ${String(JSON.stringify(info)).slice(0, 300)}`); }
};
async function api(method, rota, body, tok, ip, extra = {}) {
  const res = await fetch(B + '/api' + rota, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(ip ? { 'x-teste-ip': ip } : {}), ...extra },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await res.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: res.status, j };
}
const login = (em, senha, ip) => api('POST', '/auth/login', { email: em, senha }, null, ip);

// ---------- preparo: Master e uma empresa ----------
const mk = spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: EMAIL_MASTER, MASTER_PASSWORD: SENHA_MASTER, MASTER_NOME: 'E2E Seg Master' }, encoding: 'utf8' });
check('Master e2e criado por script', mk.status === 0, mk.stderr);
const { token: MAS, segredo } = await masterComSegredo(B, EMAIL_MASTER, SENHA_MASTER);
const master = (await prod.query(`SELECT id FROM users WHERE lower(email::text) = $1`, [EMAIL_MASTER])).rows[0];
const codigo = async () => { await prod.query(`UPDATE users SET totp_ultimo_passo = NULL, totp_falhas = 0, totp_bloqueado_ate = NULL WHERE id = $1`, [master.id]); return totpIndependente(segredo); };

const emp = await api('POST', '/master/empresas', { nome: `E2E Seg ${SUF}`, plano: 'completo', loja_nome: 'Loja Seg', admin: { nome: 'Admin Seg', email: email('adm') } }, MAS);
check('empresa criada', emp.s === 201, emp);
const SENHA_ADM = 'Seg-' + rnd();
let lg = await login(email('adm'), emp.j.senha_temporaria, IP());
const troca0 = await api('POST', '/auth/change-password', { senha_atual: emp.j.senha_temporaria, nova_senha: SENHA_ADM }, lg.j.token, IP());
check('troca da senha temporária devolve um token novo', troca0.s === 200 && !!troca0.j.token, troca0);
const ADM = troca0.j.token;

// ---------- 1. limite de tentativas ----------
console.log('# 1. Limite de tentativas no login');
const SENHA_ALVO = 'Alvo-' + rnd();
let r = await api('POST', '/users', { nome: 'Alvo', email: email('alvo'), senha: SENHA_ALVO, perfil: 'Gerente' }, ADM);
check('usuário alvo criado', r.s === 201, r);
const ipA = IP();
for (let i = 0; i < 10; i += 1) r = await login(email('alvo'), 'errada-' + i, ipA);
check('10 senhas erradas: ainda 401', r.s === 401, r);
r = await login(email('alvo'), SENHA_ALVO, IP());
check('11ª tentativa para o mesmo e-mail (outro IP, senha certa) -> 429', r.s === 429 && /Muitas tentativas/.test(r.j.erro) && r.j.minutos >= 1, r);
const ipB = IP();
for (let i = 0; i < 30; i += 1) await login(`naoexiste${i}.${SUF}@x.com`, 'x', ipB);
r = await login(email('outro'), 'x', ipB);
check('30 erros do mesmo IP (contas diferentes) -> esse IP espera (429)', r.s === 429, r);
const ipC = IP();
let todos = true;
for (let i = 0; i < 40; i += 1) { const x = await login('admin@girostock.local', 'admin123', ipC); if (x.s !== 200) { todos = false; break; } }
check('40 logins CERTOS seguidos do mesmo IP: nenhum barrado', todos);
for (let i = 0; i < 5; i += 1) await login('admin@girostock.local', 'errada' + i, IP());
r = await login('admin@girostock.local', 'admin123', IP());
check('senha certa zera os erros do e-mail', r.s === 200, r);
// 2FA e redefinir senha tambem contam por IP
const ipD = IP();
for (let i = 0; i < 30; i += 1) await api('POST', '/auth/redefinir-senha', { email: `x${i}@x.com`, codigo: '000000', nova_senha: 'Qualquer-123' }, null, ipD);
r = await api('POST', '/auth/redefinir-senha', { email: 'x@x.com', codigo: '000000', nova_senha: 'Qualquer-123' }, null, ipD);
check('redefinir senha: 30 erros do mesmo IP -> 429', r.s === 429, r);

// ---------- 2. tempo de resposta ----------
console.log('# 2. Tempo igual para e-mail inexistente');
const medir = async (em) => { let t = 0; for (let i = 0; i < 4; i += 1) { const a = performance.now(); await login(em, 'errada', IP()); t += performance.now() - a; } return t / 4; };
const tInex = await medir(`ninguem.${SUF}@x.com`);
const tExis = await medir('admin@girostock.local');
check(`e-mail inexistente demora parecido com senha errada (${tInex.toFixed(0)} ms x ${tExis.toFixed(0)} ms)`, tInex > tExis * 0.5 && tInex > 20, { tInex, tExis });
await login('admin@girostock.local', 'admin123', IP()); // zera os erros do admin

// ---------- 3. senha minima ----------
console.log('# 3. Senha mínima');
const novo = (sen, perfil = 'Gerente') => api('POST', '/users', { nome: 'Teste Senha', email: email('s' + rnd().toLowerCase()), senha: sen, perfil }, ADM);
r = await novo('1234567');
check('7 caracteres -> 400 (mínimo 8)', r.s === 400 && /8 caracteres/.test(r.j.erro), r);
r = await novo('12345678');
check('senha comum (12345678) -> 400', r.s === 400 && /fácil/.test(r.j.erro), r);
r = await novo('aaaaaaaaaa');
check('só repetição (aaaaaaaaaa) -> 400', r.s === 400, r);
r = await novo('Cafe-com-pao-9');
check('senha boa -> criado', r.s === 201, r);
const gerId = r.j.id || (r.j.usuario && r.j.usuario.id);
r = await api('PATCH', `/users/${gerId}/password`, { senha: 'curta' }, ADM);
check('administrador redefinindo senha curta -> 400', r.s === 400, r);
r = await api('POST', '/auth/change-password', { senha_atual: SENHA_MASTER, nova_senha: 'Master-curt' }, MAS);
check('Master: senha nova com 11 caracteres -> 400 (mínimo 12)', r.s === 400 && /12 caracteres/.test(r.j.erro), r);

// ---------- 4. sessoes ----------
console.log('# 4. Trocar senha e Sair');
const s1 = (await login(email('adm'), SENHA_ADM, IP())).j.token;
const s2 = (await login(email('adm'), SENHA_ADM, IP())).j.token;
check('duas sessões abertas', (await api('GET', '/auth/me', null, s1)).s === 200 && (await api('GET', '/auth/me', null, s2)).s === 200);
await new Promise((ok) => setTimeout(ok, 1100)); // o token novo precisa ser de um segundo depois das sessoes antigas
const SENHA_ADM2 = 'Seg2-' + rnd();
const tr = await api('POST', '/auth/change-password', { senha_atual: SENHA_ADM, nova_senha: SENHA_ADM2 }, s1);
check('trocar a senha devolve token novo', tr.s === 200 && !!tr.j.token, tr);
check('o token novo continua funcionando', (await api('GET', '/auth/me', null, tr.j.token)).s === 200);
check('a outra sessão (senha antiga) caiu -> 401', (await api('GET', '/auth/me', null, s2)).s === 401);
check('o token antigo desta sessão também foi trocado -> 401', (await api('GET', '/auth/me', null, s1)).s === 401);
const s3 = (await login(email('adm'), SENHA_ADM2, IP())).j.token;
const s4 = (await login(email('adm'), SENHA_ADM2, IP())).j.token;
r = await api('POST', '/auth/sair', null, s3);
check('Sair -> 204', r.s === 204, r);
check('depois de Sair, o token não vale mais -> 401', (await api('GET', '/auth/me', null, s3)).s === 401);
check('a sessão de outro aparelho continua', (await api('GET', '/auth/me', null, s4)).s === 200);
const guardado = (await prod.query(`SELECT token_hash, expira_em > now() + interval '1 hour' AS ok FROM sessoes_encerradas WHERE token_hash = $1`, [crypto.createHash('sha256').update(s3).digest('hex')])).rows[0];
check('o servidor guarda só o hash do token, até ele expirar', guardado && guardado.ok && guardado.token_hash.length === 64);

// ---------- 5. Master: codigo recente nas acoes sensiveis ----------
console.log('# 5. Master: código do 2FA nas ações sensíveis');
const admId = emp.j.administrador.id;
r = await api('POST', `/master/usuarios/${admId}/forcar-troca-senha`, null, MAS);
check('logo depois do login com 2FA: ação comum passa', r.s === 200, r);
await prod.query(`UPDATE users SET codigo_confirmado_em = now() - interval '11 minutes' WHERE id = $1`, [master.id]);
const sensiveis = [
  ['POST', `/master/usuarios/${admId}/redefinir-senha`], ['PATCH', `/master/usuarios/${admId}/email`, { email: email('novo') }],
  ['POST', `/master/usuarios/${admId}/2fa/resetar`], ['PATCH', `/master/usuarios/${admId}/exigir-2fa`, { exigido: false }],
  ['POST', `/master/empresas/${emp.j.empresa.id}/exportar`], ['GET', '/master/exportacoes/empresa-00000000-0000-0000-0000-000000000000-1.json.gz'],
  ['GET', '/master/backups/00000000-0000-0000-0000-000000000000/download'], ['PUT', '/master/config/delivery/ifood_producao', {}],
  ['PUT', '/master/config/smsmais', {}], ['PUT', '/master/dominios/acesso', {}], ['POST', '/master/usuarios', { empresa_id: emp.j.empresa.id }],
  ['POST', '/master/modo-teste/copiar-producao', { confirmacao: 'COPIAR' }],
];
const resp = [];
for (const [m, c, b] of sensiveis) resp.push([c, await api(m, c, b, MAS)]);
check(`código vencido (11 min): as ${sensiveis.length} ações sensíveis pedem o código (403 precisa_codigo)`, resp.every(([, x]) => x.s === 403 && x.j.precisa_codigo === true), resp.filter(([, x]) => !(x.s === 403 && x.j.precisa_codigo)).map(([c, x]) => [c, x.s]));
check('ação comum (forçar troca de senha) não pede código', (await api('POST', `/master/usuarios/${admId}/forcar-troca-senha`, null, MAS)).s === 200);
r = await api('POST', '/master/confirmar-codigo', { codigo: '12345' }, MAS);
check('código com 5 dígitos -> 400', r.s === 400, r);
await codigo();
r = await api('POST', '/master/confirmar-codigo', { codigo: totpIndependente(segredo, 0) === '000000' ? '111111' : '000000' }, MAS);
check('código errado -> 400', r.s === 400, r);
r = await api('POST', '/master/confirmar-codigo', { codigo: await codigo() }, MAS);
check('código certo -> liberado', r.s === 200 && r.j.minutos === 10, r);
r = await api('POST', `/master/usuarios/${admId}/redefinir-senha`, null, MAS);
check('com o código confirmado: redefinir senha passa', r.s === 200 && !!r.j.senha_temporaria, r);
r = await api('PATCH', `/master/usuarios/${admId}/exigir-2fa`, { exigido: false }, MAS);
check('e as outras ações sensíveis também, sem pedir de novo', r.s === 200, r);
check('administrador da empresa não chega em /master/confirmar-codigo -> 403', (await api('POST', '/master/confirmar-codigo', { codigo: '000000' }, (await login('admin@girostock.local', 'admin123', IP())).j.token)).s === 403);

// ---------- 6. suporte sempre pede o codigo ----------
console.log('# 6. Suporte sempre pede o código');
const temDoisFatores = (await prod.query(`SELECT EXISTS(SELECT 1 FROM users WHERE tenant_id = $1 AND ativo AND totp_ativo) AS t`, [emp.j.empresa.id])).rows[0].t;
check('a empresa do teste NÃO usa 2FA', temDoisFatores === false);
r = await api('POST', `/master/empresas/${emp.j.empresa.id}/suporte`, { motivo: 'conferir o cadastro de produtos', edicao: false }, MAS);
check('suporte sem código -> 400 (mesmo com a empresa sem 2FA)', r.s === 400 && /código/.test(r.j.erro), r);
r = await api('POST', `/master/empresas/${emp.j.empresa.id}/suporte`, { motivo: 'conferir o cadastro de produtos', edicao: false, codigo: await codigo() }, MAS);
check('suporte com código -> abre', r.s === 201 && !!r.j.token, r);
if (r.j.token) {
  const sair = await api('POST', '/auth/sair', null, r.j.token);
  check('Sair durante o suporte é permitido (encerra só esse token)', sair.s === 204, sair);
  await prod.query(`UPDATE sessoes_suporte SET encerrada_em = now(), encerrada_por = 'sistema' WHERE master_id = $1 AND encerrada_em IS NULL`, [master.id]);
}

// ---------- 7. IP real ----------
console.log('# 7. IP real de quem acessa');
r = await api('GET', '/master/saude', null, MAS, null, { 'x-forwarded-for': '200.10.20.30' });
check('Master > Saúde mostra o IP que chegou pelo proxy', r.s === 200 && r.j.ip_visto === '200.10.20.30', r.j && r.j.ip_visto);
r = await api('GET', '/master/saude', null, MAS, null, { 'x-forwarded-for': '9.9.9.9, 200.10.20.30' });
check('IP inventado no começo do X-Forwarded-For é ignorado (vale o último, posto pelo proxy)', r.j.ip_visto === '200.10.20.30', r.j.ip_visto);

await prod.end();
console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
