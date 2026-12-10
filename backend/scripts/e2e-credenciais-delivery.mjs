// Teste ponta a ponta do cadastro dos apps de delivery (Master > Configuracoes), por ambiente.
//
// Uso (banco de DESENVOLVIMENTO recem-criado: npm run migrate && npm run seed):
//   1) npm run ifood:simulador e npm run food99:simulador
//   2) API com IFOOD_API_URL=http://localhost:4999 FOOD99_API_URL=http://localhost:4998/v1 e as credenciais de PRODUCAO
//      "sim" nas variaveis (IFOOD_CLIENT_ID/SECRET), sem as de teste e sem as da 99Food
//   3) API_URL=http://localhost:3000 node scripts/e2e-credenciais-delivery.mjs
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenDoMasterComDoisFatores } from './e2e-2fa-helper.mjs';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const SIM = (process.env.IFOOD_API_URL || 'http://localhost:4999').replace(/\/+$/, '');
const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
const check = (nome, cond, info) => {
  if (cond) { pass++; console.log(`  ok   ${nome}`); } else { fail++; console.log(`  FALHA ${nome} -> ${String(JSON.stringify(info)).slice(0, 400)}`); }
};
async function api(method, rota, body, tok, base = B + '/api', headers = {}) {
  const res = await fetch(base + rota, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...headers }, body: body === undefined || body === null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)), signal: AbortSignal.timeout(30000) });
  const t = await res.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: res.status, j };
}

