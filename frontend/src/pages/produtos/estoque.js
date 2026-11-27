// Situacao de estoque dos produtos (lista de produtos e modal de estoque).

// Quantas unidades de um produto composto (lanche/receita) ainda dá para vender:
// o menor "disponivel do insumo / qtd por unidade" entre os insumos da receita.
export function darPara(ficha, insumosPorId) {
  if (!ficha || ficha.length === 0) return 0;
  let menor = Infinity;
  for (const item of ficha) {
    const insumo = insumosPorId.get(item.ingredient_id);
    const disponivel = insumo ? Number(insumo.saldo_total) : 0;
    const q = Number(item.quantidade_por_unidade);
    menor = Math.min(menor, q > 0 ? Math.floor(disponivel / q + 1e-9) : 0); // 1e-9: 1,2 / 0,15 da 7,999... em ponto flutuante
  }
  return Number.isFinite(menor) ? menor : 0;
}

export function totalDoProduto(p) {
  return Number(p.saldo_total) || 0;
}

export function saldoNaLoja(p, locationId) {
  const s = (p.saldos_por_local || []).find((x) => x.location_id === locationId);
  return s ? Number(s.saldo) : 0;
}

export function minimoNaLoja(p, locationId) {
  const s = (p.saldos_por_local || []).find((x) => x.location_id === locationId);
  return s ? Number(s.estoque_minimo) : 0;
}

// { cls: 'ok' | 'warn' | 'err', txt, dara }  (dara = so para produto composto)
// ctx (opcional): { produtos, locais } para o combo: "da para N" combos com o estoque das lojas.
export function situacaoProduto(p, insumosPorId, ctx) {
  if (p.e_combo && ctx) {
    const dara = combosPossiveis(p.combo || [], ctx.produtos, ctx.locais, insumosPorId).total;
    return { cls: dara === 0 ? 'err' : dara <= 3 ? 'warn' : 'ok', txt: `dá para ${dara}`, dara };
  }
  if (p.tem_ficha_tecnica) {
    const dara = darPara(p.ficha, insumosPorId);
    if (dara === 0) return { cls: 'err', txt: 'falta insumo', dara };
    return { cls: dara <= 5 ? 'warn' : 'ok', txt: `dá para ${dara}`, dara };
  }
  if (totalDoProduto(p) === 0) return { cls: 'err', txt: 'sem estoque' };
  if ((p.saldos_por_local || []).some((s) => s.abaixo_minimo)) return { cls: 'warn', txt: 'baixo' };
  return { cls: 'ok', txt: 'ok' };
}

// Situacao de uma loja especifica (aba "Saldo por loja" do modal de estoque).
export function situacaoNaLoja(p, locationId) {
  const s = (p.saldos_por_local || []).find((x) => x.location_id === locationId);
  const saldo = s ? Number(s.saldo) : 0;
  if (saldo === 0) return { cls: 'err', txt: 'sem estoque' };
  if (s && s.abaixo_minimo) return { cls: 'warn', txt: 'abaixo do mínimo' };
  return { cls: 'ok', txt: 'ok' };
}

// ---------- Combos: quantos combos dá para montar com o estoque de hoje ----------
// O combo nao tem estoque proprio: cada venda baixa os produtos dele. Em cada loja, o combo "da para" o menor
// (estoque do produto na loja / quantidade no combo) entre os produtos; lanche usa os insumos da receita na loja.
// O total e a soma das lojas (o estoque de uma loja nao completa o combo de outra).
function insumoNaLoja(insumo, locationId) {
  const s = (insumo && insumo.saldos_por_local || []).find((x) => x.location_id === locationId);
  return s ? Number(s.saldo) : 0;
}
function unidadesNaLoja(p, locationId, insumosPorId) {
  if (p.tem_ficha_tecnica && !p.e_combo) {
    if (!p.ficha || p.ficha.length === 0) return 0;
    let menor = Infinity;
    for (const f of p.ficha) {
      const q = Number(f.quantidade_por_unidade);
      menor = Math.min(menor, q > 0 ? Math.floor(insumoNaLoja(insumosPorId.get(f.ingredient_id), locationId) / q + 1e-9) : 0);
    }
    return Number.isFinite(menor) ? menor : 0;
  }
  return saldoNaLoja(p, locationId);
}

// itens: [{ product_id, quantidade }]. Devolve { total, porLoja: [{ location_id, nome, combos, limitante }], linhas: [{ product_id, disponivel, daPara, sobra }] }
export function combosPossiveis(itens, produtos, locais, insumosPorId = new Map()) {
  const validos = itens.map((i) => ({ ...i, q: Number(i.quantidade || 0), p: produtos.find((x) => x.id === i.product_id) })).filter((i) => i.p && i.q > 0);
  if (!validos.length) return { total: 0, porLoja: [], linhas: [] };
  const porLoja = locais.map((l) => {
    let combos = Infinity;
    let limitante = null;
    for (const i of validos) {
      const disp = unidadesNaLoja(i.p, l.id, insumosPorId);
      const d = Math.floor(disp / i.q + 1e-9);
      if (d < combos) { combos = d; limitante = { nome: i.p.nome, disponivel: disp, quantidade: i.q, unidade: i.p.unidade }; }
    }
    return { location_id: l.id, nome: l.nome, combos: Number.isFinite(combos) ? combos : 0, limitante };
  });
  const total = porLoja.reduce((s, l) => s + l.combos, 0);
  const linhas = validos.map((i) => {
    const disponivel = locais.reduce((s, l) => s + unidadesNaLoja(i.p, l.id, insumosPorId), 0);
    const daPara = locais.reduce((s, l) => s + Math.floor(unidadesNaLoja(i.p, l.id, insumosPorId) / i.q + 1e-9), 0);
    return { product_id: i.product_id, disponivel, daPara, lanche: !!i.p.tem_ficha_tecnica };
  });
  return { total, porLoja, linhas };
}
