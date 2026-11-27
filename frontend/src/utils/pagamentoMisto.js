// Pagamento misto no PDV: tudo em CENTAVOS inteiros (nada de ponto flutuante solto no dinheiro).
// Cada lancamento: { forma, valorCent, recebidoCent } (recebidoCent so no dinheiro: o que o cliente entregou; o excedente vira troco).
export const MAX_FORMAS = 6;
export const FORMAS_PDV = ['pix', 'cartao_credito', 'cartao_debito', 'dinheiro'];

// "12,5" | "12.50" | 12.5 -> 1250 (NaN/vazio -> 0)
export function paraCentavos(valor) {
  if (valor === null || valor === undefined || valor === '') return 0;
  // com virgula, o ponto e separador de milhar ("1.234,50"); sem virgula, o ponto e decimal ("118.7")
  const t = String(valor).trim();
  const n = typeof valor === 'number' ? valor : Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100 + (n < 0 ? -1e-9 : 1e-9));
}
// 1250 -> "12,50" (campo de texto)
export const centParaTexto = (c) => (Math.max(0, c) / 100).toFixed(2).replace('.', ',');
export const centParaReais = (c) => Number((c / 100).toFixed(2));

export const totalPagoCent = (pags) => pags.reduce((s, p) => s + p.valorCent, 0);
export const faltaCent = (totalCent, pags) => Math.max(0, totalCent - totalPagoCent(pags));
export const excessoCent = (totalCent, pags) => Math.max(0, totalPagoCent(pags) - totalCent);
// Troco a devolver: so a parte em dinheiro pode ter recebido a mais.
export const trocoCent = (pags) => pags.reduce((s, p) => s + (p.forma === 'dinheiro' && p.recebidoCent > p.valorCent ? p.recebidoCent - p.valorCent : 0), 0);

const reais = (c) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;

// Valida o proximo lancamento. Devolve { ok, erro, pagamento } (pagamento ja em centavos, com recebido = valor quando nao informado).
export function podeAdicionar({ forma, valorCent, recebidoCent, totalCent, pags }) {
  // forma: as de sempre ('pix'...) ou uma cadastrada ('fp:<id>', ex.: voucher)
  if (!forma || (!FORMAS_PDV.includes(forma) && !String(forma).startsWith('fp:'))) return { ok: false, erro: 'Escolha a forma de pagamento.' };
  if (pags.length >= MAX_FORMAS) return { ok: false, erro: `No máximo ${MAX_FORMAS} formas por venda.` };
  if (!(valorCent > 0)) return { ok: false, erro: 'Informe o valor desta forma.' };
  const falta = faltaCent(totalCent, pags);
  if (falta <= 0) return { ok: false, erro: 'O total já está fechado.' };
  if (valorCent > falta) return { ok: false, erro: `O valor passa do que falta (${reais(falta)}). Só o dinheiro pode ser recebido a mais, e vira troco.` };
  if (forma === 'dinheiro') {
    const recebido = recebidoCent > 0 ? recebidoCent : valorCent;
    if (recebido < valorCent) return { ok: false, erro: 'O valor recebido em dinheiro precisa ser maior ou igual ao valor desta forma.' };
    return { ok: true, erro: null, pagamento: { forma, valorCent, recebidoCent: recebido } };
  }
  return { ok: true, erro: null, pagamento: { forma, valorCent, recebidoCent: null } };
}

// Confirmar no misto: ao menos 1 lancamento, nada faltando e nada passando do total (o desconto pode ter mudado depois).
export function podeConfirmarMisto({ totalCent, pags }) {
  return pags.length >= 1 && totalCent > 0 && faltaCent(totalCent, pags) === 0 && excessoCent(totalCent, pags) === 0;
}

// Corpo de POST /sales: valores em reais com 2 casas; valor_recebido so no dinheiro.
// paraApi (opcional): converte a chave da forma do PDV nos campos da API ({ forma, forma_id }).
export function pagamentosParaApi(pags, paraApi = (f) => ({ forma: f })) {
  return pags.map((p) => ({
    ...paraApi(p.forma), valor: centParaReais(p.valorCent),
    ...(p.forma === 'dinheiro' ? { valor_recebido: centParaReais(p.recebidoCent > 0 ? p.recebidoCent : p.valorCent) } : {}),
  }));
}