const SENHA = crypto.randomBytes(9).toString('base64url');
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: 'e2e.cred.master@girostock.local', MASTER_PASSWORD: SENHA, MASTER_NOME: 'E2E Credenciais' } });
const MAS = await tokenDoMasterComDoisFatores(B, 'e2e.cred.master@girostock.local', SENHA);
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
const empresa = (await prod.query(`SELECT tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].tenant_id;
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
await api('PATCH', `/master/empresas/${empresa}`, { recursos: { delivery_apps: true } }, MAS);
const slot = (r, s) => r.j.slots.find((x) => x.slot === s);

console.log('\n# 1. Acesso e estado inicial');
check('administrador da empresa nao le as credenciais (403)', (await api('GET', '/master/config/delivery', null, A)).s === 403);
check('administrador da empresa nao grava (403)', (await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'xpto', client_secret: 'xpto' }, A)).s === 403);
check('sem login -> 401', (await api('GET', '/master/config/delivery')).s === 401);
const r0 = await api('GET', '/master/config/delivery', null, MAS);
check('producao do iFood vem da variavel de ambiente; os outros vazios', r0.s === 200 && slot(r0, 'ifood_producao').origem === 'servidor' && !slot(r0, 'ifood_teste').configurado && !slot(r0, '99food_producao').configurado && !slot(r0, '99food_teste').configurado, r0);

console.log('\n# 2. Validacao e gravacao');
check('slot desconhecido -> 404', (await api('PUT', '/master/config/delivery/outro', { client_id: 'abc', client_secret: 'abc' }, MAS)).s === 404);
check('slot __proto__ -> 404', (await api('PUT', '/master/config/delivery/__proto__', { client_id: 'abc', client_secret: 'abc' }, MAS)).s === 404);
check('Client ID com espaco -> 400', (await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'a b c', client_secret: 'abc' }, MAS)).s === 400);
check('sem o segredo -> 400', (await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'sim-painel' }, MAS)).s === 400);
const SEG = 'segredo-' + crypto.randomBytes(8).toString('hex');
const g = await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'sim-painel', client_secret: SEG }, MAS);
check('grava o app de teste do iFood', g.s === 200 && slot(g, 'ifood_teste').origem === 'painel' && slot(g, 'ifood_teste').client_id === 'sim-painel', g);
check('a resposta nao traz o segredo', !JSON.stringify(g.j).includes(SEG) && !JSON.stringify((await api('GET', '/master/config/delivery', null, MAS)).j).includes(SEG));
const bruto = JSON.stringify((await prod.query(`SELECT valor FROM config_global WHERE chave = 'delivery_credenciais'`)).rows[0].valor);
check('no banco o segredo fica cifrado', !bruto.includes(SEG) && bruto.includes('segredo_cript'));
const aud = (await prod.query(`SELECT acao, detalhes FROM audit_logs WHERE acao LIKE 'master_config_delivery%'`)).rows;
check('a gravacao entra na auditoria, sem o segredo', aud.length > 0 && !JSON.stringify(aud).includes(SEG), aud);
check('mesmo Client ID sem segredo: mantem o salvo', (await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'sim-painel' }, MAS)).s === 200);
check('Client ID novo sem segredo -> 400', (await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'outro-app' }, MAS)).s === 400);

console.log('\n# 3. O GiroStock usa o app cadastrado');
const lista = await api('GET', '/integracoes', null, A);
check('a loja enxerga os dois ambientes do iFood', lista.j.ifood_ambientes.producao === true && lista.j.ifood_ambientes.teste === true, lista.j);
const ini = await api('POST', '/integracoes/ifood/conectar', { location_id: L.Lanchonete, ambiente: 'teste' }, A);
check('conecta no ambiente de teste', ini.s === 201 && ini.j.ambiente === 'teste', ini);
const acoes = (await api('GET', '/_sim/acoes', null, null, SIM)).j;
check('o pedido de codigo usou o Client ID do painel', JSON.stringify(acoes).includes('sim-painel'), acoes);
const g2 = await api('PUT', '/master/config/delivery/ifood_producao', { client_id: 'prod-painel', client_secret: SEG }, MAS);
check('o cadastro do painel passa na frente da variavel de ambiente', slot(g2, 'ifood_producao').origem === 'painel' && slot(g2, 'ifood_producao').client_id === 'prod-painel', g2);
const rm = await api('DELETE', '/master/config/delivery/ifood_producao', null, MAS);
check('remover volta para a variavel de ambiente (e nao apaga o de teste)', slot(rm, 'ifood_producao').origem === 'servidor' && slot(rm, 'ifood_teste').origem === 'painel', rm);

console.log('\n# 3b. App centralizado no teste: conecta sem codigo');
check('centralizado em producao -> 400', (await api('PUT', '/master/config/delivery/ifood_producao', { client_id: 'central-prod', client_secret: SEG, centralizado: true }, MAS)).s === 400);
await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'sim-errado', client_secret: SEG, centralizado: true }, MAS);
const recusa = await api('POST', '/integracoes/ifood/conectar', { location_id: L.Tabacaria, ambiente: 'teste' }, A);
check('app que nao e centralizado: erro claro', recusa.s === 400 && /centralizado/.test(recusa.j.erro || recusa.j.error || JSON.stringify(recusa.j)), recusa);
const gc = await api('PUT', '/master/config/delivery/ifood_teste', { client_id: 'sim-central', client_secret: SEG, centralizado: true }, MAS);
check('grava o app de teste como centralizado', slot(gc, 'ifood_teste').centralizado === true, gc);
const direto = await api('POST', '/integracoes/ifood/conectar', { location_id: L.Tabacaria, ambiente: 'teste' }, A);
check('conecta direto, sem codigo', direto.s === 201 && direto.j.status === 'conectado' && !direto.j.codigo, direto);
const dc = (await prod.query('SELECT status, ambiente, merchant_id, refresh_token_cript FROM integracoes_delivery WHERE id = $1', [direto.j.id])).rows[0];
check('conexao gravada sem refresh token', dc.status === 'conectado' && dc.ambiente === 'teste' && !!dc.merchant_id && !dc.refresh_token_cript, dc);
const pedido = await api('POST', '/_sim/pedidos', { merchantId: dc.merchant_id }, null, SIM);
await prod.query('UPDATE integracoes_delivery SET token_expira_em = now() WHERE id = $1', [direto.j.id]);
const busca = await api('POST', `/integracoes/${direto.j.id}/sincronizar`, null, A);
check('token vencido: pede outro e o pedido de teste entra', busca.s === 200 && busca.j.eventos > 0 && busca.j.falhas === 0, { pedido: pedido.s, busca });
check('renovou por client_credentials', (await api('GET', '/_sim/acoes', null, null, SIM)).j.filter((x) => x.grantType === 'client_credentials' && x.clientId === 'sim-central').length >= 2);
await api('DELETE', `/integracoes/${direto.j.id}`, null, A);

console.log('\n# 4. 99Food por ambiente');
check('sem app da 99Food -> 503', (await api('POST', '/integracoes/99food/conectar', { location_id: L.Lanchonete }, A)).s === 503);
await api('PUT', '/master/config/delivery/99food_teste', { client_id: 'sim', client_secret: 'sim-segredo' }, MAS);
check('pedir producao sem app de producao -> 503', (await api('POST', '/integracoes/99food/conectar', { location_id: L.Lanchonete, ambiente: 'producao' }, A)).s === 503);
const n = await api('POST', '/integracoes/99food/conectar', { location_id: L.Lanchonete }, A);
check('sem escolher, usa o ambiente que tem app (teste)', n.s === 201 && n.j.ambiente === 'teste', n);
const SIM99 = (process.env.FOOD99_API_URL || 'http://localhost:4998/v1').replace(/\/v1\/?$/, '');
await api('GET', `/_sim/autorizar?app_shop_id=${n.j.codigo}`, null, null, SIM99);
const fim = await api('POST', `/integracoes/${n.j.id}/concluir`, {}, A);
check('conclui a conexao com o app do painel', fim.s === 200, fim);
const SEG_PROD = 'segredo-prod-99';
await api('PUT', '/master/config/delivery/99food_producao', { client_id: 'sim-prod', client_secret: SEG_PROD }, MAS);
const corpo = JSON.stringify({ type: 'orderFinish', app_shop_id: n.j.codigo, data: { order_id: 99 } });
const aviso = (segredo) => api('POST', '/webhooks/99food', corpo, null, B + '/api', { 'didi-header-sign': crypto.createHash('md5').update(corpo + segredo).digest('hex') });
check('webhook assinado pelo app do ambiente da loja -> aceito', (await aviso('sim-segredo')).s === 200);
check('webhook assinado pelo app do OUTRO ambiente -> 401', (await aviso(SEG_PROD)).s === 401);
check('webhook com assinatura qualquer -> 401', (await aviso('nada')).s === 401);
const troca = await api('POST', `/integracoes/${n.j.id}/ambiente`, { ambiente: 'producao' }, A);
const linha = (await prod.query('SELECT ambiente, status, access_token_cript FROM integracoes_delivery WHERE id = $1', [n.j.id])).rows[0];
check('trocar o ambiente da 99Food desconecta e apaga o token', troca.s === 200 && linha.ambiente === 'producao' && linha.status === 'desconectado' && !linha.access_token_cript, { troca, linha });
const integracoes = (await api('GET', '/master/config/integracoes', null, MAS)).j.integracoes.filter((i) => ['ifood', '99food'].includes(i.id));
check('quadro de integracoes: uma linha de cada, ambas ok', integracoes.length === 2 && integracoes.every((i) => i.status === 'ok'), integracoes);

console.log(`\n${pass} ok, ${fail} falha(s)`);
await prod.end();
process.exit(fail ? 1 : 0);
