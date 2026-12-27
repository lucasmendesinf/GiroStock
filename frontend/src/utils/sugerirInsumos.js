// Sugere os insumos da receita a partir da descricao do lanche (ex.: a que veio do cardapio do iFood):
// "Pão brioche, 2 carnes, bacon, ovo e queijo" -> pao (1), carne (2 porcoes), bacon, ovo, queijo.
// So sugere insumos JA cadastrados; o que nao achou volta em "semInsumo" para a pessoa cadastrar ou ignorar.
// Quantidade: insumo em unidade (UN) recebe a contagem do texto (ou 1); em peso/volume fica para a pessoa informar.

const NUMEROS = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, meio: 0.5, meia: 0.5, duplo: 2, dupla: 2, triplo: 3, tripla: 3 };
// palavras que nao identificam insumo
const VAZIAS = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'sem', 'e', 'ou', 'a', 'o', 'as', 'os', 'em', 'no', 'na', 'ao', 'molho', 'fatia', 'fatias', 'porcao', 'porcoes',
  'unidade', 'unidades', 'grande', 'pequeno', 'pequena', 'medio', 'media', 'especial', 'artesanal', 'caseiro', 'caseira', 'fresco', 'fresca', 'gramas', 'g', 'ml', 'extra', 'todo', 'toda']);
// mesmo insumo com outro nome (em forma normalizada e no singular)
const SINONIMOS = {
  carne: ['hamburguer', 'hamburger', 'burguer', 'burger', 'blend', 'smash'],
  hamburguer: ['carne', 'blend', 'burguer', 'burger', 'smash'],
  pao: ['brioche', 'bun'],
  queijo: ['mussarela', 'muçarela', 'mucarela', 'prato', 'cheddar'],
  mussarela: ['queijo', 'mucarela'],
  presunto: ['fiambre'],
  ovo: ['ovos'],
  maionese: ['maio'],
  refrigerante: ['refri'],
  batata: ['fritas'],
  frango: ['chicken'],
};

export const normal = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// singular simples (carnes -> carne, paes -> pao, hamburgueres -> hamburguer)
function singular(p) {
  if (p.length <= 3) return p;
  if (p.endsWith('aes') || p.endsWith('oes')) return `${p.slice(0, -3)}ao`;
  if (p.endsWith('res') || p.endsWith('zes') || p.endsWith('les')) return p.slice(0, -2);
  if (p.endsWith('s')) return p.slice(0, -1);
  return p;
}
const palavras = (t) => normal(t).split(/[^a-z0-9]+/).filter(Boolean).map(singular);

// Partes da descricao: "pão, 2 carnes, bacon e queijo" -> ["pão", "2 carnes", "bacon", "queijo"]
function partes(descricao) {
  return String(descricao || '')
    .split(/[,;\n/+•·|]|\s+e\s+|\s+com\s+/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

// Quantas vezes o insumo entra: "2 carnes", "duas fatias", "carne dupla" (numero seguido de g/kg/ml/l e medida, nao contagem)
function contagem(trecho) {
  const t = normal(trecho);
  for (const m of t.matchAll(/(\d+(?:[.,]\d+)?)\s*(kg|g|ml|l|x)?\b/g)) if (!m[2] || m[2] === 'x') return Number(m[1].replace(',', '.'));
  for (const w of t.split(/[^a-z]+/)) if (NUMEROS[w]) return NUMEROS[w];
  return 1;
}

// "hambúrguer 150g" com insumo em G -> 150 (vezes a contagem: "2 carnes de 150g" -> 300); kg/L convertidos.
function medida(trecho, un, vezes) {
  const m = normal(trecho).match(/(\d+(?:[.,]\d+)?)\s*(kg|g|ml|l)\b/);
  if (!m) return null;
  const v = Number(m[1].replace(',', '.'));
  const de = m[2];
  const fator = { G: { g: 1, kg: 1000 }, KG: { g: 0.001, kg: 1 }, ML: { ml: 1, l: 1000 }, L: { ml: 0.001, l: 1 } }[un];
  if (!fator || !fator[de]) return null;
  return Number((v * fator[de] * vezes).toFixed(3));
}

// Pontua o insumo para o trecho: palavras do nome do insumo que aparecem no trecho (ou sinonimos).
function pontos(insumo, termos) {
  const nomeIns = palavras(insumo.nome).filter((w) => !VAZIAS.has(w));
  if (nomeIns.length === 0) return 0;
  let p = 0;
  for (const w of nomeIns) {
    if (termos.has(w)) p += 2;
    else if ((SINONIMOS[w] || []).some((s) => termos.has(singular(normal(s))))) p += 1;
  }
  // nome do insumo todo presente vale mais; palavras do insumo que nao aparecem pesam contra (ex.: "Queijo cheddar" x "queijo")
  const faltam = nomeIns.filter((w) => !termos.has(w) && !(SINONIMOS[w] || []).some((s) => termos.has(singular(normal(s))))).length;
  return p > 0 ? p - faltam * 0.5 : 0;
}

export function sugerirInsumos(descricao, insumos, jaNaReceita = []) {
  const ativos = (insumos || []).filter((i) => i.ativo !== false && !jaNaReceita.includes(i.id));
  const sugestoes = [];
  const semInsumo = [];
  const usados = new Set();
  for (const trecho of partes(descricao)) {
    const termos = new Set(palavras(trecho).filter((w) => !VAZIAS.has(w) && !/^\d/.test(w)));
    if (termos.size === 0) continue;
    let melhor = null;
    let melhorP = 0;
    for (const ins of ativos) {
      if (usados.has(ins.id)) continue;
      const p = pontos(ins, termos);
      if (p > melhorP || (p === melhorP && melhor && ins.nome.length < melhor.nome.length)) { melhor = ins; melhorP = p; }
    }
    if (melhor && melhorP > 0) {
      usados.add(melhor.id);
      const n = contagem(trecho);
      const un = String(melhor.unidade || '').toUpperCase();
      sugestoes.push({ ingredient_id: melhor.id, nome: melhor.nome, unidade: melhor.unidade, trecho, vezes: n, quantidade: un === 'UN' ? n : medida(trecho, un, n) });
    } else {
      semInsumo.push(trecho);
    }
  }
  return { sugestoes, semInsumo };
}
