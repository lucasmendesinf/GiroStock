// e2e das FORMAS DE PAGAMENTO com taxa: as 4 de sempre entram sozinhas e ativas (sem mudar nada), voucher cadastrado,
// taxa % + fixa gravada em cada venda, ativa/inativa no PDV, relatorio com bruto/taxa/liquido, caixa e Financeiro.
// Uso (banco de DESENVOLVIMENTO recem-criado: npm run migrate && npm run seed): npm run test:e2e:formas-pagamento
import 'dotenv/config';
import pg from 'pg';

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
const empresa = (await prod.query(`SELECT tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].tenant_id;
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
const REFRI = (await api('GET', '/products', null, A)).j.find((p) => p.barcode === '7891000100103');
await api('POST', `/products/${REFRI.id}/stock-adjustment`, { location_id: L.Distribuidora, novo_saldo: 500, motivo: 'e2e formas' }, A);
const term = (await api('GET', '/terminals', null, A)).j.find((t) => t.location_id === L.Distribuidora && t.ativo);
const aberto = (await api('GET', `/cash-sessions/current?terminal_id=${term.id}`, null, A)).j;
if (!aberto) await api('POST', '/cash-sessions', { terminal_id: term.id, valor_inicial: 0 }, A);
const preco = Number(REFRI.preco_venda);
const vender = (b, q = 1) => api('POST', '/sales', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: q }], ...b }, A);

// uma venda ANTES de existir o cadastro (como hoje): Pix sem nada
await prod.query(`DELETE FROM formas_pagamento WHERE tenant_id = $1`, [empresa]);
// Financeiro ja tinha taxa do credito preenchida (empresa que usava o Financeiro)
await prod.query(`INSERT INTO fin_formas_recebimento (tenant_id, forma, prazo_dias, taxa_pct) VALUES ($1, 'cartao_credito', 30, 3.5) ON CONFLICT (tenant_id, forma) DO UPDATE SET taxa_pct = 3.5, prazo_dias = 30`, [empresa]);
await prod.query(`DELETE FROM fin_formas_recebimento WHERE tenant_id = $1 AND forma <> 'cartao_credito'`, [empresa]);

console.log('\n# 1. As formas de sempre entram sozinhas, ativas e sem mudar nada');
const l0 = await api('GET', '/formas-pagamento', null, A);
const por = (l, tipo) => l.find((f) => f.tipo === tipo && f.sistema);
check('Dinheiro, Pix, Crédito e Débito cadastradas e ativas', l0.s === 200 && ['dinheiro', 'pix', 'cartao_credito', 'cartao_debito'].every((t) => por(l0.j, t) && por(l0.j, t).ativo), l0.j);
check('taxa começa em zero (Pix, débito e dinheiro)', ['dinheiro', 'pix', 'cartao_debito'].every((t) => por(l0.j, t).taxa_pct === 0 && por(l0.j, t).taxa_fixa === 0));
check('quem já usava o Financeiro: a taxa do crédito (3,5%, 30 dias) é mantida', por(l0.j, 'cartao_credito').taxa_pct === 3.5 && por(l0.j, 'cartao_credito').prazo_dias === 30);
check('chamar de novo não duplica', (await api('GET', '/formas-pagamento', null, A)).j.filter((f) => f.sistema).length === 4);
const vPix = await vender({ forma_pagamento: 'pix' });
check('venda no Pix do jeito de sempre (sem forma_id) continua funcionando', vPix.s === 201, vPix);
const spPix = (await prod.query(`SELECT forma, forma_id, taxa_valor FROM sale_payments WHERE sale_id = $1`, [vPix.j.id])).rows[0];
check('Pix sem taxa: taxa 0, ligado à forma Pix', spPix.forma === 'pix' && spPix.forma_id === por(l0.j, 'pix').id && Number(spPix.taxa_valor) === 0, spPix);
const vDin = await vender({ forma_pagamento: 'dinheiro', valor_recebido: 100 });
check('dinheiro com troco como antes', vDin.s === 201 && Number(vDin.j.troco) === Number((100 - preco).toFixed(2)), vDin.j);

console.log('\n# 2. Taxa em % e R$ fixo por venda');
const deb = por(l0.j, 'cartao_debito');
const ed = await api('PATCH', `/formas-pagamento/${deb.id}`, { taxa_pct: '1,99', taxa_fixa: '0,50', prazo_dias: 1 }, A);
check('débito: 1,99% + R$ 0,50, 1 dia', ed.s === 200 && ed.j.taxa_pct === 1.99 && ed.j.taxa_fixa === 0.5 && ed.j.prazo_dias === 1, ed.j);
check('o Financeiro passa a ver a mesma taxa e prazo do débito', Number((await prod.query(`SELECT taxa_pct FROM fin_formas_recebimento WHERE tenant_id = $1 AND forma = 'cartao_debito'`, [empresa])).rows[0].taxa_pct) === 1.99);
check('taxa inválida -> 400', (await api('PATCH', `/formas-pagamento/${deb.id}`, { taxa_pct: 120 }, A)).s === 400 && (await api('PATCH', `/formas-pagamento/${deb.id}`, { taxa_fixa: -1 }, A)).s === 400);
const vDeb = await vender({ forma_pagamento: 'cartao_debito' }, 10);
const total10 = Number((preco * 10).toFixed(2));
const esperadoDeb = Number((Math.round(total10 * 100 * 1.99 / 100) / 100 + 0.5).toFixed(2));
const spDeb = (await prod.query(`SELECT taxa_pct, taxa_fixa, taxa_valor FROM sale_payments WHERE sale_id = $1`, [vDeb.j.id])).rows[0];
check(`taxa gravada na venda: ${total10} x 1,99% + 0,50 = ${esperadoDeb}`, Number(spDeb.taxa_valor) === esperadoDeb && Number(spDeb.taxa_pct) === 1.99 && Number(spDeb.taxa_fixa) === 0.5, spDeb);
await api('PATCH', `/formas-pagamento/${deb.id}`, { taxa_pct: 5 }, A);
check('mudar a taxa depois NÃO altera a venda já feita', Number((await prod.query(`SELECT taxa_valor FROM sale_payments WHERE sale_id = $1`, [vDeb.j.id])).rows[0].taxa_valor) === esperadoDeb);
await api('PATCH', `/formas-pagamento/${deb.id}`, { taxa_pct: 1.99 }, A);

console.log('\n# 3. Voucher cadastrado');
const vr = await api('POST', '/formas-pagamento', { tipo: 'voucher', nome: 'VR Refeição', taxa_pct: 6, taxa_fixa: 0, prazo_dias: 30 }, A);
check('cadastra "VR Refeição" (voucher, 6%, 30 dias), ativo', vr.s === 201 && vr.j.tipo === 'voucher' && vr.j.ativo && vr.j.taxa_pct === 6, vr.j);
check('nome repetido -> 409', (await api('POST', '/formas-pagamento', { tipo: 'voucher', nome: 'vr refeição' }, A)).s === 409);
check('tipo inválido -> 400 (não dá para criar outro "Pix")', (await api('POST', '/formas-pagamento', { tipo: 'pix', nome: 'Pix 2' }, A)).s === 400);
const ativas = (await api('GET', '/formas-pagamento?ativas=1', null, A)).j;
check('aparece na lista do PDV (ativas)', ativas.some((f) => f.id === vr.j.id));
const vVr = await vender({ forma_pagamento: 'voucher', forma_id: vr.j.id }, 2);
const total2 = Number((preco * 2).toFixed(2));
check('venda no VR Refeição', vVr.s === 201 && vVr.j.forma_pagamento === 'voucher', vVr.j);
const det = (await api('GET', `/sales/${vVr.j.id}`, null, A)).j;
check('detalhe/cupom mostra o nome "VR Refeição" e a taxa', det.pagamentos[0].nome === 'VR Refeição' && det.pagamentos[0].taxa === Number((Math.round(total2 * 6) / 100).toFixed(2)), det.pagamentos);
check('voucher sem dizer qual -> 400', (await vender({ forma_pagamento: 'voucher' })).s === 400);
const mix = await api('POST', '/sales', { terminal_id: term.id, itens: [{ product_id: REFRI.id, quantidade: 3 }], pagamentos: [{ forma: 'voucher', forma_id: vr.j.id, valor: preco * 2 }, { forma: 'dinheiro', valor: Number((preco).toFixed(2)), valor_recebido: 20 }] }, A);
check('pagamento misto: VR + dinheiro com troco', mix.s === 201 && Number(mix.j.troco) === Number((20 - preco).toFixed(2)), mix.j);
const spMix = (await prod.query(`SELECT forma, taxa_valor FROM sale_payments WHERE sale_id = $1 ORDER BY forma`, [mix.j.id])).rows;
check('misto: taxa só na parte do voucher', spMix.find((x) => x.forma === 'dinheiro').taxa_valor === '0.00' && Number(spMix.find((x) => x.forma === 'voucher').taxa_valor) > 0, spMix);

console.log('\n# 4. Ativa / inativa e apagar');
check('desativar o VR', (await api('PATCH', `/formas-pagamento/${vr.j.id}`, { ativo: false }, A)).j.ativo === false);
check('some da lista do PDV', !(await api('GET', '/formas-pagamento?ativas=1', null, A)).j.some((f) => f.id === vr.j.id));
check('venda com forma desativada -> 409', (await vender({ forma_pagamento: 'voucher', forma_id: vr.j.id })).s === 409);
check('Dinheiro não pode ser desativado (409)', (await api('PATCH', `/formas-pagamento/${por(l0.j, 'dinheiro').id}`, { ativo: false }, A)).s === 409);
const pixOff = await api('PATCH', `/formas-pagamento/${por(l0.j, 'pix').id}`, { ativo: false }, A);
check('desativar o Pix: some do PDV', pixOff.j.ativo === false && !(await api('GET', '/formas-pagamento?ativas=1', null, A)).j.some((f) => f.tipo === 'pix'));
check('…mas pedido/comanda que já vinha em Pix ainda fecha (não trava a operação)', (await vender({ forma_pagamento: 'pix' })).s === 201);
await api('PATCH', `/formas-pagamento/${por(l0.j, 'pix').id}`, { ativo: true }, A);
check('forma padrão não pode ser apagada (409)', (await api('DELETE', `/formas-pagamento/${por(l0.j, 'pix').id}`, null, A)).s === 409);
check('forma com vendas não pode ser apagada (409: desative)', (await api('DELETE', `/formas-pagamento/${vr.j.id}`, null, A)).s === 409);
const alelo = await api('POST', '/formas-pagamento', { tipo: 'voucher', nome: 'Alelo', taxa_pct: 5 }, A);
check('forma nunca usada pode ser apagada', (await api('DELETE', `/formas-pagamento/${alelo.j.id}`, null, A)).s === 204);
await api('PATCH', `/formas-pagamento/${vr.j.id}`, { ativo: true }, A);

console.log('\n# 5. Relatórios');
// dia de hoje no fuso da loja (o relatorio filtra pela data de Sao Paulo)
const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const rel = (await api('GET', `/reports/sales-summary?data_inicio=${hoje}&data_fim=${hoje}&location_id=${L.Distribuidora}`, null, A)).j;
const linhaVr = rel.quebra_por_forma_pagamento.find((r) => r.nome === 'VR Refeição');
const linhaDeb = rel.quebra_por_forma_pagamento.find((r) => r.forma_pagamento === 'cartao_debito');
check('relatório: VR Refeição com bruto, taxa e líquido', linhaVr && linhaVr.total > 0 && linhaVr.taxa > 0 && Number((linhaVr.total - linhaVr.taxa).toFixed(2)) === linhaVr.liquido, linhaVr);
check('relatório: débito com a taxa gravada', linhaDeb && linhaDeb.taxa === esperadoDeb, linhaDeb);
check('relatório: Pix sem taxa (líquido = bruto)', rel.quebra_por_forma_pagamento.find((r) => r.forma_pagamento === 'pix').taxa === 0);
check('relatório: totais de taxas e líquido', rel.total_taxas === Number(rel.quebra_por_forma_pagamento.reduce((t, r) => t + r.taxa, 0).toFixed(2)) && rel.total_liquido > 0, { t: rel.total_taxas, l: rel.total_liquido });
const caixas = (await api('GET', `/reports/cash-sessions?location_id=${L.Distribuidora}`, null, A)).j;
check('fechamento de caixa: voucher/outras e taxas', caixas.length > 0 && Number(caixas[0].outras_formas) > 0 && Number(caixas[0].taxas) > 0, caixas[0]);

console.log(`\n${pass} ok, ${fail} falha(s)`);
await prod.end();
process.exit(fail ? 1 : 0);
