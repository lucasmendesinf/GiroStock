// Teste ponta a ponta: importar o cardapio que ja esta montado no iFood (contra o SIMULADOR, scripts/ifood-simulador.mjs).
//
// Uso (banco de DESENVOLVIMENTO recem-criado: npm run migrate && npm run seed):
//   1) npm run ifood:simulador                       (porta 4999)
//   2) API com IFOOD_API_URL=http://localhost:4999 IFOOD_CLIENT_ID=sim IFOOD_CLIENT_SECRET=sim IFOOD_POLLING_SEGUNDOS=2
//      IFOOD_TESTE_CLIENT_ID=sim-teste IFOOD_TESTE_CLIENT_SECRET=sim-teste
//   3) API_URL=http://localhost:3000 npm run test:e2e:ifood-importar
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenDoMasterComDoisFatores } from './e2e-2fa-helper.mjs';
import { createRequire } from 'node:module';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const SIM = process.env.IFOOD_API_URL || 'http://localhost:4999';
const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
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
const sim = (method, rota, body) => api(method, rota, body, null, SIM);
const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function ate(fn, ms = 15000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { const r = await fn(); if (r) return r; await espera(400); }
  return null;
}

// ---------- preparo ----------
const SENHA_MASTER = crypto.randomBytes(9).toString('base64url');
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: 'e2e.ifood.master@girostock.local', MASTER_PASSWORD: SENHA_MASTER, MASTER_NOME: 'E2E iFood Master' } });
const MAS = await tokenDoMasterComDoisFatores(B, 'e2e.ifood.master@girostock.local', SENHA_MASTER);
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
check('login do Master e do administrador do seed', !!MAS && !!A);
const empresa = (await prod.query(`SELECT tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].tenant_id;
// Independente da ordem das suites: o modulo comeca SEM ajuste da empresa (outra suite pode ter deixado ligado).
await prod.query(`UPDATE tenants SET recursos = COALESCE(recursos, '{}'::jsonb) - 'delivery_apps' WHERE id = $1`, [empresa]);
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
const produtos = (await api('GET', '/products', null, A)).j;
const REFRI = produtos.find((p) => p.codigo_interno === 'PRD-0001');
const XB = produtos.find((p) => p.codigo_interno === 'PRD-0002');
const PDVL = (await api('GET', '/terminals', null, A)).j.find((t) => t.nome === 'PDV Lanchonete').id;
await api('POST', '/stock-movements', { product_id: REFRI.id, tipo: 'transferencia', quantidade: 20, location_origem_id: L.Distribuidora, location_destino_id: L.Lanchonete, motivo: 'abastecer e2e ifood' }, A);
await api('POST', '/cash-sessions', { terminal_id: PDVL, valor_inicial: 50 }, A);

console.log('\n# 1. Conexao');
await api('PATCH', `/master/empresas/${empresa}`, { recursos: { delivery_apps: true } }, MAS);
const ini = await api('POST', '/integracoes/ifood/conectar', { location_id: L.Lanchonete }, A);
const portal = await api('GET', `/_sim/autorizar?userCode=${ini.j.codigo}`, null, null, SIM);
const fim = await api('POST', `/integracoes/${ini.j.id}/concluir`, { codigo: portal.j.authorizationCode }, A);
check('iFood conectado na Lanchonete', fim.s === 200 && fim.j.status === 'conectado', fim);
const INTEG = ini.j.id;
const MER = fim.j.merchant_id;

console.log('\n# 2. Cardapio montado no portal do iFood');
const ID_XT = crypto.randomUUID();
const ID_XS = crypto.randomUUID();
const ID_XB = crypto.randomUUID();
const ID_RF = crypto.randomUUID();
const ID_AG = crypto.randomUUID();
const montado = await sim('POST', '/_sim/cardapio/montar', { merchantId: MER, categorias: [
  { name: 'Lanches da Casa', itens: [
    { id: ID_XT, name: 'X-Tudo Especial', description: 'Pão, 2 carnes, bacon, ovo', price: 32.9, externalCode: 'XTUDO-01', imagePath: 'abc/xtudo.png',
      optionGroups: [{ id: 'g-adic', name: 'Adicionais' }], options: [{ id: 'o-bacon', name: 'Bacon extra' }] },
    { id: ID_XS, name: 'X-Salada da Casa', description: 'Com alface e tomate', price: 25, imagePath: 'abc/xsalada.jpg' },
    { id: ID_XB, name: 'X Burguer', price: 19 },
  ] },
  { name: 'Bebidas', itens: [
    { id: ID_RF, name: 'Refri lata', price: 7, externalCode: 'PRD-0001' },
    { id: ID_AG, name: 'Água sem gás', price: 4, status: 'UNAVAILABLE' },
  ] },
] });
check('simulador: cardápio montado (2 categorias, 5 itens)', montado.s === 200);

console.log('\n# 3. Previa');
const pv = await api('GET', `/integracoes/${INTEG}/cardapio/importar`, null, A);
const it = (id) => (pv.j.itens || []).find((x) => x.item_id === id) || {};
check('prévia: 5 itens e 2 categorias', pv.s === 200 && pv.j.itens.length === 5 && pv.j.categorias.length === 2, pv.j);
check('X-Tudo: novo, criar, com preço, descrição, código e foto', it(ID_XT).situacao === 'novo' && it(ID_XT).sugestao === 'criar' && it(ID_XT).preco === 32.9 && it(ID_XT).codigo === 'XTUDO-01' && it(ID_XT).tem_foto && /bacon/.test(it(ID_XT).descricao), it(ID_XT));
check('Refri: mesmo código PDV de um produto -> ligar ao Refrigerante', it(ID_RF).sugestao === 'ligar' && it(ID_RF).produto && it(ID_RF).produto.id === REFRI.id && it(ID_RF).motivo === 'mesmo código PDV', it(ID_RF));
check('X Burguer: mesmo nome (sem hífen não conta) -> novo; Água pausada no iFood', it(ID_XB).situacao === 'novo' && it(ID_AG).pausado_no_ifood === true, [it(ID_XB), it(ID_AG)]);
check('prévia traz a lista de produtos para escolher', Array.isArray(pv.j.produtos) && pv.j.produtos.some((p) => p.id === XB.id));
const caixaEmail = `caixa.imp.${Date.now()}@girostock.local`;
await api('POST', '/users', { nome: 'Caixa Importar', email: caixaEmail, senha: 'Senha123!', perfil: 'Caixa/Operador', location_id: L.Lanchonete }, A);
const C = (await api('POST', '/auth/login', { email: caixaEmail, senha: 'Senha123!' })).j.token;
check('caixa (sem Configurações) não vê nem importa -> 403', (await api('GET', `/integracoes/${INTEG}/cardapio/importar`, null, C)).s === 403
  && (await api('POST', `/integracoes/${INTEG}/cardapio/importar`, { itens: [{ item_id: ID_XT, acao: 'criar' }] }, C)).s === 403);

console.log('\n# 4. Importar');
const imp = await api('POST', `/integracoes/${INTEG}/cardapio/importar`, { itens: [
  { item_id: ID_XT, acao: 'criar' }, { item_id: ID_XS, acao: 'criar' }, { item_id: ID_XB, acao: 'ligar', product_id: XB.id },
  { item_id: ID_RF, acao: 'ligar', product_id: REFRI.id }, { item_id: ID_AG, acao: 'ignorar' }, { item_id: 'nao-existe', acao: 'criar' },
] }, A);
check('importar: 2 criados, 2 ligados, 1 ignorado, 1 erro (item inexistente)', imp.s === 200 && imp.j.criados === 2 && imp.j.ligados === 2 && imp.j.ignorados === 1 && imp.j.erros === 1, imp.j);
const xt = (await prod.query(`SELECT p.*, c.nome AS cat FROM products p JOIN categories c ON c.id = p.categoria_id WHERE p.tenant_id = $1 AND p.nome = 'X-Tudo Especial'`, [empresa])).rows[0];
check('X-Tudo criado: preço 32,90, categoria "Lanches da Casa", código PDV, descrição, unidade UN, código de barras e código interno', xt && Number(xt.preco_venda) === 32.9 && xt.cat === 'Lanches da Casa'
  && xt.codigo_ifood === 'XTUDO-01' && /bacon/.test(xt.descricao) && xt.unidade === 'UN' && /^\d{8,14}$/.test(xt.barcode) && /^PRD-\d+$/.test(xt.codigo_interno), xt);
check('X-Tudo: foto do iFood salva no produto', xt && !!xt.imagem_id && (await prod.query(`SELECT mime FROM lv_imagens WHERE id = $1`, [xt.imagem_id])).rows[0].mime === 'image/png');
check('X-Tudo entra com "Vender no iFood" desligado (sem ficha/estoque não pausa no iFood)', xt && xt.vende_ifood === false);
const xs = (await prod.query(`SELECT * FROM products WHERE tenant_id = $1 AND nome = 'X-Salada da Casa'`, [empresa])).rows[0];
check('X-Salada criado sem foto (foto do iFood indisponível não impede) e sem código PDV', xs && !xs.imagem_id && !xs.codigo_ifood, xs);
check('categoria "Lanches da Casa" criada uma vez só', Number((await prod.query(`SELECT COUNT(*) FROM categories WHERE tenant_id = $1 AND nome = 'Lanches da Casa'`, [empresa])).rows[0].count) === 1);
const vinc = (await prod.query(`SELECT product_id, item_id::text, codigo FROM ifood_cardapio WHERE integracao_id = $1 AND enviado_em IS NOT NULL`, [INTEG])).rows;
check('vínculos do cardápio gravados com o MESMO id do item no iFood', vinc.length === 4 && vinc.some((v) => v.product_id === xt.id && v.item_id === ID_XT) && vinc.some((v) => v.product_id === XB.id && v.item_id === ID_XB), vinc);
check('X-Burguer ligado: não muda o código do produto (item do iFood não tinha)', !(await prod.query(`SELECT codigo_ifood FROM products WHERE id = $1`, [XB.id])).rows[0].codigo_ifood);
const pv2 = (await api('GET', `/integracoes/${INTEG}/cardapio/importar`, null, A)).j;
check('prévia de novo: os 4 aparecem "já ligado"; a água continua nova', pv2.itens.filter((x) => x.situacao === 'ja_ligado').length === 4 && pv2.itens.find((x) => x.item_id === ID_AG).situacao === 'novo', pv2.itens.map((x) => x.situacao));
const dup = await api('POST', `/integracoes/${INTEG}/cardapio/importar`, { itens: [{ item_id: ID_XT, acao: 'criar' }] }, A);
check('criar de novo o X-Tudo: recusa (já existe com o código) e não duplica', dup.s === 200 && dup.j.erros === 1 && /ligar/.test(dup.j.itens[0].erro)
  && Number((await prod.query(`SELECT COUNT(*) FROM products WHERE tenant_id = $1 AND codigo_ifood = 'XTUDO-01'`, [empresa])).rows[0].count) === 1, dup.j);
check('lista vazia -> 400', (await api('POST', `/integracoes/${INTEG}/cardapio/importar`, { itens: [] }, A)).s === 400);

console.log('\n# 5. Pedidos entram sozinhos');
const pedidoDoIfood = (id) => ate(async () => (await prod.query(`SELECT situacao, order_id FROM pedidos_externos WHERE externo_id = $1 AND order_id IS NOT NULL`, [id])).rows[0]);
const itensDoPedido = async (orderId) => (await prod.query(`SELECT product_id FROM order_items WHERE order_id = $1`, [orderId])).rows.map((r) => r.product_id);
const p1 = await sim('POST', '/_sim/pedidos', { itens: [{ nome: 'X-Tudo Especial', codigo: 'XTUDO-01', idCatalogo: ID_XT, quantidade: 1, preco: 32.9 }] });
const d1 = await pedidoDoIfood(p1.j.id);
check('pedido com o X-Tudo (código PDV) entra ligado ao produto importado', !!d1 && (await itensDoPedido(d1.order_id)).includes(xt.id), d1);
const p2 = await sim('POST', '/_sim/pedidos', { itens: [{ nome: 'X-Salada da Casa', idCatalogo: ID_XS, quantidade: 1, preco: 25 }, { nome: 'X Burguer', idCatalogo: ID_XB, quantidade: 1, preco: 19 }] });
const d2 = await pedidoDoIfood(p2.j.id);
const prods2 = d2 ? await itensDoPedido(d2.order_id) : [];
check('itens sem código (X-Salada e X Burguer) entram pelo id do item do iFood', !!d2 && prods2.includes(xs.id) && prods2.includes(XB.id), d2);

console.log('\n# 6. Manutencao pelo GiroStock: atualiza o MESMO item no iFood');
const simItens = async () => ((await sim('GET', '/_sim/cardapio')).j[MER] || { itens: {} }).itens;
await api('PUT', `/products/${xt.id}`, { preco_venda: 34.5 }, A);
const env = await api('POST', `/integracoes/${INTEG}/cardapio/enviar`, { product_ids: [xt.id, xs.id] }, A);
const si = await simItens();
check('enviar X-Tudo e X-Salada: ok', env.s === 200 && env.j.enviados === 2 && env.j.erros === 0, env.j);
check('X-Tudo no iFood: mesmo item, preço novo 34,50', si['XTUDO-01'] && si['XTUDO-01'].itemId === ID_XT && si['XTUDO-01'].preco === 34.5, si['XTUDO-01']);
check('X-Tudo no iFood: complementos (Adicionais / Bacon extra) continuam lá', si['XTUDO-01'] && si['XTUDO-01'].optionGroups.length === 1 && si['XTUDO-01'].options.length === 1, si['XTUDO-01']);
const xsNo = Object.entries(si).find(([, v]) => v.itemId === ID_XS);
check('X-Salada no iFood: mesmo item, agora com o código PDV do GiroStock', xsNo && xsNo[0] === xs.codigo_interno.toUpperCase(), xsNo);
check('nenhum item duplicado no iFood (continuam 5)', Object.keys(si).length === 5, Object.keys(si));

await prod.end();
console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
