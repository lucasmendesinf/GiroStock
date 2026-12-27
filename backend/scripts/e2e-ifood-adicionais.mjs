// Teste ponta a ponta: importar os ADICIONAIS (grupos de complementos) do cardapio do iFood (contra o SIMULADOR, scripts/ifood-simulador.mjs).
//
// Uso (banco de DESENVOLVIMENTO recem-criado: npm run migrate && npm run seed):
//   1) npm run ifood:simulador                       (porta 4999)
//   2) API com IFOOD_API_URL=http://localhost:4999 IFOOD_CLIENT_ID=sim IFOOD_CLIENT_SECRET=sim IFOOD_POLLING_SEGUNDOS=2
//      IFOOD_TESTE_CLIENT_ID=sim-teste IFOOD_TESTE_CLIENT_SECRET=sim-teste
//   3) API_URL=http://localhost:3000 npm run test:e2e:ifood-adicionais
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
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: 'e2e.ifoodad.master@girostock.local', MASTER_PASSWORD: SENHA_MASTER, MASTER_NOME: 'E2E iFood Master' } });
const MAS = await tokenDoMasterComDoisFatores(B, 'e2e.ifoodad.master@girostock.local', SENHA_MASTER);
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

console.log('\n# 2. Cardapio do iFood com adicionais');
const ID_XT = crypto.randomUUID();
const ID_XS = crypto.randomUUID();
const ID_RF = crypto.randomUUID();
const G_ADIC = crypto.randomUUID();
const G_PONTO = crypto.randomUUID();
const O_BACON = crypto.randomUUID(); const P_BACON = crypto.randomUUID();
const O_OVO = crypto.randomUUID(); const P_OVO = crypto.randomUUID();
const O_CHED = crypto.randomUUID(); const P_CHED = crypto.randomUUID();
const O_AP = crypto.randomUUID(); const P_AP = crypto.randomUUID();
const O_BP = crypto.randomUUID(); const P_BP = crypto.randomUUID();
// formato do catalogo v2: nome da opcao no produto dela; min/max no produto principal
const gAdic = { id: G_ADIC, name: 'Adicionais da Casa', status: 'AVAILABLE', optionGroupType: 'DEFAULT', optionIds: [O_BACON, O_OVO, O_CHED] };
const gPonto = { id: G_PONTO, name: 'Ponto da carne', status: 'AVAILABLE', optionGroupType: 'DEFAULT', optionIds: [O_AP, O_BP] };
const oAdic = [
  { id: O_BACON, status: 'AVAILABLE', index: 0, productId: P_BACON, price: { value: 4.5 } },
  { id: O_OVO, status: 'AVAILABLE', index: 1, productId: P_OVO, price: { value: 2 }, externalCode: 'OVO-AD' },
  { id: O_CHED, status: 'UNAVAILABLE', index: 2, productId: P_CHED, price: { value: 3 } },
];
const pAdic = [{ id: P_BACON, name: 'Bacon extra' }, { id: P_OVO, name: 'Ovo', externalCode: 'OVO-AD' }, { id: P_CHED, name: 'Cheddar' }];
const oPonto = [{ id: O_AP, status: 'AVAILABLE', index: 0, productId: P_AP, price: { value: 0 } }, { id: O_BP, status: 'AVAILABLE', index: 1, productId: P_BP, price: { value: 0 } }];
const pPonto = [{ id: P_AP, name: 'Ao ponto' }, { id: P_BP, name: 'Bem passado' }];
const montado = await sim('POST', '/_sim/cardapio/montar', { merchantId: MER, categorias: [
  { name: 'Lanches Adicionais', itens: [
    { id: ID_XT, name: 'X-Tudo Adicional', description: 'Pão, carne, bacon', price: 30, externalCode: 'XTUDO-AD',
      productOptionGroups: [{ id: G_ADIC, min: 0, max: 3 }, { id: G_PONTO, min: 1, max: 1 }],
      optionGroups: [gAdic, gPonto], options: [...oAdic, ...oPonto], optionProducts: [...pAdic, ...pPonto] },
    { id: ID_XS, name: 'X-Salada Adicional', price: 24, externalCode: 'XSAL-AD',
      productOptionGroups: [{ id: G_ADIC, min: 0, max: 3 }], optionGroups: [gAdic], options: oAdic, optionProducts: pAdic },
  ] },
  { name: 'Bebidas', itens: [{ id: ID_RF, name: 'Refri lata', price: 7, externalCode: 'PRD-0001' }] },
] });
check('simulador: cardápio com 2 grupos de adicionais (um usado em 2 lanches)', montado.s === 200);
// os lanches precisam estar no GiroStock antes (primeira etapa da importacao)
const imp = await api('POST', `/integracoes/${INTEG}/cardapio/importar`, { itens: [{ item_id: ID_XT, acao: 'criar' }] }, A);
check('X-Tudo importado (o X-Salada ainda não)', imp.s === 200 && imp.j.criados === 1, imp.j);
const xt = (await prod.query(`SELECT id FROM products WHERE tenant_id = $1 AND codigo_ifood = 'XTUDO-AD'`, [empresa])).rows[0];

