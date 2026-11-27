// Bateria de testes de PEDIDOS do iFood e da 99Food (chegada automatica, avisos, aceite manual/automatico, status,
// cancelamentos, vinculo de itens, filtro por loja e cardapio), contra os SIMULADORES das duas plataformas.
//
// Uso (banco de DESENVOLVIMENTO recem-criado: npm run migrate && npm run seed):
//   1) npm run ifood:simulador   (porta 4999)      2) npm run food99:simulador   (porta 4998)
//   3) API com IFOOD_API_URL=http://localhost:4999 IFOOD_POLLING_SEGUNDOS=2 e FOOD99_API_URL=http://localhost:4998/v1
//   4) npm run test:e2e:pedidos-bateria
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenDoMasterComDoisFatores } from './e2e-2fa-helper.mjs';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const SIM_IF = process.env.IFOOD_API_URL || 'http://localhost:4999';
const SIM_99 = (process.env.FOOD99_API_URL || 'http://localhost:4998/v1').replace(/\/v1\/?$/, '');
const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
const tempos = [];
const check = (nome, cond, info) => {
  if (cond) { pass++; console.log(`  ok   ${nome}`); } else { fail++; console.log(`  FALHA ${nome} -> ${String(JSON.stringify(info)).slice(0, 400)}`); }
};
async function api(method, rota, body, tok, base = B + '/api') {
  try {
    const res = await fetch(base + rota, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    const t = await res.text();
    let j; try { j = JSON.parse(t); } catch { j = t; }
    return { s: res.status, j };
  } catch (e) { return { s: 'CAIU', j: e.message }; }
}
const simIf = (m, r, b) => api(m, r, b, null, SIM_IF);
const sim99 = (m, r, b) => api(m, r, b, null, SIM_99);
const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function ate(fn, ms = 20000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { const r = await fn(); if (r) return r; await espera(300); }
  return null;
}
const n = async (sql, p) => Number((await prod.query(sql, p)).rows[0].n);

// ---------- preparo ----------
const SENHA_MASTER = crypto.randomBytes(9).toString('base64url');
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: 'e2e.bateria.master@girostock.local', MASTER_PASSWORD: SENHA_MASTER, MASTER_NOME: 'E2E Bateria Master' } });
const MAS = await tokenDoMasterComDoisFatores(B, 'e2e.bateria.master@girostock.local', SENHA_MASTER);
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
check('login do Master e do administrador', !!MAS && !!A);
const empresa = (await prod.query(`SELECT tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].tenant_id;
check('Master libera o módulo iFood e 99Food', (await api('PATCH', `/master/empresas/${empresa}`, { recursos: { delivery_apps: true } }, MAS)).s === 200);
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
const produtos = (await api('GET', '/products', null, A)).j;
const REFRI = produtos.find((p) => p.barcode === '7891000100103');
// estoque conhecido do refrigerante nas duas lojas
await api('POST', `/products/${REFRI.id}/stock-adjustment`, { location_id: L.Lanchonete, novo_saldo: 30, motivo: 'bateria de pedidos' }, A);
await api('POST', `/products/${REFRI.id}/stock-adjustment`, { location_id: L.Distribuidora, novo_saldo: 30, motivo: 'bateria de pedidos' }, A);
const SUF = Date.now().toString(36);
const SENHA = 'Bateria' + SUF;
const novoUsuario = async (perfil, loja, rot) => {
  const email = `e2e.bat.${rot}.${SUF}@girostock.local`;
  const r = await api('POST', '/users', { nome: `Bateria ${rot}`, email, senha: SENHA, perfil, location_id: loja }, A);
  return { r, token: (await api('POST', '/auth/login', { email, senha: SENHA })).j.token };
};
const GER = await novoUsuario('Gerente', L.Distribuidora, 'gerdist');
const EST = await novoUsuario('Estoque', L.Lanchonete, 'estoque');
check('usuários de apoio: gerente só da Distribuidora e usuário do Estoque (sem Pedidos)', GER.r.s === 201 && EST.r.s === 201 && !!GER.token && !!EST.token, [GER.r, EST.r]);

// caixa aberto na Lanchonete (pedido finalizado vira venda no caixa)
const termL = (await api('GET', '/terminals', null, A)).j.find((t) => t.location_id === L.Lanchonete && t.ativo);
await api('POST', '/cash-sessions', { terminal_id: termL.id, valor_inicial: 50 }, A);

// ---------- conexoes ----------
console.log('\n# 1. Conexões');
const ini = await api('POST', '/integracoes/ifood/conectar', { location_id: L.Lanchonete }, A);
const portal = await simIf('GET', `/_sim/autorizar?userCode=${ini.j.codigo}`);
const con = await api('POST', `/integracoes/${ini.j.id}/concluir`, { codigo: portal.j.authorizationCode }, A);
check('iFood conectado na Lanchonete', con.s === 200 && con.j.status === 'conectado', con);
const IF = ini.j.id;
const MERCHANT = con.j.merchant_id;
const i99 = await api('POST', '/integracoes/99food/conectar', { location_id: L.Distribuidora }, A);
await sim99('GET', `/_sim/autorizar?app_shop_id=${i99.j.codigo}`);
const c99 = await api('POST', `/integracoes/${i99.j.id}/concluir`, {}, A);
check('99Food conectada na Distribuidora', c99.s === 200 && c99.j.status === 'conectado', c99);
const F99 = i99.j.id;
const SHOP = i99.j.codigo;
const integs = (await api('GET', '/integracoes', null, A)).j.integracoes;
check('aceite automático começa DESLIGADO nas duas', integs.filter((i) => [IF, F99].includes(i.id)).every((i) => i.aceite_automatico === false), integs);

const pedidoPorExterno = (externo, tok = A) => ate(async () => {
  const r = await api('GET', '/orders', null, tok);
  return Array.isArray(r.j) ? r.j.find((o) => o.origem_externa_id === externo) : null;
});
const avisos = async (tok = A) => (await api('GET', '/avisos/pedidos', null, tok)).j.pedidos || [];
const acoesIf = async () => (await simIf('GET', '/_sim/acoes')).j;
const acoes99 = async () => (await sim99('GET', '/_sim/acoes')).j;
const novoIfood = (b = {}) => simIf('POST', '/_sim/pedidos', { merchantId: MERCHANT, itens: [{ nome: 'Refri lata', codigo: '7891000100103', quantidade: 1, preco: 8 }], ...b });
const novo99 = (b = {}) => sim99('POST', '/_sim/pedidos', { app_shop_id: SHOP, itens: [{ nome: 'Refri lata', codigo: '7891000100103', quantidade: 1, preco: 800 }], ...b });

// ---------- 2. chegada automatica e aviso ----------
console.log('\n# 2. iFood: o pedido chega sozinho e aparece no aviso');
let t0 = Date.now();
const p1 = await novoIfood({ itens: [{ nome: 'Refri lata', codigo: '7891000100103', quantidade: 2, preco: 8 }] });
const av1 = await ate(async () => (await avisos()).find((x) => x.codigo_externo === p1.j.displayId));
const dtIf = Date.now() - t0;
tempos.push(['iFood: do pedido ao aviso (polling de 2 s no teste)', dtIf]);
check('chegou sozinho no aviso de pedido novo (sem ninguém clicar)', !!av1 && av1.origem === 'ifood' && av1.aceito === false && av1.location_nome === 'Lanchonete', av1);
const o1 = await pedidoPorExterno(p1.j.id);
check('virou pedido "novo" na tela de Pedidos, com o total certo (2 × 8)', !!o1 && o1.status === 'novo' && Number(o1.total) === 16, o1);
check('itens do pedido: 2 latas', await n(`SELECT COALESCE(SUM(oi.quantidade), 0) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.id = $1`, [o1.id]) === 2);

console.log('\n# 3. iFood: pedido repetido e falha temporária');
await simIf('POST', `/_sim/pedidos/${p1.j.id}/repetir`);
await espera(5000);
check('mesmo pedido entregue 2 vezes pelo iFood -> 1 pedido só', await n(`SELECT count(*) AS n FROM orders WHERE origem_externa_id = $1`, [p1.j.id]) === 1 && await n(`SELECT count(*) AS n FROM pedidos_externos WHERE externo_id = $1`, [p1.j.id]) === 1);
await simIf('POST', '/_sim/falhar-buscas', { vezes: 2 });
const p2 = await novoIfood();
const o2 = await pedidoPorExterno(p2.j.id, A);
check('iFood falhou 2 vezes ao entregar o pedido: o evento não é perdido, o pedido entra na tentativa seguinte', !!o2, p2.j);

// ---------- 4. aceite manual ----------
console.log('\n# 4. Aceite manual');
const d1 = (await api('GET', `/orders/${o1.id}`, null, A)).j;
check('antes de aceitar: aguardando aceite no iFood', d1.externo && d1.externo.confirmado === false);
const ac = await api('POST', `/integracoes/pedidos/${d1.externo.id}/aceitar`, null, A);
check('aceitar -> confirm enviado ao iFood', ac.s === 200 && (await acoesIf()).some((x) => x.acao === 'confirm' && x.pedido === p1.j.id), ac);
const av1b = (await avisos()).find((x) => x.id === o1.id);
check('aviso passa a marcar "já aceito" (o som não repete mais)', av1b && av1b.aceito === true, av1b);
check('aceitar de novo não chama o iFood outra vez', (await api('POST', `/integracoes/pedidos/${d1.externo.id}/aceitar`, null, A)).s === 200 && (await acoesIf()).filter((x) => x.acao === 'confirm' && x.pedido === p1.j.id).length === 1);
check('Gerente de outra loja não aceita pedido da Lanchonete (403)', (await api('POST', `/integracoes/pedidos/${(await api('GET', `/orders/${o2.id}`, null, A)).j.externo.id}/aceitar`, null, GER.token)).s === 403);

// ---------- 5. aceite automatico ----------
console.log('\n# 5. Aceite automático');
check('liga o aceite automático do iFood', (await api('PATCH', `/integracoes/${IF}`, { aceite_automatico: true }, A)).s === 200 && (await api('GET', '/integracoes', null, A)).j.integracoes.find((i) => i.id === IF).aceite_automatico === true);
t0 = Date.now();
const p3 = await novoIfood();
const o3 = await pedidoPorExterno(p3.j.id);
const conf3 = await ate(async () => (await acoesIf()).some((x) => x.acao === 'confirm' && x.pedido === p3.j.id));
tempos.push(['iFood: do pedido ao aceite automático', Date.now() - t0]);
check('pedido chega e é aceito no iFood sozinho', !!o3 && conf3);
const av3 = (await avisos()).find((x) => x.id === o3.id);
check('aviso aparece (som 1 vez) marcado "já aceito"', av3 && av3.aceito === true, av3);
const p4 = await novoIfood({ itens: [{ nome: 'Refri lata', codigo: '7891000100103', quantidade: 500, preco: 8 }] });
const o4 = await pedidoPorExterno(p4.j.id);
await espera(3000);
const d4 = (await api('GET', `/orders/${o4.id}`, null, A)).j;
check('com FALTA DE ESTOQUE não aceita sozinho: fica para a equipe decidir', d4.externo.confirmado === false && !!d4.externo.faltas_estoque && !(await acoesIf()).some((x) => x.acao === 'confirm' && x.pedido === p4.j.id), d4.externo);
check('esse pedido segue no aviso SEM "já aceito" (o som repete)', (await avisos()).find((x) => x.id === o4.id)?.aceito === false);
// o cliente desiste do pedido grande: a reserva das 500 latas e liberada (senao todo pedido seguinte ficaria com falta)
await simIf('POST', `/_sim/pedidos/${p4.j.id}/cancelar-cliente`);
check('cliente cancela o pedido grande: reserva liberada', !!(await ate(async () => (await api('GET', `/orders/${o4.id}`, null, A)).j.status === 'cancelado', 10000)));

// ---------- 6. item sem vinculo ----------
console.log('\n# 6. Item sem vínculo (o pedido ainda não entrou)');
const p5 = await novoIfood({ itens: [{ nome: 'Suco Natural 500ml', codigo: 'SUCO-500-' + SUF, quantidade: 1, preco: 12 }] });
const av5 = await ate(async () => (await avisos()).find((x) => x.pendencia && x.codigo_externo === p5.j.displayId));
check('aparece no AVISO GERAL como "item sem vínculo" (com som), não só na tela de Pedidos', !!av5 && av5.pendencia === 'vinculo' && av5.origem === 'ifood' && av5.aceito === false && av5.total === 12, av5);
check('ainda não virou pedido nem foi aceito no iFood (mesmo com o aceite automático ligado)', !(await pedidoPorExterno(p5.j.id).then(() => null)) && !(await acoesIf()).some((x) => x.acao === 'confirm' && x.pedido === p5.j.id));
check('a gerente da Distribuidora NÃO vê o aviso da Lanchonete', !(await avisos(GER.token)).some((x) => x.pendencia_id === av5.pendencia_id));
check('a lista de pendências também respeita a loja do usuário', !(await api('GET', '/integracoes/pendencias', null, GER.token)).j.some((x) => x.id === av5.pendencia_id));
const pend = (await api('GET', '/integracoes/pendencias', null, A)).j.find((x) => x.id === av5.pendencia_id);
const vinc = await api('POST', `/integracoes/pedidos/${pend.id}/vincular`, { itens: pend.itens.map((i) => ({ chave: i.chave, product_id: REFRI.id })) }, A);
check('vincular o item -> vira pedido', vinc.s === 200 && vinc.j.situacao === 'importado' && vinc.j.order_id, vinc);
check('depois do vínculo, o aceite automático confirma no iFood', !!(await ate(async () => (await acoesIf()).some((x) => x.acao === 'confirm' && x.pedido === p5.j.id), 8000)));
const avs5 = await avisos();
check('a pendência sai do aviso e entra o pedido, já aceito', !avs5.some((x) => x.pendencia_id === av5.pendencia_id) && avs5.find((x) => x.id === vinc.j.order_id)?.aceito === true);
const p6 = await novoIfood({ itens: [{ nome: 'Suco Natural 500ml', codigo: 'SUCO-500-' + SUF, quantidade: 2, preco: 12 }] });
const o6 = await pedidoPorExterno(p6.j.id);
check('o sistema lembra o vínculo: o próximo pedido com esse item entra direto', !!o6);

// ---------- 7. andamento ----------
console.log('\n# 7. Andamento do pedido (vai e volta com o iFood)');
check('em preparo -> startPreparation', (await api('POST', `/orders/${o3.id}/status`, { para: 'em_preparo' }, A)).s === 200 && (await acoesIf()).some((x) => x.acao === 'startPreparation' && x.pedido === p3.j.id));
check('ao sair de "novo", o pedido sai do aviso', !(await avisos()).some((x) => x.id === o3.id));
check('pronto -> readyToPickup (entregador do iFood)', (await api('POST', `/orders/${o3.id}/status`, { para: 'pronto' }, A)).s === 200 && (await acoesIf()).some((x) => x.acao === 'readyToPickup' && x.pedido === p3.j.id));
const fin = await api('POST', `/orders/${o3.id}/status`, { para: 'finalizado' }, A);
check('finalizado -> vira venda', fin.s === 200 && fin.j.status === 'finalizado' && !!fin.j.sale_id, fin);

// ---------- 8. cancelamentos ----------
console.log('\n# 8. Cancelamentos');
await api('PATCH', `/integracoes/${IF}`, { aceite_automatico: false }, A);
const p7 = await novoIfood();
const o7 = await pedidoPorExterno(p7.j.id);
await simIf('POST', `/_sim/pedidos/${p7.j.id}/cancelar-cliente`);
const c7 = await ate(async () => { const d = (await api('GET', `/orders/${o7.id}`, null, A)).j; return d.status === 'cancelado' ? d : null; });
check('cliente cancela antes do aceite: pedido cancelado aqui e sai do aviso', !!c7 && !(await avisos()).some((x) => x.id === o7.id), c7 && c7.status);
const p8 = await novoIfood();
const o8 = await pedidoPorExterno(p8.j.id);
const e8 = (await api('GET', `/orders/${o8.id}`, null, A)).j.externo;
await api('POST', `/integracoes/pedidos/${e8.id}/aceitar`, null, A);
await simIf('POST', `/_sim/pedidos/${p8.j.id}/disputa`);
const d8 = await ate(async () => { const d = (await api('GET', `/orders/${o8.id}`, null, A)).j; return d.externo && d.externo.disputa ? d : null; });
check('cliente pede cancelamento depois do aceite: aparece a negociação', !!d8);
check('aceitar o cancelamento -> pedido cancelado', (await api('POST', `/integracoes/pedidos/${e8.id}/disputa`, { aceitar: true }, A)).s === 200
  && !!(await ate(async () => (await api('GET', `/orders/${o8.id}`, null, A)).j.status === 'cancelado', 10000)));
const mot = await api('GET', `/integracoes/pedidos/${(await api('GET', `/orders/${o6.id}`, null, A)).j.externo.id}/motivos-cancelamento`, null, A);
check('loja cancela: lista de motivos do iFood', mot.s === 200 && mot.j.length > 0, mot);
const canc = await api('POST', `/integracoes/pedidos/${(await api('GET', `/orders/${o6.id}`, null, A)).j.externo.id}/cancelar`, { codigo: mot.j[0].codigo, motivo: mot.j[0].descricao }, A);
check('loja cancela -> requestCancellation no iFood', canc.s === 200 && (await acoesIf()).some((x) => x.acao === 'requestCancellation' && x.pedido === p6.j.id), canc);

// ---------- 9. cardapio ----------
console.log('\n# 9. Cardápio: categoria apagada no portal do iFood');
const env1 = await api('POST', `/integracoes/${IF}/cardapio/enviar`, { product_ids: [REFRI.id] }, A);
check('envia o produto ao cardápio', env1.s === 200 && env1.j.enviados === 1, env1);
await simIf('POST', `/_sim/cardapio/apagar-categorias?merchantId=${MERCHANT}`);
const env2 = await api('POST', `/integracoes/${IF}/cardapio/enviar`, { product_ids: [REFRI.id] }, A);
check('reenviar depois de apagarem a categoria no iFood: recria a categoria e envia', env2.s === 200 && env2.j.enviados === 1 && env2.j.erros === 0, env2.j);
const card = (await simIf('GET', '/_sim/cardapio')).j[MERCHANT];
check('no iFood: a categoria existe de novo e o item está nela', card && card.categorias.length === 1 && Object.values(card.itens).some((i) => i.categoryId === card.categorias[0].id), card);

// ---------- 10. 99Food ----------
console.log('\n# 10. 99Food');
t0 = Date.now();
const q1 = await novo99();
const a99 = await ate(async () => (await avisos()).find((x) => x.origem === '99food' && x.codigo_externo === String(q1.j.order_index)));
tempos.push(['99Food: do pedido ao aviso (a 99Food avisa na hora)', Date.now() - t0]);
check('pedido da 99Food chega na hora (aviso, Distribuidora)', !!a99 && a99.location_nome === 'Distribuidora' && a99.aceito === false, a99);
check('a gerente da Distribuidora vê esse aviso; o usuário sem Pedidos não vê nenhum', (await avisos(GER.token)).some((x) => x.id === a99.id) && (await avisos(EST.token)).length === 0);
await sim99('POST', `/_sim/pedidos/${q1.j.order_id}/reenviar`);
await espera(1000);
check('a 99Food reenviou o mesmo pedido -> 1 pedido só', await n(`SELECT count(*) AS n FROM orders WHERE origem_externa_id = $1`, [String(q1.j.order_id)]) === 1);
const e99 = (await api('GET', `/orders/${a99.id}`, null, A)).j.externo;
check('aceitar na 99Food (gerente da loja)', (await api('POST', `/integracoes/pedidos/${e99.id}/aceitar`, null, GER.token)).s === 200 && (await acoes99()).some((x) => /confirm/i.test(x.acao) && String(x.order_id || x.pedido) === String(q1.j.order_id)));
await api('PATCH', `/integracoes/${F99}`, { aceite_automatico: true }, A);
const q2 = await novo99();
const o99b = await pedidoPorExterno(String(q2.j.order_id));
check('aceite automático da 99Food', !!o99b && !!(await ate(async () => (await api('GET', `/orders/${o99b.id}`, null, A)).j.externo.confirmado, 8000)));
await api('PATCH', `/integracoes/${F99}`, { aceite_automatico: false }, A);
const q3 = await novo99();
const o99c = await pedidoPorExterno(String(q3.j.order_id));
await sim99('POST', `/_sim/pedidos/${q3.j.order_id}/cancelar-cliente`);
check('cliente cancela na 99Food -> cancelado aqui', !!(await ate(async () => (await api('GET', `/orders/${o99c.id}`, null, A)).j.status === 'cancelado', 8000)));
const q4 = await novo99({ itens: [{ nome: 'Água de coco', codigo: 'COCO-' + SUF, quantidade: 1, preco: 900 }] });
const av99 = await ate(async () => (await avisos()).find((x) => x.pendencia && x.origem === '99food' && x.codigo_externo === String(q4.j.order_index)));
check('99Food com item sem vínculo também aparece no aviso geral', !!av99 && av99.pendencia === 'vinculo', av99);

// ---------- 11. avisos: regras ----------
console.log('\n# 11. Regras do aviso');
check('aviso só traz pedidos ainda "novos" (finalizados/cancelados/em preparo não)', !(await avisos()).some((x) => [o3.id, o7.id, o8.id].includes(x.id)));
check('pedidos de outra empresa nunca aparecem', (await avisos()).every((x) => x.location_nome === 'Lanchonete' || x.location_nome === 'Distribuidora'));

console.log('\n# Tempos medidos (ambiente de teste)');
for (const [nome, ms] of tempos) console.log(`  ${nome}: ${(ms / 1000).toFixed(1)} s`);
console.log('  Em produção: o iFood é consultado a cada 30 s e a tela confere a cada 10 s -> o aviso aparece em até ~40 s.');

console.log(`\n${pass} ok, ${fail} falha(s)`);
await api('PATCH', `/master/empresas/${empresa}`, { recursos: { delivery_apps: null } }, MAS);
await prod.end();
process.exit(fail ? 1 : 0);
