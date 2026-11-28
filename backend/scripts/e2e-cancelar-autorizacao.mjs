// e2e: cancelar venda com a permissao "Cancelar vendas" ou com a AUTORIZACAO de um administrador/gerente (senha dele)
// ou do Master (e-mail, senha e codigo do 2FA). Uso (banco de DESENVOLVIMENTO recem-criado: migrate + seed):
//   npm run test:e2e:cancelar-autorizacao
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { masterComSegredo, totpIndependente } from './e2e-2fa-helper.mjs';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
const check = (nome, cond, info) => {
  if (cond) { pass++; console.log(`  ok   ${nome}`); } else { fail++; console.log(`  FALHA ${nome} -> ${String(JSON.stringify(info)).slice(0, 400)}`); }
};
async function api(method, rota, body, tok) {
  const res = await fetch(B + '/api' + rota, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: res.status, j };
}
const SUF = Date.now().toString(36);
const SENHA = 'Senha' + SUF;
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
const admin = (await prod.query(`SELECT id, tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0];
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
const usuario = async (rot, perfil, loja, permissoes) => {
  const email = `e2e.canc.${rot}.${SUF}@girostock.local`;
  const r = await api('POST', '/users', { nome: `Canc ${rot}`, email, senha: SENHA, perfil, location_id: loja, ...(permissoes ? { permissoes } : {}) }, A);
  if (r.s !== 201) throw new Error('usuario: ' + JSON.stringify(r.j));
  return { id: r.j.id, token: (await api('POST', '/auth/login', { email, senha: SENHA })).j.token, email };
};
const CX = await usuario('caixa', 'Caixa/Operador', L.Distribuidora);
const GER = await usuario('gerdist', 'Gerente', L.Distribuidora);
const GERL = await usuario('gerlan', 'Gerente', L.Lanchonete);
const GERSEM = await usuario('gersem', 'Gerente', L.Distribuidora, { CancelarVendas: false });
const CXCOM = await usuario('caixacom', 'Caixa/Operador', L.Distribuidora, { CancelarVendas: true });
check('usuários de teste criados', !!CX.token && !!GER.token && !!GERL.token && !!GERSEM.token && !!CXCOM.token);

const REFRI = (await api('GET', '/products', null, A)).j.find((p) => p.barcode === '7891000100103');
await api('POST', `/products/${REFRI.id}/stock-adjustment`, { location_id: L.Distribuidora, novo_saldo: 200, motivo: 'e2e cancelar' }, A);
const term = (await api('GET', '/terminals', null, A)).j.find((t) => t.location_id === L.Distribuidora && t.ativo);
let sess = (await api('GET', `/cash-sessions/current?terminal_id=${term.id}`, null, A)).j;
if (!sess) sess = (await api('POST', '/cash-sessions', { terminal_id: term.id, valor_inicial: 50 }, A)).j;
const vender = async (tok = CX.token) => (await api('POST', '/sales', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: 1 }], forma_pagamento: 'pix' }, tok)).j;
const status = async (id) => (await prod.query(`SELECT status, cancelado_por, cancelamento_autorizado_por FROM sales WHERE id = $1`, [id])).rows[0];

console.log('\n# 1. Sem a permissão: pede autorização');
const v1 = await vender();
check('o caixa vende', !!v1.id, v1);
const lista = await api('GET', `/sales?cash_session_id=${sess.id}&status=todas`, null, CX.token);
check('PDV: o caixa lista as vendas deste caixa', lista.s === 200 && lista.j.some((v) => v.id === v1.id), lista.j);
const det = (await api('GET', `/sales/${v1.id}`, null, CX.token)).j;
check('detalhe: pode pedir o cancelamento (não pode sozinho)', det.pode_cancelar === false && det.pode_pedir_cancelamento === true, det);
const sem = await api('POST', `/sales/${v1.id}/cancel`, { motivo: 'cliente desistiu' }, CX.token);
check('sem autorização -> 403 com a mensagem nova e precisa_autorizacao', sem.s === 403 && sem.j.precisa_autorizacao === true && /não tem permissão para cancelar vendas/.test(sem.j.erro) && !/somente Administrador/.test(sem.j.erro), sem.j);
const aut = await api('GET', `/sales/${v1.id}/autorizadores`, null, CX.token);
const ids = (aut.j || []).map((a) => a.id);
check('quem pode autorizar: administrador, gerente da loja e quem ganhou a permissão', aut.s === 200 && ids.includes(admin.id) && ids.includes(GER.id) && ids.includes(CXCOM.id), aut.j);
check('não aparecem: gerente de outra loja, gerente sem a permissão, o próprio caixa', !ids.includes(GERL.id) && !ids.includes(GERSEM.id) && !ids.includes(CX.id));
const errada = await api('POST', `/sales/${v1.id}/cancel`, { motivo: 'cliente desistiu', autorizacao: { usuario_id: GER.id, senha: 'errada' } }, CX.token);
check('senha errada -> 403 e a venda continua', errada.s === 403 && (await status(v1.id)).status === 'concluida', errada.j);
const outraLoja = await api('POST', `/sales/${v1.id}/cancel`, { motivo: 'cliente desistiu', autorizacao: { usuario_id: GERL.id, senha: SENHA } }, CX.token);
check('gerente de outra loja (senha certa) não autoriza -> 403', outraLoja.s === 403, outraLoja.j);
const semPerm = await api('POST', `/sales/${v1.id}/cancel`, { motivo: 'cliente desistiu', autorizacao: { usuario_id: GERSEM.id, senha: SENHA } }, CX.token);
check('gerente com a permissão retirada não autoriza -> 403', semPerm.s === 403, semPerm.j);
const ok = await api('POST', `/sales/${v1.id}/cancel`, { motivo: 'cliente desistiu', autorizacao: { usuario_id: GER.id, senha: SENHA } }, CX.token);
const st1 = await status(v1.id);
check('gerente da loja autoriza com a senha -> venda cancelada', ok.s === 200 && st1.status === 'cancelada', ok.j);
check('registro: cancelado pelo caixa, autorizado pelo gerente', st1.cancelado_por === CX.id && st1.cancelamento_autorizado_por === GER.id, st1);
const det1 = (await api('GET', `/sales/${v1.id}`, null, A)).j;
check('detalhe mostra quem autorizou', det1.cancelamento_autorizado_por_nome === 'Canc gerdist' && det1.cancelado_por_nome === 'Canc caixa', det1);
const aud = (await prod.query(`SELECT detalhes FROM audit_logs WHERE recurso = 'sales' AND recurso_id = $1 AND acao = 'cancelar_venda'`, [v1.id])).rows[0];
check('auditoria: autorizado_por', aud && aud.detalhes.autorizado_por === 'Canc gerdist' && aud.detalhes.autorizado_por_id === GER.id, aud);
check('o caixa NÃO ganhou a permissão: a próxima venda pede autorização de novo', (await api('POST', `/sales/${(await vender()).id}/cancel`, { motivo: 'teste de novo' }, CX.token)).s === 403);

console.log('\n# 2. Administrador e quem tem a permissão');
const v2 = await vender();
check('administrador autoriza com a senha dele', (await api('POST', `/sales/${v2.id}/cancel`, { motivo: 'erro de digitação', autorizacao: { usuario_id: admin.id, senha: 'admin123' } }, CX.token)).s === 200 && (await status(v2.id)).cancelamento_autorizado_por === admin.id);
const v3 = await vender(CXCOM.token);
const sozinho = await api('POST', `/sales/${v3.id}/cancel`, { motivo: 'cliente desistiu' }, CXCOM.token);
check('caixa que ganhou a permissão cancela sozinho (sem autorizador)', sozinho.s === 200 && (await status(v3.id)).cancelamento_autorizado_por === null, sozinho.j);
const v4 = await vender();
check('gerente sem a permissão também precisa de autorização', (await api('POST', `/sales/${v4.id}/cancel`, { motivo: 'teste' }, GERSEM.token)).j.precisa_autorizacao === true);
check('não autoriza a si mesmo', (await api('POST', `/sales/${v4.id}/cancel`, { motivo: 'teste', autorizacao: { usuario_id: GERSEM.id, senha: SENHA } }, GERSEM.token)).s === 400);

console.log('\n# 3. Master da plataforma (e-mail, senha e 2FA)');
const SENHA_M = crypto.randomBytes(9).toString('base64url');
const EMAIL_M = `e2e.canc.master@girostock.local`;
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: EMAIL_M, MASTER_PASSWORD: SENHA_M, MASTER_NOME: 'E2E Canc Master' } });
const { segredo } = await masterComSegredo(B, EMAIL_M, SENHA_M);
const masterId = (await prod.query(`SELECT id FROM users WHERE lower(email::text) = $1`, [EMAIL_M])).rows[0].id;
const codigo = async () => { await prod.query(`UPDATE users SET totp_ultimo_passo = NULL, totp_falhas = 0, totp_bloqueado_ate = NULL WHERE id = $1`, [masterId]); return totpIndependente(segredo); };
const v5 = await vender();
check('Master sem o código -> 400', (await api('POST', `/sales/${v5.id}/cancel`, { motivo: 'suporte', autorizacao: { master: true, email: EMAIL_M, senha: SENHA_M } }, CX.token)).s === 400);
check('Master com código errado -> 403', (await api('POST', `/sales/${v5.id}/cancel`, { motivo: 'suporte', autorizacao: { master: true, email: EMAIL_M, senha: SENHA_M, codigo: '000000' } }, CX.token)).s === 403);
check('Master com senha errada -> 403', (await api('POST', `/sales/${v5.id}/cancel`, { motivo: 'suporte', autorizacao: { master: true, email: EMAIL_M, senha: 'errada', codigo: await codigo() } }, CX.token)).s === 403);
const pm = await api('POST', `/sales/${v5.id}/cancel`, { motivo: 'suporte', autorizacao: { master: true, email: EMAIL_M, senha: SENHA_M, codigo: await codigo() } }, CX.token);
check('Master autoriza (e-mail, senha e código) -> cancelada', pm.s === 200 && (await status(v5.id)).cancelamento_autorizado_por === masterId, pm.j);
check('administrador comum NÃO entra como "Master"', (await api('POST', `/sales/${(await vender()).id}/cancel`, { motivo: 'x teste', autorizacao: { master: true, email: 'admin@girostock.local', senha: 'admin123', codigo: '123456' } }, CX.token)).s === 403);

console.log('\n# 4. Senhas erradas seguidas: bloqueio');
const CX2 = await usuario('caixa2', 'Caixa/Operador', L.Distribuidora);
const v6 = await vender(CX2.token);
let ultimo;
for (let i = 0; i < 5; i += 1) ultimo = await api('POST', `/sales/${v6.id}/cancel`, { motivo: 'teste', autorizacao: { usuario_id: GER.id, senha: 'errada' + i } }, CX2.token);
const bloq = await api('POST', `/sales/${v6.id}/cancel`, { motivo: 'teste', autorizacao: { usuario_id: GER.id, senha: SENHA } }, CX2.token);
check('depois de 5 senhas erradas: bloqueado por 10 minutos (429), mesmo com a senha certa', ultimo.s === 403 && bloq.s === 429 && /minuto/.test(bloq.j.erro), bloq.j);
check('a venda continua (nada foi cancelado)', (await status(v6.id)).status === 'concluida');
check('outro operador não é afetado pelo bloqueio', (await api('POST', `/sales/${(await vender()).id}/cancel`, { motivo: 'teste', autorizacao: { usuario_id: GER.id, senha: SENHA } }, CX.token)).s === 200);

console.log(`\n${pass} ok, ${fail} falha(s)`);
await prod.end();
process.exit(fail ? 1 : 0);