console.log('\n# 3. Previa dos adicionais');
let pv = await api('GET', `/integracoes/${INTEG}/cardapio/adicionais`, null, A);
const gr = (id, j = pv.j) => (j.grupos || []).find((g) => g.grupo_ifood_id === id) || {};
check('prévia: 2 grupos (o grupo usado nos 2 lanches aparece uma vez)', pv.s === 200 && pv.j.grupos.length === 2, pv.j);
check('Adicionais: mínimo 0, máximo 3, 3 opções, nos 2 lanches; novo -> criar', gr(G_ADIC).minimo === 0 && gr(G_ADIC).maximo === 3 && gr(G_ADIC).opcoes.length === 3
  && gr(G_ADIC).itens.length === 2 && gr(G_ADIC).situacao === 'novo' && gr(G_ADIC).sugestao === 'criar', gr(G_ADIC));
const op = (g, id) => gr(g).opcoes.find((o) => o.id === id) || {};
check('opções: nome vem do produto da opção, preço, código PDV e pausado no iFood', op(G_ADIC, O_BACON).nome === 'Bacon extra' && op(G_ADIC, O_BACON).preco === 4.5 && op(G_ADIC, O_BACON).codigo === null
  && op(G_ADIC, O_OVO).codigo === 'OVO-AD' && op(G_ADIC, O_CHED).pausado_no_ifood === true, gr(G_ADIC).opcoes);
check('Ponto da carne: obrigatório (mínimo 1, máximo 1)', gr(G_PONTO).minimo === 1 && gr(G_PONTO).maximo === 1, gr(G_PONTO));
check('lanche ligado aparece com o produto; o não importado aparece sem produto', gr(G_ADIC).itens.find((i) => i.item_id === ID_XT).produto.id === xt.id
  && !gr(G_ADIC).itens.find((i) => i.item_id === ID_XS).produto && pv.j.itens_sem_produto.includes('X-Salada Adicional'), [gr(G_ADIC).itens, pv.j.itens_sem_produto]);
const BACON = pv.j.insumos.find((i) => i.nome === 'Bacon');
check('prévia traz os insumos (módulo Lanchonete) e os produtos', pv.j.lanchonete === true && !!BACON && pv.j.produtos.length > 0, pv.j.insumos);
const caixaEmail = `caixa.adic.${Date.now()}@girostock.local`;
await api('POST', '/users', { nome: 'Caixa Adicionais', email: caixaEmail, senha: 'Senha123!', perfil: 'Caixa/Operador', location_id: L.Lanchonete }, A);
const C = (await api('POST', '/auth/login', { email: caixaEmail, senha: 'Senha123!' })).j.token;
check('caixa (sem Configurações) não vê nem importa adicionais -> 403', (await api('GET', `/integracoes/${INTEG}/cardapio/adicionais`, null, C)).s === 403
  && (await api('POST', `/integracoes/${INTEG}/cardapio/adicionais`, { grupos: [{ grupo_ifood_id: G_ADIC, acao: 'criar' }] }, C)).s === 403);
check('lista vazia -> 400', (await api('POST', `/integracoes/${INTEG}/cardapio/adicionais`, { grupos: [] }, A)).s === 400);

