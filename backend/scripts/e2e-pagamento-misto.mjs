// e2e: pagamento misto no PDV (dividir a venda em mais de uma forma) e a prova do valor esperado do caixa.
//   node scripts/e2e-pagamento-misto.mjs   (API em http://localhost:3000; banco com migrations e seed)
import 'dotenv/config';
import { tokenDoMasterComDoisFatores } from './e2e-2fa-helper.mjs';
import pg from 'pg';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const rnd = () => crypto.randomBytes(9).toString('base64url');
const SUF = Date.now().toString(36);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let pass = 0; let fail = 0;
const check = (n, c, i) => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FALHA ${n} -> ${String(JSON.stringify(i)).slice(0, 500)}`); } };
async function api(method, rota, body, tok) {
  const res = await fetch(B + '/api' + rota, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: res.status, j };
}
const cent = (v) => Math.round(Number(v) * 100);
const EMAIL_M = 'e2e.misto.master@girostock.local';
const SENHA_M = rnd();
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: EMAIL_M, MASTER_PASSWORD: SENHA_M, MASTER_NOME: 'E2E Misto Master' }, encoding: 'utf8' });
const MAS = await tokenDoMasterComDoisFatores(B, EMAIL_M, SENHA_M);

console.log('\n# Preparo');
const email = `e2e.misto.${SUF}@girostock.local`;
const rEmp = await api('POST', '/master/empresas', { nome: `E2E Misto ${SUF}`, plano: 'completo', loja_nome: 'Loja', admin: { nome: 'Admin Misto', email } }, MAS);
const lg0 = await api('POST', '/auth/login', { email, senha: rEmp.j.senha_temporaria });
const nova = rnd();
await api('POST', '/auth/change-password', { senha_atual: rEmp.j.senha_temporaria, nova_senha: nova }, lg0.j.token);
const lgAdm = await api('POST', '/auth/login', { email, senha: nova });
const ADM = lgAdm.j.token; const ADM_ID = lgAdm.j.usuario.id;
const EMPRESA = rEmp.j.empresa.id;
const L1 = (await db.query('SELECT id FROM locations WHERE tenant_id = $1', [EMPRESA])).rows[0].id;
const emailOp = `op.misto.${SUF}@girostock.local`; const senhaOp = rnd();
const op = await api('POST', '/users', { nome: 'Operador Misto', email: emailOp, senha: senhaOp, perfil: 'Caixa/Operador', location_id: L1 }, ADM);
const OP = (await api('POST', '/auth/login', { email: emailOp, senha: senhaOp })).j;
const OP_TOK = OP.token; const OP_ID = OP.usuario.id;
check('operador de caixa criado', op.s === 201 && !!OP_TOK, op);
await api('PATCH', `/master/empresas/${EMPRESA}`, { limites: { pdvs: 30 } }, MAS);
const emailGer = `ger.misto.${SUF}@girostock.local`; const senhaGer = rnd();
await api('POST', '/users', { nome: 'Gerente Misto', email: emailGer, senha: senhaGer, perfil: 'Gerente', location_id: L1 }, ADM);
const GER = (await api('POST', '/auth/login', { email: emailGer, senha: senhaGer })).j.token;
await api('POST', '/categories', { nome: 'Geral' }, ADM);
const cat = (await api('GET', '/categories', null, ADM)).j[0].id;
const bc = () => String(Date.now()).slice(-8) + String(Math.floor(Math.random() * 1e5)).padStart(5, '0');
async function produto(nome, custo, venda, estoque = 200) {
  const r = await api('POST', '/products', { nome, categoria_id: cat, barcode: bc(), unidade: 'UN', preco_custo: custo, preco_venda: venda }, ADM);
  if (estoque) await api('POST', '/stock-movements', { product_id: r.j.id, tipo: 'entrada', quantidade: estoque, location_destino_id: L1, motivo: 'e2e' }, ADM);
  return r.j.id;
}
async function caixa(nome, inicial = 100, tok = OP_TOK) {
  const t = (await api('POST', '/terminals', { location_id: L1, nome }, ADM)).j.id;
  const s = (await api('POST', '/cash-sessions', { terminal_id: t, valor_inicial: inicial }, tok)).j;
  return { t, sessao: s.id, inicial, tok };
}
const venda = (T, itens, extra = {}, tok = OP_TOK) => api('POST', '/sales', { terminal_id: T.t, itens, ...extra }, tok);
const saldo = async (pid) => Number((await db.query('SELECT saldo FROM stock_balances WHERE product_id = $1 AND location_id = $2', [pid, L1])).rows[0].saldo);
const linhas = async (saleId) => (await db.query('SELECT forma, valor, valor_recebido, troco, entra_no_caixa, recebido_por, comanda_pagamento_id FROM sale_payments WHERE sale_id = $1 ORDER BY forma, valor', [saleId])).rows;
const nVendas = async () => Number((await db.query('SELECT count(*) AS n FROM sales WHERE tenant_id = $1', [EMPRESA])).rows[0].n);
const caixaDinheiro = async (sessao) => Number((await db.query(`SELECT COALESCE(SUM(vp.valor), 0) AS t FROM sales s JOIN v_sale_pagamentos vp ON vp.sale_id = s.id WHERE s.cash_session_id = $1 AND vp.forma = 'dinheiro' AND vp.entra_no_caixa AND s.status = 'concluida'`, [sessao])).rows[0].t);

const P118 = await produto('Produto 118,70', 50, 118.7);
const P100 = await produto('Produto 100,00', 40, 100);
const P33 = await produto('Produto 33,33', 10, 33.33);
const T1 = await caixa('Caixa misto 1');

// ---------------------------------------------------------------------------------------------------
console.log('\n# 1. Dinheiro + cartao (R$ 118,70)');
const v1 = await venda(T1, [{ product_id: P118, quantidade: 1 }], { pagamentos: [{ forma: 'dinheiro', valor: 50, valor_recebido: 100 }, { forma: 'cartao_credito', valor: 68.7 }] });
check('venda concluida (201)', v1.s === 201, v1);
const l1 = await linhas(v1.j.id);
check('sale_payments com 2 linhas: dinheiro 50,00 (recebido 100, troco 50) e credito 68,70', l1.length === 2 && l1.find((l) => l.forma === 'dinheiro') && cent(l1.find((l) => l.forma === 'dinheiro').valor) === 5000 && cent(l1.find((l) => l.forma === 'dinheiro').valor_recebido) === 10000 && cent(l1.find((l) => l.forma === 'dinheiro').troco) === 5000 && cent(l1.find((l) => l.forma === 'cartao_credito').valor) === 6870, l1);
check('sales.forma_pagamento = predominante (cartao_credito) e troco = 50,00 na resposta', v1.j.forma_pagamento === 'cartao_credito' && cent(v1.j.troco) === 5000 && v1.j.pagamentos.length === 2, v1.j);
check('GET /sales/:id devolve as duas formas', (await api('GET', `/sales/${v1.j.id}`, null, OP_TOK)).j.pagamentos.length === 2);
check('CAIXA ESPERADO soma SO os R$ 50,00 em dinheiro', (await caixaDinheiro(T1.sessao)) === 50);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 2. Tres e seis formas, mesma forma repetida, centavos quebrados');
const v3 = await venda(T1, [{ product_id: P100, quantidade: 1 }], { pagamentos: [{ forma: 'dinheiro', valor: 33.33, valor_recebido: 50 }, { forma: 'pix', valor: 33.33 }, { forma: 'cartao_debito', valor: 33.34 }] });
check('3 formas: R$ 33,33 + 33,33 + 33,34 = 100,00 (201, 3 linhas, troco 16,67)', v3.s === 201 && (await linhas(v3.j.id)).length === 3 && cent(v3.j.troco) === 1667, v3);
check('predominante = debito (maior valor, 33,34)', v3.j.forma_pagamento === 'cartao_debito', v3.j.forma_pagamento);
const v6 = await venda(T1, [{ product_id: P100, quantidade: 1 }], { pagamentos: [{ forma: 'pix', valor: 10 }, { forma: 'cartao_credito', valor: 10 }, { forma: 'cartao_debito', valor: 10 }, { forma: 'dinheiro', valor: 10 }, { forma: 'pix', valor: 10 }, { forma: 'cartao_credito', valor: 50 }] });
check('6 formas (com pix e credito repetidos): 201 e 6 linhas', v6.s === 201 && (await linhas(v6.j.id)).length === 6, v6);
const v2c = await venda(T1, [{ product_id: P100, quantidade: 1 }], { pagamentos: [{ forma: 'cartao_credito', valor: 60 }, { forma: 'cartao_credito', valor: 40 }] });
check('2 x credito (mesma forma repetida): 201 e 2 linhas', v2c.s === 201 && (await linhas(v2c.j.id)).length === 2, v2c);
const vDin = await venda(T1, [{ product_id: P100, quantidade: 1 }], { pagamentos: [{ forma: 'dinheiro', valor: 40 }, { forma: 'pix', valor: 60 }] });
check('dinheiro sem valor_recebido: recebido = valor (sem troco)', vDin.s === 201 && cent((await linhas(vDin.j.id)).find((l) => l.forma === 'dinheiro').valor_recebido) === 4000 && cent(vDin.j.troco) === 0, vDin);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 3. Rejeicoes: nada e gravado');
const antesV = await nVendas(); const antesS = await saldo(P100);
const rej = async (nome, corpo, status = 400) => {
  const r = await venda(T1, [{ product_id: P100, quantidade: 1 }], corpo);
  check(nome, r.s === status, r);
};
await rej('soma a MENOS que o total -> 400', { pagamentos: [{ forma: 'pix', valor: 99.99 }] });
await rej('soma a MAIS que o total -> 400', { pagamentos: [{ forma: 'pix', valor: 60 }, { forma: 'cartao_credito', valor: 40.01 }] });
await rej('forma "online" no PDV -> 400', { pagamentos: [{ forma: 'online', valor: 100 }] });
await rej('forma desconhecida -> 400', { pagamentos: [{ forma: 'cheque', valor: 100 }] });
await rej('7 formas -> 400', { pagamentos: [1, 2, 3, 4, 5, 6, 7].map(() => ({ forma: 'pix', valor: 100 / 7 })) });
await rej('valor zero -> 400', { pagamentos: [{ forma: 'pix', valor: 0 }, { forma: 'pix', valor: 100 }] });
await rej('valor negativo -> 400', { pagamentos: [{ forma: 'pix', valor: -10 }, { forma: 'pix', valor: 110 }] });
await rej('valor com 3 casas decimais -> 400', { pagamentos: [{ forma: 'pix', valor: 99.999 }] });
await rej('dinheiro com valor_recebido menor que o valor -> 400', { pagamentos: [{ forma: 'dinheiro', valor: 100, valor_recebido: 80 }] });
await rej('lista vazia -> 400', { pagamentos: [] });
await rej('pagamentos + forma_pagamento juntos -> 400', { pagamentos: [{ forma: 'pix', valor: 100 }], forma_pagamento: 'pix' });
await rej('pagamentos + valor_recebido juntos -> 400', { pagamentos: [{ forma: 'pix', valor: 100 }], valor_recebido: 100 });
await rej('pagamentos que nao e lista -> 400', { pagamentos: 'pix' });
check('nada gravado nas rejeicoes: mesma quantidade de vendas e mesmo estoque', (await nVendas()) === antesV && (await saldo(P100)) === antesS, [await nVendas(), antesV]);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 4. Antifraude: campos do garcom sao ignorados');
const T2 = await caixa('Caixa misto 2', 0);
const vf = await venda(T2, [{ product_id: P100, quantidade: 1 }], { pagamentos: [{ forma: 'dinheiro', valor: 100, valor_recebido: 100, entra_no_caixa: false, comanda_pagamento_id: crypto.randomUUID(), recebido_por: ADM_ID }] });
const lf = await linhas(vf.j.id);
check('venda aceita (201)', vf.s === 201, vf);
check('entra_no_caixa = true, comanda_pagamento_id nulo e recebido_por = o operador (nao o admin enviado)', lf[0].entra_no_caixa === true && lf[0].comanda_pagamento_id === null && lf[0].recebido_por === OP_ID, lf[0]);
check('o dinheiro entra no caixa mesmo com entra_no_caixa:false no corpo', (await caixaDinheiro(T2.sessao)) === 100);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 5. Desconto (o servidor confere o total depois do desconto)');
const T3 = await caixa('Caixa misto 3', 0);
const vd1 = await venda(T3, [{ product_id: P100, quantidade: 1 }], { desconto: 10, pagamentos: [{ forma: 'pix', valor: 50 }, { forma: 'dinheiro', valor: 50 }] });
check('desconto 10,00: soma 100,00 passa do total 90,00 -> 400', vd1.s === 400 || vd1.s === 403, vd1);
if (vd1.s === 403) check('(operador sem permissao de desconto: 403, nada gravado)', true);
const vd2 = await venda(T3, [{ product_id: P100, quantidade: 1 }], { desconto: 10, pagamentos: [{ forma: 'pix', valor: 50 }, { forma: 'dinheiro', valor: 40 }] }, ADM);
check('administrador (com desconto): soma 90,00 = total 90,00 -> 201', vd2.s === 201 && cent(vd2.j.total) === 9000, vd2);
const vd3 = await venda(T3, [{ product_id: P100, quantidade: 1 }], { desconto: 10, pagamentos: [{ forma: 'pix', valor: 60 }, { forma: 'dinheiro', valor: 40 }] }, ADM);
check('administrador: soma 100,00 contra total 90,00 -> 400', vd3.s === 400, vd3);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 6. Modo unico identico ao de hoje');
const u1 = await venda(T3, [{ product_id: P100, quantidade: 1 }], { forma_pagamento: 'dinheiro', valor_recebido: 150 });
check('dinheiro com troco: recebido 150, troco 50, 1 linha de pagamento', u1.s === 201 && cent(u1.j.troco) === 5000 && cent((await linhas(u1.j.id)).find((l) => l.forma === 'dinheiro').valor_recebido) === 15000 && (await linhas(u1.j.id)).length === 1, u1.j);
const u2 = await venda(T3, [{ product_id: P100, quantidade: 1 }], { forma_pagamento: 'pix' });
const u3 = await venda(T3, [{ product_id: P100, quantidade: 1 }], { forma_pagamento: 'cartao_credito' });
const u4 = await venda(T3, [{ product_id: P100, quantidade: 1 }], { forma_pagamento: 'cartao_debito' });
check('pix, credito e debito de uma forma so continuam funcionando', [u2, u3, u4].every((v) => v.s === 201 && v.j.pagamentos.length === 1), [u2.s, u3.s, u4.s]);
check('dinheiro sem valor_recebido continua 400 (como hoje)', (await venda(T3, [{ product_id: P100, quantidade: 1 }], { forma_pagamento: 'dinheiro' })).s === 400);
check('forma unica invalida continua 400', (await venda(T3, [{ product_id: P100, quantidade: 1 }], { forma_pagamento: 'online' })).s === 400);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 7. Cancelar venda mista');
const T4 = await caixa('Caixa misto 4', 100);
const sAntes = await saldo(P100);
const vc = await venda(T4, [{ product_id: P100, quantidade: 2 }], { pagamentos: [{ forma: 'dinheiro', valor: 120, valor_recebido: 200 }, { forma: 'cartao_credito', valor: 80 }] });
check('venda mista de 2 un (R$ 200,00): 201 e estoque baixou 2', vc.s === 201 && (await saldo(P100)) === sAntes - 2, vc);
check('antes de cancelar o esperado do caixa tem os R$ 120,00 em dinheiro', (await caixaDinheiro(T4.sessao)) === 120);
const canc = await api('POST', `/sales/${vc.j.id}/cancel`, { motivo: 'cliente desistiu' }, ADM);
check('cancelamento: 200', canc.s === 200, canc);
check('estoque devolvido UMA vez (volta ao valor anterior)', (await saldo(P100)) === sAntes, [await saldo(P100), sAntes]);
check('o dinheiro da venda cancelada sai do esperado do caixa', (await caixaDinheiro(T4.sessao)) === 0);
check('as linhas de pagamento ficam (historico) e a venda aparece cancelada', (await linhas(vc.j.id)).length === 2 && (await db.query('SELECT status FROM sales WHERE id = $1', [vc.j.id])).rows[0].status === 'cancelada');
const cancEntradas = Number((await db.query(`SELECT count(*) AS n FROM stock_movements WHERE sale_id = $1 AND tipo = 'entrada'`, [vc.j.id])).rows[0].n);
check('apenas UM movimento de estorno de estoque (nao duplica por forma)', cancEntradas === 1, cancEntradas);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 8. Fechamento de caixa com vendas unicas e mistas');
const T5 = await caixa('Caixa misto 5', 200, GER);
check('caixa do gerente aberto (sessao valida)', !!T5.sessao, T5);
const f1 = await venda(T5, [{ product_id: P100, quantidade: 1 }], { forma_pagamento: 'dinheiro', valor_recebido: 100 }, GER); // unica: +100
const f2 = await venda(T5, [{ product_id: P118, quantidade: 1 }], { pagamentos: [{ forma: 'dinheiro', valor: 50, valor_recebido: 100 }, { forma: 'cartao_credito', valor: 68.7 }] }, GER); // +50
const f3 = await venda(T5, [{ product_id: P33, quantidade: 3 }], { pagamentos: [{ forma: 'dinheiro', valor: 33.33 }, { forma: 'pix', valor: 33.33 }, { forma: 'dinheiro', valor: 33.33 }] }, GER); // +66,66 (duas partes em dinheiro)
const f3b = await venda(T5, [{ product_id: P33, quantidade: 1 }], { pagamentos: [{ forma: 'pix', valor: 33.33 }] }, GER);
check('vendas do caixa 5 (unica e mistas) concluidas', [f1, f2, f3, f3b].every((x) => x.s === 201), [f1.s, f2.s, f3.s, f3b.s]);
const mov = await api('POST', `/cash-sessions/${T5.sessao}/movements`, { tipo: 'suprimento', valor: 30, motivo: 'troco' }, GER);
const san = await api('POST', `/cash-sessions/${T5.sessao}/movements`, { tipo: 'sangria', valor: 20, motivo: 'banco' }, GER);
const esperadoReal = 200 + 100 + 50 + 66.66 + (mov.s === 201 ? 30 : 0) - (san.s === 201 ? 20 : 0);
const fecha = await api('POST', `/cash-sessions/${T5.sessao}/close`, { valor_informado: Number(esperadoReal.toFixed(2)) }, GER);
check('fechamento: esperado = inicial 200 + dinheiro (100 + 50 + 66,66) + suprimento 30 - sangria 20 = ' + esperadoReal.toFixed(2), fecha.s === 200 && cent(fecha.j.valor_esperado_fechamento) === cent(esperadoReal) && cent(fecha.j.diferenca) === 0, [mov.s, san.s, fecha.j]);

// Resumo do fechamento (conferencia com a maquininha e ticket impresso)
const formasDb = (await db.query(
  `SELECT vp.forma, SUM(vp.valor) AS t FROM sales s JOIN v_sale_pagamentos vp ON vp.sale_id = s.id
   WHERE s.cash_session_id = $1 AND s.status = 'concluida' GROUP BY vp.forma`, [T5.sessao])).rows;
const somaDb = (f) => cent((formasDb.find((r) => r.forma === f) || { t: 0 }).t);
const qtdDb = (await db.query(`SELECT COUNT(*) FILTER (WHERE status = 'concluida')::int AS a, COUNT(*) FILTER (WHERE status = 'cancelada')::int AS c FROM sales WHERE cash_session_id = $1`, [T5.sessao])).rows[0];
const rz = fecha.j && fecha.j.resumo;
check('fechamento devolve o resumo por forma (debito, credito, pix, voucher, dinheiro) igual ao banco',
  !!rz && cent(rz.cartao_debito) === somaDb('cartao_debito') && cent(rz.cartao_credito) === somaDb('cartao_credito')
    && cent(rz.pix) === somaDb('pix') && cent(rz.voucher) === somaDb('voucher') && cent(rz.dinheiro) === somaDb('dinheiro'), [rz, formasDb]);
check('resumo traz aprovadas/canceladas, total vendido, esperado/contado e quem fechou',
  !!rz && rz.aprovadas === qtdDb.a && rz.canceladas === qtdDb.c && cent(rz.valor_esperado_fechamento) === cent(esperadoReal)
    && cent(rz.total_vendido) === formasDb.reduce((a, r) => a + cent(r.t), 0) && !!rz.fechado_por && [58, 80].includes(rz.largura_mm), rz);
const rz2 = await api('GET', `/cash-sessions/${T5.sessao}/resumo`, null, ADM);
check('reimpressao: GET /cash-sessions/:id/resumo devolve o mesmo resumo', rz2.s === 200 && rz2.j.id === T5.sessao && cent(rz2.j.total_vendido) === cent(rz.total_vendido), rz2);
const rz404 = await api('GET', '/cash-sessions/00000000-0000-0000-0000-000000000000/resumo', null, ADM);
check('resumo de caixa inexistente responde 404', rz404.s === 404, rz404);

// ---------------------------------------------------------------------------------------------------
console.log('\n# 9. Historico e relatorios por forma');
const hist = await api('GET', `/sales?forma_pagamento=pix`, null, ADM);
check('filtro por forma "pix" acha vendas mistas que tem uma parte em Pix', hist.s === 200 && Array.isArray(hist.j) ? hist.j.some((v) => v.id === v3.j.id) : (hist.j.vendas || hist.j.itens || []).some((v) => v.id === v3.j.id), hist.s);
const porForma = (await db.query(`SELECT forma, SUM(valor) AS t FROM sale_payments WHERE sale_id = $1 GROUP BY forma ORDER BY forma`, [v1.j.id])).rows;
check('totais por forma da venda mista batem com os lancamentos (dinheiro 50,00; credito 68,70)', porForma.length === 2 && cent(porForma.find((r) => r.forma === 'dinheiro').t) === 5000 && cent(porForma.find((r) => r.forma === 'cartao_credito').t) === 6870, porForma);

console.log(`\n${pass} ok, ${fail} falha(s)`);
await db.end();
process.exit(fail ? 1 : 0);
