// e2e: Status da loja (pausar / fechar / abrir o recebimento de pedidos no site, iFood e 99Food).
// Precisa da API com os simuladores do iFood (4999) e da 99Food (4998), como nas suites ifood e 99food.
//   npm run test:e2e:status-loja
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenDoMasterComDoisFatores } from './e2e-2fa-helper.mjs';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const SIM_IFOOD = process.env.IFOOD_API_URL || 'http://localhost:4999';
const SIM_99 = (process.env.FOOD99_API_URL || 'http://localhost:4998/v1').replace(/\/v1\/?$/, '');
const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
const check = (nome, cond, info) => {
  if (cond) { pass++; console.log(`  ok   ${nome}`); } else { fail++; console.log(`  FALHA ${nome} -> ${String(JSON.stringify(info)).slice(0, 500)}`); }
};
async function req(method, url, body, headers = {}) {
  try {
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    const t = await res.text();
    let j; try { j = JSON.parse(t); } catch { j = t; }
    return { s: res.status, j };
  } catch (e) { return { s: 'CAIU', j: e.message }; }
}
const api = (m, r, b, tok) => req(m, `${B}/api${r}`, b, tok ? { authorization: `Bearer ${tok}` } : {});
let CHAVE = null;
const loja = (m, r) => req(m, `${B}/api/loja/v1${r}`, null, { 'x-loja-chave': CHAVE });
const simI = (m, r, b) => req(m, SIM_IFOOD + r, b);
const sim9 = (m, r, b) => req(m, SIM_99 + r, b);