console.log('\n# 4. Importar');
let r = await api('POST', `/integracoes/${INTEG}/cardapio/adicionais`, { grupos: [{ grupo_ifood_id: G_ADIC, acao: 'criar', opcoes: { [O_BACON]: { ingredient_id: BACON.id } } }] }, A);
check('insumo sem quantidade: o grupo não entra (nada gravado)', r.s === 200 && r.j.erros === 1 && /quanto de Bacon/.test(r.j.itens[0].erro)
  && Number((await prod.query(`SELECT COUNT(*) FROM grupos_complementos WHERE tenant_id = $1 AND nome = 'Adicionais da Casa'`, [empresa])).rows[0].count) === 0, r.j);
r = await api('POST', `/integracoes/${INTEG}/cardapio/adicionais`, { codigos_no_ifood: true, grupos: [
  { grupo_ifood_id: G_ADIC, acao: 'criar', opcoes: { [O_BACON]: { ingredient_id: BACON.id, quantidade_insumo: 30 } } },
  { grupo_ifood_id: G_PONTO, acao: 'criar', opcoes: {} },
  { grupo_ifood_id: 'nao-existe', acao: 'criar' },
] }, A);
check('importar: 2 grupos, 5 adicionais, 1 erro (grupo inexistente)', r.s === 200 && r.j.grupos === 2 && r.j.adicionais === 5 && r.j.erros === 1, r.j);
check('códigos novos para as 4 opções sem código, gravados nos 2 lanches do iFood', r.j.codigos_novos === 4 && r.j.itens_ifood_atualizados === 2 && r.j.codigos_falharam.length === 0, r.j);
const comps = (await prod.query(`SELECT c.*, g.nome AS grupo, g.minimo, g.maximo FROM complementos c JOIN grupos_complementos g ON g.id = c.grupo_id
  WHERE c.tenant_id = $1 AND g.nome IN ('Adicionais da Casa', 'Ponto da carne') ORDER BY g.nome, c.ordem`, [empresa])).rows;
const cp = (nome) => comps.find((c) => c.nome === nome) || {};
check('Bacon extra: R$ 4,50, baixa 30 g de Bacon, código ADC-', Number(cp('Bacon extra').preco) === 4.5 && cp('Bacon extra').ingredient_id === BACON.id && Number(cp('Bacon extra').quantidade_insumo) === 30 && /^ADC-\d{4}$/.test(cp('Bacon extra').codigo), cp('Bacon extra'));
check('Ovo mantém o código do iFood; Cheddar (pausado no iFood) entra desativado', cp('Ovo').codigo === 'OVO-AD' && cp('Cheddar').ativo === false && cp('Ovo').ativo === true, [cp('Ovo'), cp('Cheddar')]);
check('grupos com o mínimo/máximo do iFood', cp('Bacon extra').minimo === 0 && cp('Bacon extra').maximo === 3 && cp('Ao ponto').minimo === 1 && cp('Ao ponto').maximo === 1, comps.map((c) => [c.grupo, c.minimo, c.maximo]));
const pg2 = (await prod.query(`SELECT g.nome FROM produto_grupos pg JOIN grupos_complementos g ON g.id = pg.grupo_id WHERE pg.product_id = $1 ORDER BY pg.ordem`, [xt.id])).rows.map((x) => x.nome);
check('X-Tudo passa a oferecer os 2 grupos, na ordem do iFood', JSON.stringify(pg2) === JSON.stringify(['Adicionais da Casa', 'Ponto da carne']), pg2);
const si = ((await sim('GET', '/_sim/cardapio')).j[MER] || { itens: {} }).itens;
const opNo = (cod, oid) => (si[cod].options || []).find((o) => o.id === oid) || {};
check('no iFood: Bacon extra ganhou o código do GiroStock nos 2 lanches; Ovo continua OVO-AD', opNo('XTUDO-AD', O_BACON).externalCode === cp('Bacon extra').codigo
  && opNo('XSAL-AD', O_BACON).externalCode === cp('Bacon extra').codigo && opNo('XTUDO-AD', O_OVO).externalCode === 'OVO-AD', [opNo('XTUDO-AD', O_BACON), opNo('XSAL-AD', O_BACON)]);
