// Teste unitario das funcoes puras do pagamento misto do PDV (centavos). Roda sem banco nem API:
//   node scripts/teste-pagamento-misto.mjs
const m = await import('../../frontend/src/utils/pagamentoMisto.js');
let pass = 0; let fail = 0;
const check = (n, c, i) => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FALHA ${n} -> ${JSON.stringify(i)}`); } };

console.log('\n# Centavos');
check('paraCentavos: "118,70" "118.7" 118.7 -> 11870', m.paraCentavos('118,70') === 11870 && m.paraCentavos('118.7') === 11870 && m.paraCentavos(118.7) === 11870);
check('sem erro de ponto flutuante: 0,1 + 0,2 = 30 centavos; 33,33 x 3 = 9999; 1,005 -> 101 (meio para cima)', m.paraCentavos(0.1) + m.paraCentavos(0.2) === 30 && m.paraCentavos(33.33) * 3 === 9999 && m.paraCentavos('1,005') === 101);
check('vazio, texto e NaN -> 0', m.paraCentavos('') === 0 && m.paraCentavos('abc') === 0 && m.paraCentavos(undefined) === 0 && m.paraCentavos(NaN) === 0);
check('centParaTexto(6870) = "68,70"; centParaReais(6870) = 68.7', m.centParaTexto(6870) === '68,70' && m.centParaReais(6870) === 68.7);

console.log('\n# Totais (R$ 118,70)');
const total = 11870;
let pags = [];
check('sem lancamentos: falta tudo, pago 0, nao pode confirmar', m.faltaCent(total, pags) === 11870 && m.totalPagoCent(pags) === 0 && !m.podeConfirmarMisto({ totalCent: total, pags }));
const a1 = m.podeAdicionar({ forma: 'dinheiro', valorCent: 5000, recebidoCent: 10000, totalCent: total, pags });
check('1o lancamento: R$ 50,00 em dinheiro recebido R$ 100,00 aceito', a1.ok && a1.pagamento.recebidoCent === 10000, a1);
pags = [a1.pagamento];
check('falta R$ 68,70; troco a devolver R$ 50,00', m.faltaCent(total, pags) === 6870 && m.trocoCent(pags) === 5000);
const a2 = m.podeAdicionar({ forma: 'cartao_credito', valorCent: 6870, recebidoCent: 0, totalCent: total, pags });
check('2o lancamento: R$ 68,70 no credito fecha o total', a2.ok && a2.pagamento.recebidoCent === null, a2);
pags = [...pags, a2.pagamento];
check('total fechado: falta 0, sem excesso, pode confirmar', m.faltaCent(total, pags) === 0 && m.excessoCent(total, pags) === 0 && m.podeConfirmarMisto({ totalCent: total, pags }));
check('troco continua 50,00 (so a parte em dinheiro)', m.trocoCent(pags) === 5000);
const payload = m.pagamentosParaApi(pags);
check('payload da API: reais com 2 casas e valor_recebido SO no dinheiro', JSON.stringify(payload) === '[{"forma":"dinheiro","valor":50,"valor_recebido":100},{"forma":"cartao_credito","valor":68.7}]', payload);

console.log('\n# Erros em linha');
const e = (arg) => m.podeAdicionar({ totalCent: total, pags: [], recebidoCent: 0, ...arg });
check('valor vazio/zero -> "Informe o valor desta forma."', e({ forma: 'pix', valorCent: 0 }).erro === 'Informe o valor desta forma.');
check('pix acima do que falta -> aviso com o valor que falta', /passa do que falta \(R\$ 118,70\)/.test(e({ forma: 'pix', valorCent: 11871 }).erro || ''), e({ forma: 'pix', valorCent: 11871 }));
check('cartao acima do que falta -> bloqueado', !e({ forma: 'cartao_debito', valorCent: 20000 }).ok);
check('dinheiro com recebido menor que o valor -> erro do recebido', e({ forma: 'dinheiro', valorCent: 5000, recebidoCent: 4000 }).erro === 'O valor recebido em dinheiro precisa ser maior ou igual ao valor desta forma.');
check('dinheiro sem recebido: assume recebido = valor (sem troco)', e({ forma: 'dinheiro', valorCent: 5000, recebidoCent: 0 }).pagamento.recebidoCent === 5000);
check('forma invalida -> erro', !e({ forma: 'online', valorCent: 100 }).ok && !e({ forma: 'cheque', valorCent: 100 }).ok);
const seis = Array.from({ length: 6 }, () => ({ forma: 'pix', valorCent: 100, recebidoCent: null }));
check('7a forma -> "No maximo 6 formas por venda."', m.podeAdicionar({ forma: 'pix', valorCent: 100, recebidoCent: 0, totalCent: 100000, pags: seis }).erro === 'No máximo 6 formas por venda.');
check('com o total fechado nao deixa lancar mais', !m.podeAdicionar({ forma: 'pix', valorCent: 100, recebidoCent: 0, totalCent: 11870, pags }).ok);

console.log('\n# Mesma forma repetida e centavos quebrados');
let q = [];
for (const v of [3333, 3333, 3334]) { const r = m.podeAdicionar({ forma: 'cartao_credito', valorCent: v, recebidoCent: 0, totalCent: 10000, pags: q }); if (r.ok) q = [...q, r.pagamento]; }
check('33,33 + 33,33 + 33,34 (2x... 3x credito) fecha R$ 100,00 exatos', q.length === 3 && m.faltaCent(10000, q) === 0 && m.podeConfirmarMisto({ totalCent: 10000, pags: q }));
check('seis formas somando o total confirmam', (() => { const s = [1000, 1000, 1000, 1000, 1000, 5000].map((v, i) => ({ forma: m.FORMAS_PDV[i % 4], valorCent: v, recebidoCent: null })); return m.podeConfirmarMisto({ totalCent: 10000, pags: s }); })());

console.log('\n# Desconto mudou depois dos lancamentos');
check('total cai para R$ 100,00 com R$ 118,70 lancados: excesso R$ 18,70 e NAO confirma', m.excessoCent(10000, pags) === 1870 && !m.podeConfirmarMisto({ totalCent: 10000, pags }));
check('total sobe para R$ 130,00: faltam R$ 11,30 e NAO confirma', m.faltaCent(13000, pags) === 1130 && !m.podeConfirmarMisto({ totalCent: 13000, pags }));
check('total zero nunca confirma', !m.podeConfirmarMisto({ totalCent: 0, pags: [] }));

console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
