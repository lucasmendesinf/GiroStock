// e2e do PDV SEM INTERNET (lado do servidor): venda guardada no computador e enviada depois.
// Uso (banco de DESENVOLVIMENTO recem-criado: migrate + seed): npm run test:e2e:pdv-offline
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';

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
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
const adminId = (await prod.query(`SELECT id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].id;
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
const REFRI = (await api('GET', '/products', null, A)).j.find((p) => p.barcode === '7891000100103');
const term = (await api('GET', '/terminals', null, A)).j.find((t) => t.location_id === L.Distribuidora && t.ativo);
await api('POST', `/products/${REFRI.id}/stock-adjustment`, { location_id: L.Distribuidora, novo_saldo: 10, motivo: 'e2e offline' }, A);
let sess = (await api('GET', `/cash-sessions/current?terminal_id=${term.id}`, null, A)).j;
if (!sess) sess = (await api('POST', '/cash-sessions', { terminal_id: term.id, valor_inicial: 50 }, A)).j;
const saldo = async () => Number((await prod.query(`SELECT saldo FROM stock_balances WHERE product_id = $1 AND location_id = $2`, [REFRI.id, L.Distribuidora])).rows[0].saldo);
const preco = Number(REFRI.preco_venda);

console.log('\n# 1. Dados guardados no computador');
const dados = await api('GET', `/pdv/offline/dados?terminal_id=${term.id}`, null, A);
check('dados do PDV offline: loja, terminal, formas, cupom, packs', dados.s === 200 && dados.j.loja.id === L.Distribuidora && dados.j.terminal.id === term.id && dados.j.formas.length >= 4 && dados.j.cupom_config && Array.isArray(dados.j.packs), dados.j);
const cat = await api('GET', `/products/search?q=&catalogo=1&limit=1000&offset=0&terminal_id=${term.id}`, null, A);
check('catálogo inteiro da loja em uma página grande', cat.s === 200 && cat.j.length > 0 && cat.j.some((p) => p.id === REFRI.id && p.saldo !== undefined), cat.j.length);
check('sem catalogo=1 a página continua limitada a 100', (await api('GET', `/products/search?q=&limit=1000&terminal_id=${term.id}`, null, A)).j.length <= 100);

console.log('\n# 2. Venda feita sem internet');
const id1 = crypto.randomUUID();
const quando = new Date(Date.now() - 3 * 3600e3).toISOString(); // 3 horas atras
const corpo = (id, qtd, precoUn, extra = {}) => ({
  terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: qtd, preco_unitario: precoUn, subtotal: Number((precoUn * qtd).toFixed(2)) }],
  forma_pagamento: 'dinheiro', valor_recebido: 100, offline: { id, criado_em: quando, operador_id: adminId }, ...extra,
});
const v1 = await api('POST', '/sales/offline', corpo(id1, 2, 5.5), A);
check('venda offline entra (201)', v1.s === 201 && v1.j.id, v1.j);
const s1 = (await prod.query(`SELECT criado_em, offline_id, offline_sincronizada_em, total, cash_session_id FROM sales WHERE id = $1`, [v1.j.id])).rows[0];
check('entra com a HORA REAL da venda (3 h atrás), marcada como offline', Math.abs(new Date(s1.criado_em) - new Date(quando)) < 1000 && s1.offline_id === id1 && s1.offline_sincronizada_em, s1);
check('entra com o PREÇO cobrado na hora (5,50, não o preço atual)', Number(s1.total) === 11 && preco !== 5.5, { total: s1.total, preco });
check('entra no caixa aberto', s1.cash_session_id === sess.id);
check('baixou o estoque (10 -> 8)', (await saldo()) === 8);
const rep = await api('POST', '/sales/offline', corpo(id1, 2, 5.5), A);
check('mandar a mesma venda de novo (internet caiu no meio do envio) NÃO duplica', rep.s === 200 && rep.j.ja_existia === true && rep.j.id === v1.j.id && (await saldo()) === 8, rep.j);
const det = (await api('GET', `/sales/${v1.j.id}`, null, A)).j;
check('detalhe da venda: "feita sem internet"', det.feita_sem_internet === true && det.offline_sincronizada_em, det);

console.log('\n# 3. Vendeu mais do que o sistema tinha (duas máquinas sem internet)');
const id2 = crypto.randomUUID();
const v2 = await api('POST', '/sales/offline', corpo(id2, 12, preco), A);
check('a venda entra mesmo sem estoque no sistema', v2.s === 201, v2.j);
check('o estoque baixa só até zero (nunca negativo)', (await saldo()) === 0);
check('fica o aviso: 4 un. vendidas sem estoque no sistema', Array.isArray(v2.j.offline_faltas) && v2.j.offline_faltas[0].quantidade === 4 && v2.j.offline_faltas[0].id === REFRI.id, v2.j.offline_faltas);
const avisos = await api('GET', `/sales/offline/avisos?location_id=${L.Distribuidora}`, null, A);
check('lista de avisos para conferir o estoque', avisos.s === 200 && avisos.j.some((a) => a.id === v2.j.id), avisos.j);
const aud = (await prod.query(`SELECT detalhes FROM audit_logs WHERE recurso_id = $1 AND acao = 'venda'`, [v2.j.id])).rows[0];
check('auditoria: sem internet, hora real e o que foi vendido sem estoque', aud && aud.detalhes.sem_internet === true && aud.detalhes.vendida_sem_estoque.length === 1, aud);
check('venda NORMAL (com internet) continua barrando falta de estoque', (await api('POST', '/sales', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: 1 }], forma_pagamento: 'pix' }, A)).s === 400);

console.log('\n# 4. Regras');
check('sem identificador -> 400', (await api('POST', '/sales/offline', { ...corpo(null, 1, preco), offline: { criado_em: quando } }, A)).s === 400);
const futuro = await api('POST', '/sales/offline', { ...corpo(crypto.randomUUID(), 1, preco), offline: { id: crypto.randomUUID(), criado_em: new Date(Date.now() + 86400e3).toISOString() } }, A);
const sf = futuro.j.id ? (await prod.query(`SELECT criado_em FROM sales WHERE id = $1`, [futuro.j.id])).rows[0] : null;
check('relógio do computador adiantado: a hora vira "agora" (nunca no futuro)', futuro.s === 201 && sf && new Date(sf.criado_em) <= new Date(Date.now() + 5000), futuro.j);
const misto = await api('POST', '/sales/offline', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: 2, preco_unitario: 6, subtotal: 12 }], pagamentos: [{ forma: 'pix', valor: 7 }, { forma: 'dinheiro', valor: 5, valor_recebido: 10 }], offline: { id: crypto.randomUUID(), criado_em: quando } }, A);
check('pagamento misto offline com troco', misto.s === 201 && Number(misto.j.troco) === 5, misto.j);
check('pagamentos que não somam o total -> 400 (a venda fica na fila com o erro)', (await api('POST', '/sales/offline', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: 1, preco_unitario: 6, subtotal: 6 }], forma_pagamento: 'pix', pagamentos: undefined, offline: { id: crypto.randomUUID(), criado_em: quando }, desconto: 10 }, A)).s === 400);
const CX = await api('POST', '/users', { nome: 'Caixa Offline', email: `cx.off.${Date.now()}@girostock.local`, senha: 'Senha123!', perfil: 'Caixa/Operador', location_id: L.Distribuidora }, A);
const TCX = (await api('POST', '/auth/login', { email: CX.j.email, senha: 'Senha123!' })).j.token;
check('desconto offline sem a permissão de desconto -> 403', (await api('POST', '/sales/offline', { ...corpo(crypto.randomUUID(), 1, preco), desconto: 1 }, TCX)).s === 403);
const opOut = await api('POST', '/sales/offline', { ...corpo(crypto.randomUUID(), 1, preco), offline: { id: crypto.randomUUID(), criado_em: quando, operador_id: CX.j.id } }, A);
check('quem vendeu é guardado (o caixa vendeu, o admin enviou depois)', opOut.s === 201 && (await prod.query(`SELECT operador_id FROM sales WHERE id = $1`, [opOut.j.id])).rows[0].operador_id === CX.j.id);

console.log('\n# 5. Internet caiu no meio do envio de uma venda normal');
await api('POST', `/products/${REFRI.id}/stock-adjustment`, { location_id: L.Distribuidora, novo_saldo: 20, motivo: 'e2e offline chave' }, A);
const chave = crypto.randomUUID();
const n1 = await api('POST', '/sales', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: 1 }], forma_pagamento: 'pix', chave }, A);
const n2 = await api('POST', '/sales', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: 1 }], forma_pagamento: 'pix', chave }, A);
check('venda normal com chave: mandar de novo devolve a mesma (não duplica)', n1.s === 201 && n2.s === 200 && n2.j.ja_existia && n2.j.id === n1.j.id, [n1.j, n2.j]);
const n3 = await api('POST', '/sales/offline', { ...corpo(chave, 1, preco), offline: { id: chave, criado_em: quando } }, A);
check('a mesma venda guardada como offline (resposta perdida) também não duplica', n3.s === 200 && n3.j.id === n1.j.id && (await saldo()) === 19, n3.j);
check('venda normal não aparece como "feita sem internet"', (await api('GET', `/sales/${n1.j.id}`, null, A)).j.feita_sem_internet === false);

console.log(`\n${pass} ok, ${fail} falha(s)`);
await prod.end();
process.exit(fail ? 1 : 0);