check('no iFood: o resto do lanche ficou igual (nome, preço, grupos, mín/máx)', si['XTUDO-AD'].nome === 'X-Tudo Adicional' && si['XTUDO-AD'].preco === 30 && si['XTUDO-AD'].optionGroups.length === 2
  && JSON.stringify(si['XTUDO-AD'].limites) === JSON.stringify([{ id: G_ADIC, min: 0, max: 3 }, { id: G_PONTO, min: 1, max: 1 }]) && si['XTUDO-AD'].produtosOpcoes.length === 5, si['XTUDO-AD']);

console.log('\n# 5. De novo: não duplica');
pv = await api('GET', `/integracoes/${INTEG}/cardapio/adicionais`, null, A);
check('prévia de novo: os 2 grupos "já ligado"', gr(G_ADIC).situacao === 'ja_ligado' && gr(G_PONTO).situacao === 'ja_ligado' && gr(G_ADIC).grupo_giro.nome === 'Adicionais da Casa', pv.j.grupos.map((g) => g.situacao));
r = await api('POST', `/integracoes/${INTEG}/cardapio/adicionais`, { grupos: [{ grupo_ifood_id: G_ADIC, acao: 'criar' }] }, A);
check('criar de novo: recusa (grupo com o mesmo nome) e manda juntar', r.j.erros === 1 && /Juntar/.test(r.j.itens[0].erro), r.j);
const IDG = cp('Bacon extra').grupo_id;
r = await api('POST', `/integracoes/${INTEG}/cardapio/adicionais`, { grupos: [{ grupo_ifood_id: G_ADIC, acao: 'ligar', grupo_id: IDG, opcoes: { [O_CHED]: { ignorar: true } } }] }, A);
check('juntar ao grupo que já existe: atualiza 2, cria 0, sem código novo', r.j.grupos === 1 && r.j.itens[0].criadas === 0 && r.j.itens[0].atualizadas === 2 && r.j.codigos_novos === 0, r.j);
check('continua 1 Bacon extra e o insumo foi mantido', Number((await prod.query(`SELECT COUNT(*) FROM complementos WHERE grupo_id = $1 AND nome = 'Bacon extra'`, [IDG])).rows[0].count) === 1
  && (await prod.query(`SELECT ingredient_id FROM complementos WHERE grupo_id = $1 AND nome = 'Bacon extra'`, [IDG])).rows[0].ingredient_id === BACON.id);

console.log('\n# 6. Pedido do iFood com adicional baixa o insumo');
const saldoBacon = async () => Number((await prod.query(`SELECT saldo FROM ingredient_balances WHERE ingredient_id = $1 AND location_id = $2`, [BACON.id, L.Lanchonete])).rows[0].saldo);
const antes = await saldoBacon();
const p1 = await sim('POST', '/_sim/pedidos', { itens: [{ nome: 'X-Tudo Adicional', codigo: 'XTUDO-AD', idCatalogo: ID_XT, quantidade: 1, preco: 30,
  opcoes: [{ nome: 'Bacon extra', codigo: cp('Bacon extra').codigo, quantidade: 1, preco: 4.5 }, { nome: 'Ao ponto', codigo: cp('Ao ponto').codigo, preco: 0 }] }] });
const d1 = await ate(async () => (await prod.query(`SELECT order_id FROM pedidos_externos WHERE externo_id = $1 AND order_id IS NOT NULL`, [p1.j.id])).rows[0]);
const oi = d1 ? (await prod.query(`SELECT complementos FROM order_items WHERE order_id = $1`, [d1.order_id])).rows[0] : null;
check('pedido entra com os adicionais Bacon extra e Ao ponto no item', !!oi && Array.isArray(oi.complementos) && oi.complementos.some((c) => c.id === cp('Bacon extra').id) && oi.complementos.some((c) => c.id === cp('Ao ponto').id), oi);
// pedido em aberto: o insumo fica reservado (vira baixa na venda); a reserva conta o adicional
const exigir = createRequire(import.meta.url);
const { reservadosDaLoja } = exigir('../src/utils/reservas.js');
const res = await reservadosDaLoja(prod, empresa, L.Lanchonete);
check('Bacon: o pedido reserva os 30 g do adicional (saldo intacto até virar venda)', (res.insumos.get(BACON.id) || 0) === 30 && (await saldoBacon()) === antes, [...res.insumos]);

await prod.end();
console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
