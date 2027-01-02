// e2e: fechamento de caixa so pelo Administrador (logado ou com a senha dele no PDV) e relatorio por funcionario.
//   npm run test:e2e:fechamento-funcionario   (banco recem-criado com migrations e seed; API em API_URL, padrao :3000)
import 'dotenv/config';
import pg from 'pg';

const B = process.env.API_URL || 'http://localhost:3000';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await db.query(`UPDATE tenants SET limites = '{"lojas": 50, "usuarios": 50, "pdvs": 50}' WHERE id IN (SELECT tenant_id FROM users WHERE email = 'admin@girostock.local')`);

let pass = 0; let fail = 0;
const check = (n, c, i) => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FALHA ${n} -> ${String(JSON.stringify(i)).slice(0, 500)}`); } };
async function api(method, rota, body, tok) {
  const res = await fetch(B + '/api' + rota, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: res.status, j };
}
const login = async (email, senha) => (await api('POST', '/auth/login', { email, senha })).j;
const cent = (v) => Math.round(Number(v) * 100);

const lgAdm = await login('admin@girostock.local', 'admin123');
const ADM = lgAdm.token; const ADM_ID = lgAdm.usuario.id;
const L1 = (await api('GET', '/locations', null, ADM)).j.find((l) => l.nome === 'Distribuidora').id;
const suf = Date.now().toString(36);
async function usuario(nome, perfil, extra = {}) {
  const email = `${nome.toLowerCase()}.${suf}@girostock.local`;
  const senha = `Senha-${suf}-1`;
  const u = await api('POST', '/users', { nome, email, senha, perfil, location_id: L1, ...extra }, ADM);
  const lg = await login(email, senha);
  return { id: u.j.id, senha, tok: lg.token };
}
const ana = await usuario('Ana', 'Caixa/Operador');
const bia = await usuario('Bia', 'Caixa/Operador');
const ger = await usuario('Gil', 'Gerente');

const cat = (await api('GET', '/categories', null, ADM)).j[0].id;
const prod = (await api('POST', '/products', { nome: `Fech ${suf}`, categoria_id: cat, barcode: String(Date.now()), unidade: 'UN', preco_custo: 4, preco_venda: 10 }, ADM)).j.id;
await api('POST', '/stock-movements', { product_id: prod, tipo: 'entrada', quantidade: 100, location_destino_id: L1, motivo: 'e2e' }, ADM);
const term = async (nome) => (await api('POST', '/terminals', { location_id: L1, nome: `${nome} ${suf}` }, ADM)).j.id;
const T1 = await term('Caixa A');
const S1 = (await api('POST', '/cash-sessions', { terminal_id: T1, valor_inicial: 100 }, ana.tok)).j.id;
const vender = (tok, qtd, extra) => api('POST', '/sales', { terminal_id: T1, itens: [{ product_id: prod, quantidade: qtd }], ...extra }, tok);
const v1 = await vender(ana.tok, 2, { forma_pagamento: 'dinheiro', valor_recebido: 20 });
const v2 = await vender(ana.tok, 1, { forma_pagamento: 'pix' });
const v3 = await vender(bia.tok, 3, { pagamentos: [{ forma: 'dinheiro', valor: 10 }, { forma: 'cartao_credito', valor: 20 }] });
check('vendas de dois funcionarios no mesmo caixa', [v1, v2, v3].every((v) => v.s === 201), [v1, v2, v3]);

console.log('\n# 1. Fechar o caixa: so o Administrador');
const fechar = (tok, corpo) => api('POST', `/cash-sessions/${S1}/close`, corpo, tok);
check('quem abriu (operador) nao fecha sozinho -> 403', (await fechar(ana.tok, { valor_informado: 130 })).s === 403);
check('gerente sem a permissao nao fecha -> 403', (await fechar(ger.tok, { valor_informado: 130 })).s === 403);
const lista = (await api('GET', `/cash-sessions/${S1}/autorizadores`, null, ana.tok)).j;
check('lista de autorizadores so tem administradores', lista.some((u) => u.id === ADM_ID) && !lista.some((u) => u.id === ger.id || u.id === ana.id), lista);
check('senha errada do admin -> 403', (await fechar(ana.tok, { valor_informado: 130, autorizacao: { usuario_id: ADM_ID, senha: 'errada' } })).s === 403);
check('senha do gerente nao autoriza -> 403', (await fechar(ana.tok, { valor_informado: 130, autorizacao: { usuario_id: ger.id, senha: ger.senha } })).s === 403);
const perm = await api('PATCH', `/users/${ger.id}`, { nome: 'Gil', email: `gil.${suf}@girostock.local`, perfil: 'Gerente', location_id: L1, permissoes: { FecharCaixa: true } }, ADM);
check('admin concede FecharCaixa ao gerente', perm.s === 200 && perm.j.permissoes?.FecharCaixa === true, perm);
check('gerente passa a ter a area FecharCaixa', (await api('GET', '/auth/me', null, ger.tok)).j.areas.FecharCaixa === true);
await api('PATCH', `/users/${ger.id}`, { permissoes: { FecharCaixa: false } }, ADM);
check('permissao retirada: gerente volta a nao fechar -> 403', (await fechar(ger.tok, { valor_informado: 130 })).s === 403);
check('caixa continua aberto depois das recusas', (await api('GET', `/cash-sessions/current?terminal_id=${T1}`, null, ana.tok)).j?.id === S1);

console.log('\n# 2. Relatorio por funcionario');
const rel = (tok) => api('GET', '/reports/funcionarios', null, tok);
check('gerente nao ve o relatorio -> 403', (await rel(ger.tok)).s === 403);
check('operador nao ve o relatorio -> 403', (await rel(ana.tok)).s === 403);
let r = (await rel(ADM)).j;
let ta = r.turnos.find((t) => t.sessao_id === S1 && t.operador_id === ana.id);
let tb = r.turnos.find((t) => t.sessao_id === S1 && t.operador_id === bia.id);
check('Ana: 2 vendas, R$ 30,00 (20 dinheiro + 10 pix), abriu o caixa, em aberto', ta && ta.vendas === 2 && cent(ta.total) === 3000 && cent(ta.dinheiro) === 2000 && cent(ta.pix) === 1000 && ta.abriu && ta.em_aberto && !ta.saida, ta);
check('Bia: 1 venda mista, R$ 30,00 (10 dinheiro + 20 credito), nao abriu', tb && tb.vendas === 1 && cent(tb.total) === 3000 && cent(tb.dinheiro) === 1000 && cent(tb.cartao_credito) === 2000 && !tb.abriu, tb);

console.log('\n# 3. Fechamento com a senha do admin no PDV');
const ok = await fechar(ana.tok, { valor_informado: 130, autorizacao: { usuario_id: ADM_ID, senha: 'admin123' } });
check('fecha: esperado 130,00, diferenca 0, fechado_por = admin', ok.s === 200 && cent(ok.j.valor_esperado_fechamento) === 13000 && cent(ok.j.diferenca) === 0 && ok.j.resumo.fechado_por === lgAdm.usuario.nome, ok);
r = (await rel(ADM)).j;
ta = r.turnos.find((t) => t.sessao_id === S1 && t.operador_id === ana.id);
tb = r.turnos.find((t) => t.sessao_id === S1 && t.operador_id === bia.id);
check('turno de quem abriu: entrada/saida = abertura/fechamento', ta && ta.saida && !ta.em_aberto && ta.inicio === ok.j.resumo.aberto_em && ta.saida === ok.j.resumo.fechado_em, ta);
check('turno de quem nao abriu: primeira/ultima venda', tb && tb.inicio === tb.saida && !!tb.saida, tb);
const vendas = (await api('GET', `/sales?cash_session_id=${S1}&operador_id=${bia.id}&status=todas`, null, ADM)).j;
check('lista de vendas do funcionario', Array.isArray(vendas) && vendas.length === 1 && vendas[0].id === v3.j.id, vendas);

console.log('\n# 4. Caixa aberto fora do periodo e fechamento direto pelo admin');
const T2 = await term('Caixa B');
const S2 = (await api('POST', '/cash-sessions', { terminal_id: T2, valor_inicial: 0 }, bia.tok)).j.id;
r = (await api('GET', '/reports/funcionarios?data_inicio=2020-01-01&data_fim=2020-01-31', null, ADM)).j;
check('periodo antigo: sem turnos, mas o caixa aberto aparece para fechar', r.turnos.length === 0 && r.abertos_fora.some((t) => t.sessao_id === S2), r);
r = (await rel(ADM)).j;
check('turno sem nenhuma venda aparece para quem abriu', r.turnos.some((t) => t.sessao_id === S2 && t.vendas === 0), r.turnos.length);
const dir = await api('POST', `/cash-sessions/${S2}/close`, { valor_informado: 0 }, ADM);
check('admin logado fecha sem senha', dir.s === 200, dir);

console.log('\n# 5. Novidades: so o administrador, lida uma vez');
// Novidades: qualquer usuario da empresa guarda o que ja leu (a tela so mostra o que a permissao dele alcanca).
check('gerente e operador tambem guardam o que ja leram (200)', (await api('GET', '/novidades/vista', null, ger.tok)).s === 200 && (await api('GET', '/novidades/vista', null, ana.tok)).s === 200);
check('admin ainda nao leu', (await api('GET', '/novidades/vista', null, ADM)).j.vista === null);
check('marca como lida', (await api('POST', '/novidades/vista', { id: 'fechamento-caixa-2026-12' }, ADM)).s === 204 && (await api('GET', '/novidades/vista', null, ADM)).j.vista === 'fechamento-caixa-2026-12');

await db.end();
console.log('\n# Gerente com a permissao fecha sem senha');
await api('PATCH', `/users/${ger.id}`, { permissoes: { FecharCaixa: true } }, ADM);
const T9 = await term('Caixa do gerente');
const S9 = (await api('POST', '/cash-sessions', { terminal_id: T9, valor_inicial: 50 }, ger.tok)).j.id;
const f9 = await api('POST', `/cash-sessions/${S9}/close`, { valor_informado: 50 }, ger.tok);
check('gerente com a permissao fecha o proprio caixa -> 200', f9.s === 200 && cent(f9.j.diferenca) === 0, f9);
console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