// ---------- preparo ----------
const SENHA_MASTER = crypto.randomBytes(9).toString('base64url');
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: 'e2e.status.master@girostock.local', MASTER_PASSWORD: SENHA_MASTER, MASTER_NOME: 'E2E Status Master' } });
const MAS = await tokenDoMasterComDoisFatores(B, 'e2e.status.master@girostock.local', SENHA_MASTER);
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
const empresa = (await prod.query(`SELECT tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].tenant_id;
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
await api('PATCH', `/master/empresas/${empresa}`, { recursos: { delivery_apps: true, loja_virtual: true, pedidos: true } }, MAS);
await api('PUT', `/master/empresas/${empresa}/loja-virtual`, { tipo: 'cardapio' }, MAS);
await api('PATCH', `/locations/${L.Lanchonete}`, { usa_pedidos: true }, A);
await api('PUT', '/loja-virtual', { location_id: L.Lanchonete, nome: 'Lanchonete Status', horarios: {}, publicada: true, pausada: false }, A);
CHAVE = (await api('POST', '/loja-virtual/chave', null, A)).j.chave;
// iFood
const ini = await api('POST', '/integracoes/ifood/conectar', { location_id: L.Lanchonete }, A);
const portal = await simI('GET', `/_sim/autorizar?userCode=${ini.j.codigo}`);
const con = await api('POST', `/integracoes/${ini.j.id}/concluir`, { codigo: portal.j.authorizationCode }, A);
const MER = con.j.merchant_id;
// 99Food
const ini9 = await api('POST', '/integracoes/99food/conectar', { location_id: L.Lanchonete }, A);
await sim9('GET', `/_sim/autorizar?app_shop_id=${ini9.j.codigo}`);
const con9 = await api('POST', `/integracoes/${ini9.j.id}/concluir`, {}, A);
check('preparo: site publicado, iFood e 99Food conectados na Lanchonete', !!CHAVE && con.s === 200 && con9.s === 200, [con.j, con9.j]);

const st = async (q = '') => (await api('GET', `/status-loja?location_id=${L.Lanchonete}${q}`, null, A)).j;
const canal = (s, c) => (s.canais || []).find((x) => x.canal === c) || {};
const interrupcoes = async () => (await simI('GET', '/_sim/interrupcoes')).j[MER] || [];

console.log('\n# 1. Situacao inicial');
let s = await st('&atualizar=1');
check('3 canais: site, iFood e 99Food', (s.canais || []).map((c) => c.canal).join() === 'site,ifood,99food', s);
check('site e iFood abertos', canal(s, 'site').estado === 'aberta' && canal(s, 'site').recebendo === true && canal(s, 'ifood').estado === 'aberta', s.canais);
check('99Food: sem controle pela API, com o aviso para pausar no app', canal(s, '99food').estado === 'sem_controle' && /99Food/.test(canal(s, '99food').aviso), canal(s, '99food'));
check('Distribuidora (sem canais ligados) -> lista vazia', (await api('GET', `/status-loja?location_id=${L.Distribuidora}`, null, A)).j.canais.length === 0);

console.log('\n# 2. Pausar 30 minutos no site e no iFood');
const p1 = await api('POST', '/status-loja/pausar', { location_id: L.Lanchonete, canais: ['site', 'ifood'], minutos: 30, motivo: 'Cozinha cheia' }, A);
check('pausa criada (201), sem erro do iFood', p1.s === 201 && p1.j.registro.ativa && p1.j.avisos.length === 0, p1);
const fimEsperado = Date.now() + 30 * 60e3;
check('fim em 30 minutos', Math.abs(new Date(p1.j.registro.fim).getTime() - fimEsperado) < 15e3, p1.j.registro);
let pub = await loja('GET', '/loja');
check('site para de receber pedidos: "pausada ... voltamos às HH:MM"', pub.j.recebendo_pedidos === false && /pausada no momento: voltamos às \d\d:\d\d/.test(pub.j.motivo_fechada), pub.j.motivo_fechada);
let ints = await interrupcoes();
check('iFood: interrupcao criada com o motivo e o fim', ints.length === 1 && ints[0].description === 'Cozinha cheia' && Math.abs(new Date(ints[0].end).getTime() - fimEsperado) < 15e3, ints);
s = await st('&atualizar=1');
check('situacao: site e iFood pausados ate HH:MM; iFood confirma (CLOSED)', canal(s, 'site').estado === 'pausada' && canal(s, 'ifood').estado === 'pausada' && canal(s, 'ifood').no_ifood.estado === 'CLOSED' && /^\d\d:\d\d$/.test(canal(s, 'site').ate_texto), s.canais);
check('99Food nao foi pausada', canal(s, '99food').estado === 'sem_controle');
const av = await api('GET', '/status-loja/avisos', null, A);
check('avisos (faixa do sistema): Lanchonete pausada', av.s === 200 && av.j.some((x) => x.location_id === L.Lanchonete && x.tipo === 'pausa' && x.canais.includes('ifood')), av.j);
check('auditoria registra a pausa', (await prod.query(`SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND acao = 'loja_pausar' AND recurso_id = $2`, [empresa, p1.j.registro.id])).rows.length === 1);

console.log('\n# 3. Abrir so o site, depois o iFood');
const ab1 = await api('POST', '/status-loja/abrir', { location_id: L.Lanchonete, canais: ['site'] }, A);
pub = await loja('GET', '/loja');
check('abrir o site: volta a receber pedidos', ab1.s === 200 && ab1.j.encerrados === 1 && pub.j.recebendo_pedidos === true, [ab1.j, pub.j.motivo_fechada]);
s = await st();
check('iFood continua pausado (a pausa ficou so com o iFood)', canal(s, 'ifood').estado === 'pausada' && s.registros.length === 1 && s.registros[0].canais.join() === 'ifood', s.registros);
check('interrupcao do iFood continua', (await interrupcoes()).length === 1);
const ab2 = await api('POST', '/status-loja/abrir', { location_id: L.Lanchonete, canais: ['ifood'] }, A);
s = await st('&atualizar=1');
check('abrir o iFood: interrupcao apagada no iFood e registro encerrado', ab2.s === 200 && (await interrupcoes()).length === 0 && s.registros.length === 0 && canal(s, 'ifood').estado === 'aberta', [ab2.j, s.registros]);

console.log('\n# 4. 99Food');
const p9 = await api('POST', '/status-loja/pausar', { location_id: L.Lanchonete, canais: ['99food'], minutos: 15 }, A);
s = await st();
check('pausar a 99Food: registra e avisa para pausar no app', p9.s === 201 && p9.j.avisos.some((a) => /app ou portal da 99Food/.test(a)) && canal(s, '99food').estado === 'pausada', [p9.j, canal(s, '99food')]);
check('site e iFood seguem abertos', canal(s, 'site').estado === 'aberta' && canal(s, 'ifood').estado === 'aberta');
const ab9 = await api('POST', '/status-loja/abrir', { location_id: L.Lanchonete, canais: ['99food'] }, A);
check('abrir a 99Food lembra de abrir no app', ab9.j.avisos.some((a) => /99Food/.test(a)));

console.log('\n# 5. Fechar um dia (feriado) e cancelar');
const amanha = new Date(Date.now() - 3 * 3600e3 + 24 * 3600e3).toISOString().slice(0, 10);
const fd = await api('POST', '/status-loja/fechar', { location_id: L.Lanchonete, canais: ['site', 'ifood'], dia: amanha, motivo: 'Feriado' }, A);
check('fechar amanha: programado (ainda nao vale)', fd.s === 201 && fd.j.registro.ativa === false, fd);
check('de 00:00 a 00:00 do dia seguinte (horario de Sao Paulo)', fd.j.registro.inicio === `${amanha}T03:00:00.000Z` && new Date(fd.j.registro.fim) - new Date(fd.j.registro.inicio) === 24 * 3600e3, fd.j.registro);
pub = await loja('GET', '/loja');
check('hoje o site continua aberto', pub.j.recebendo_pedidos === true, pub.j.motivo_fechada);
ints = await interrupcoes();
check('iFood: interrupcao programada para amanha', ints.length === 1 && ints[0].start === `${amanha}T03:00:00.000Z` && ints[0].description === 'Feriado', ints);
s = await st();
check('aparece na lista de programados', s.registros.length === 1 && s.registros[0].tipo === 'fechada' && s.registros[0].ativa === false);
const can = await api('DELETE', `/status-loja/registros/${fd.j.registro.id}`, null, A);
check('cancelar o feriado: some no GiroStock e no iFood', can.s === 200 && (await st()).registros.length === 0 && (await interrupcoes()).length === 0, can);
check('cancelar de novo -> 404', (await api('DELETE', `/status-loja/registros/${fd.j.registro.id}`, null, A)).s === 404);
check('dia no passado -> 400', (await api('POST', '/status-loja/fechar', { location_id: L.Lanchonete, canais: ['site'], dia: '2020-01-01' }, A)).s === 400);

console.log('\n# 6. Fechar agora (sem horario cadastrado: ate abrir)');
const fa = await api('POST', '/status-loja/fechar', { location_id: L.Lanchonete, canais: ['site', 'ifood'] }, A);
pub = await loja('GET', '/loja');
check('site fechado ate alguem abrir', fa.s === 201 && fa.j.registro.fim === null && pub.j.recebendo_pedidos === false && /fechada no momento/.test(pub.j.motivo_fechada), [fa.j, pub.j.motivo_fechada]);
ints = await interrupcoes();
check('iFood: sem fim no GiroStock vira 7 dias no iFood', ints.length === 1 && Math.abs(new Date(ints[0].end).getTime() - (Date.now() + 7 * 24 * 3600e3)) < 60e3, ints);
const ab3 = await api('POST', '/status-loja/abrir', { location_id: L.Lanchonete, canais: ['site', 'ifood'] }, A);
pub = await loja('GET', '/loja');
check('abrir todos: site recebe e iFood sem interrupcao', ab3.s === 200 && pub.j.recebendo_pedidos === true && (await interrupcoes()).length === 0);

console.log('\n# 7. Horario de funcionamento');
const agoraSP = new Date(Date.now() - 3 * 3600e3);
const dia = agoraSP.getUTCDay();
const hh = (h) => `${String((h + 24) % 24).padStart(2, '0')}:00`;
const h = agoraSP.getUTCHours();
// Dentro do horario: pausar ate o fim do expediente
await api('PUT', '/loja-virtual', { horarios: { [dia]: [{ de: hh(h), ate: hh(h + 2) }] } }, A);
s = await st();
check('situacao traz o fim do expediente', !!s.fim_do_expediente, s);
const pe = await api('POST', '/status-loja/pausar', { location_id: L.Lanchonete, canais: ['site'], ate_fim_do_expediente: true }, A);
check('pausar ate o fim do expediente', pe.s === 201 && pe.j.registro.fim === s.fim_do_expediente, [pe.j, s.fim_do_expediente]);
await api('POST', '/status-loja/abrir', { location_id: L.Lanchonete, canais: ['site'] }, A);
// Fechar agora com horario: ate a proxima abertura
const fh = await api('POST', '/status-loja/fechar', { location_id: L.Lanchonete, canais: ['site'] }, A);
check('fechar agora com horario: ate a proxima abertura (amanha ou depois)', fh.s === 201 && !!fh.j.registro.fim && new Date(fh.j.registro.fim) > new Date(Date.now() + 2 * 3600e3), fh.j.registro);
await api('POST', '/status-loja/abrir', { location_id: L.Lanchonete, canais: ['site'] }, A);
// Fora do horario: abrir ate um horario
if (h <= 20) {
  await api('PUT', '/loja-virtual', { horarios: { [dia]: [{ de: hh(h + 2), ate: hh(h + 3) }] } }, A);
  s = await st();
  check('fora do horario: site "fechada_horario"', canal(s, 'site').estado === 'fechada_horario' && canal(s, 'site').recebendo === false, canal(s, 'site'));
  check('pausar ate o fim do expediente fora do horario -> 400', (await api('POST', '/status-loja/pausar', { location_id: L.Lanchonete, canais: ['site'], ate_fim_do_expediente: true }, A)).s === 400);
  const fora = await api('POST', '/status-loja/abrir', { location_id: L.Lanchonete, canais: ['site'], fora_do_horario_ate: hh(h + 1) }, A);
  pub = await loja('GET', '/loja');
  s = await st();
  check('abrir fora do horario ate HH:00: site recebe pedidos', fora.s === 200 && fora.j.aberta && pub.j.recebendo_pedidos === true && canal(s, 'site').fora_do_horario === true, [fora.j, pub.j.motivo_fechada]);
  const p2 = await api('POST', '/status-loja/pausar', { location_id: L.Lanchonete, canais: ['site'], minutos: 10 }, A);
  pub = await loja('GET', '/loja');
  check('pausa vale mais que a abertura fora do horario', p2.s === 201 && pub.j.recebendo_pedidos === false);
  for (const r of (await st()).registros) await api('DELETE', `/status-loja/registros/${r.id}`, null, A);
  pub = await loja('GET', '/loja');
  check('cancelando tudo: volta a valer o horario (fechada)', pub.j.recebendo_pedidos === false && /fechada/.test(pub.j.motivo_fechada), pub.j.motivo_fechada);
}
await api('PUT', '/loja-virtual', { horarios: {} }, A);

console.log('\n# 8. iFood indisponivel pelo proprio iFood');
await simI('POST', '/_sim/loja/bloqueio', { merchantId: MER, motivo: 'Loja suspensa por atrasos' });
s = await st('&atualizar=1');
check('mostra "indisponivel" com o motivo do iFood', canal(s, 'ifood').estado === 'indisponivel' && /suspensa/.test(JSON.stringify(canal(s, 'ifood').no_ifood)), canal(s, 'ifood'));
await simI('POST', '/_sim/loja/bloqueio', { merchantId: MER });
s = await st('&atualizar=1');
check('liberado: aberta de novo', canal(s, 'ifood').estado === 'aberta');

console.log('\n# 9. Validacoes e permissoes');
const v = async (corpo) => (await api('POST', '/status-loja/pausar', { location_id: L.Lanchonete, ...corpo }, A)).s;
check('sem canal -> 400', (await v({ canais: [], minutos: 30 })) === 400);
check('canal invalido -> 400', (await v({ canais: ['rappi'], minutos: 30 })) === 400);
check('canal nao ligado no estabelecimento -> 400', (await api('POST', '/status-loja/pausar', { location_id: L.Distribuidora, canais: ['ifood'], minutos: 30 }, A)).s === 400);
check('menos de 5 minutos -> 400', (await v({ canais: ['site'], minutos: 2 })) === 400);
check('mais de 7 dias -> 400', (await v({ canais: ['site'], minutos: 8 * 24 * 60 })) === 400);
check('sem tempo -> 400', (await v({ canais: ['site'] })) === 400);
check('horario no passado -> 400', (await v({ canais: ['site'], ate: new Date(Date.now() - 60e3).toISOString() })) === 400);
check('estabelecimento de outra empresa/inexistente -> 404', (await api('GET', `/status-loja?location_id=${crypto.randomUUID()}`, null, A)).s === 404);
const suf = crypto.randomBytes(3).toString('hex');
const senha = crypto.randomBytes(9).toString('base64url') + 'A1!';
await api('POST', '/users', { nome: 'Estoque Status', email: `est.status.${suf}@girostock.local`, senha, perfil: 'Estoque' }, A);
const EST = (await api('POST', '/auth/login', { email: `est.status.${suf}@girostock.local`, senha })).j.token;
check('perfil sem Pedidos nem Loja virtual -> 403', !!EST && (await api('GET', `/status-loja?location_id=${L.Lanchonete}`, null, EST)).s === 403);
await api('POST', '/users', { nome: 'Gerente Distrib', email: `ger.status.${suf}@girostock.local`, senha, perfil: 'Gerente', location_id: L.Distribuidora }, A);
const GER = (await api('POST', '/auth/login', { email: `ger.status.${suf}@girostock.local`, senha })).j.token;
check('gerente de outro estabelecimento nao pausa a Lanchonete -> 403', !!GER && (await api('POST', '/status-loja/pausar', { location_id: L.Lanchonete, canais: ['site'], minutos: 30 }, GER)).s === 403);
check('gerente com Pedidos ve o proprio estabelecimento', (await api('GET', `/status-loja?location_id=${L.Distribuidora}`, null, GER)).s === 200);

console.log(`\n${pass} ok, ${fail} falha(s)`);
await prod.end();
process.exit(fail ? 1 : 0);
