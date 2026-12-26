import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useToast } from '../../context/UiContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { temModulo } from '../../utils/permissions';
import { Vazio } from '../../components/ui.jsx';
import { brl, qtd } from '../../utils/format';
import { baixarCsv, numeroCsv } from '../../utils/csv';
import { Barras } from '../financeiro/util.jsx';

const AGRUPAMENTOS = [
  ['loja', 'Por loja'], ['operador', 'Por operador'], ['canal', 'Por canal de venda'], ['categoria', 'Por categoria'],
  ['produto', 'Por produto'], ['pagamento', 'Por forma de pagamento'], ['categoria_pagamento', 'Categoria × pagamento'], ['dia_semana', 'Por dia da semana'], ['hora', 'Por horário'], ['dia', 'Por dia'],
];
const PAGAMENTO = { pix: 'Pix', cartao_credito: 'Cartão de crédito', cartao_debito: 'Cartão de débito', dinheiro: 'Dinheiro', online: 'Pago online (apps)' };
const diaBR = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
// Subir e bom (verde) na maioria; em descontos e cancelamentos (ruim = true) subir e ruim.
const variacao = (v, pp = false, ruim = false) => {
  if (v === null || v === undefined) return <span className="muted">sem comparação</span>;
  const melhor = ruim ? v < 0 : v > 0;
  const cor = v === 0 ? 'var(--muted)' : melhor ? 'var(--ok)' : 'var(--err)';
  return <span style={{ color: cor, fontWeight: 700 }}>{v > 0 ? '▲' : v < 0 ? '▼' : '='} {Math.abs(v).toLocaleString('pt-BR')}{pp ? ' p.p.' : '%'}</span>;
};
const sufixoHora = (query) => (query.get('hora_inicio') || query.get('hora_fim') ? `_${(query.get('hora_inicio') || '00:00').replace(':', 'h')}-${(query.get('hora_fim') || '24:00').replace(':', 'h')}${query.get('modo_hora') === 'continuo' ? '_continuo' : ''}` : '');
const nomeArq = (base, query) => `${base}_${query.get('data_inicio') || 'inicio'}_a_${query.get('data_fim') || 'hoje'}${sufixoHora(query)}.csv`;

// Cores das partes (paleta categorica validada para daltonismo nos dois temas: --serie-1..6 em styles.css). A cor segue a
// forma de pagamento (Pix e sempre a mesma cor); nas categorias, a ordem de tamanho. Mais de 6 partes: o resto vira "Outros".
const COR_FORMA = { pix: 1, dinheiro: 2, cartao_credito: 3, cartao_debito: 4, online: 5 };
const MAX_PARTES = 6;
function partesDe(itens, corDe) {
  const ord = [...itens].filter((x) => x.valor > 0).sort((a, b) => b.valor - a.valor);
  const total = ord.reduce((t, x) => t + x.valor, 0);
  let lista = ord;
  if (ord.length > MAX_PARTES) {
    const resto = ord.slice(MAX_PARTES - 1);
    lista = [...ord.slice(0, MAX_PARTES - 1), { chave: '__outros', nome: `Outros (${resto.length})`, valor: resto.reduce((t, x) => t + x.valor, 0), outros: true }];
  }
  return lista.map((x, i) => ({ ...x, cor: x.outros ? 'var(--serie-outros)' : `var(--serie-${corDe ? corDe(x, i) : i + 1})`, pct: total > 0 ? (x.valor / total) * 100 : 0 }));
}
const pctBR = (v) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

// Barra dividida em partes (como se divide o total) com legenda: nome, valor e % de cada parte. O tooltip mostra o mesmo.
function BarraDivisao({ partes, titulo, fina = false, legenda = true }) {
  if (!partes.length) return null;
  return (
    <figure className={`rel-divisao ${fina ? 'fina' : ''}`} aria-label={titulo}>
      <div className="rel-divisao-barra" role="img" aria-label={partes.map((p) => `${p.nome}: ${pctBR(p.pct)}`).join(', ')}>
        {partes.map((p) => (
          <span key={p.chave} className="rel-divisao-parte" style={{ flexGrow: Math.max(p.pct, 0.0001), background: p.cor }} title={`${p.nome}: ${brl(p.valor)} (${pctBR(p.pct)})`} />
        ))}
      </div>
      {legenda && (
        <figcaption className="rel-divisao-legenda">
          {partes.map((p) => (
            <span key={p.chave} className="rel-divisao-item"><i style={{ background: p.cor }} aria-hidden="true" /><b>{p.nome}</b> {brl(p.valor)} · {pctBR(p.pct)}</span>
          ))}
        </figcaption>
      )}
    </figure>
  );
}

// Vendas comparadas por loja, operador, canal, categoria, produto, forma, dia da semana, horario ou dia.
export function AbaComparativos({ query }) {
  const { user } = useAuth();
  const grupos = temModulo(user, 'eventos') ? [...AGRUPAMENTOS, ['evento', 'Por evento']] : AGRUPAMENTOS;
  const toast = useToast();
  const [por, setPor] = useState('loja');
  const [d, setD] = useState(null);
  useEffect(() => {
    setD(null);
    if (por === 'categoria_pagamento') return;
    const q = new URLSearchParams(query);
    q.set('por', por);
    api.get(`/reports/comparativo?${q}`).then(setD).catch((err) => toast.erro(err));
  }, [query, por, toast]);
  const nome = (l) => (por === 'pagamento' ? PAGAMENTO[l.nome] || l.nome : por === 'dia' ? diaBR(l.nome) : l.nome);
  const porItem = por === 'categoria' || por === 'produto';
  const serie = por === 'hora' || por === 'dia_semana' || por === 'dia';
  function exportar() {
    baixarCsv(nomeArq(`vendas_${por}`, query),
      ['Grupo', 'Vendas', porItem ? 'Quantidade' : 'Itens', 'Total', 'Participação %', 'Custo', 'Lucro bruto', 'Margem %', ...(porItem ? [] : ['Ticket médio', 'Descontos', 'Canceladas'])],
      d.linhas.map((l) => [nome(l), l.vendas, numeroCsv(l.itens), numeroCsv(l.total), numeroCsv(l.participacao), numeroCsv(l.custo), numeroCsv(l.lucro), numeroCsv(l.margem), ...(porItem ? [] : [numeroCsv(l.ticket), numeroCsv(l.descontos), l.canceladas])]));
  }
  const chips = (
    <div className="es-chips" role="group" aria-label="Agrupar por">
      {grupos.map(([id, n]) => <button key={id} type="button" className={`es-chip ${por === id ? 'on' : ''}`} aria-pressed={por === id} onClick={() => setPor(id)}>{n}</button>)}
    </div>
  );
  if (por === 'categoria_pagamento') return <div className="form-stack">{chips}<CategoriaPagamento query={query} /></div>;
  const divisao = d && (por === 'categoria' || por === 'pagamento') && d.linhas.length > 1
    ? partesDe(d.linhas.map((l) => ({ chave: l.chave, nome: nome(l), valor: l.total })), por === 'pagamento' ? (x) => COR_FORMA[x.chave] || 6 : null)
    : null;
  return (
    <div className="form-stack">
      {chips}
      <div className="card">
        {!d ? <p className="muted">Calculando…</p> : d.linhas.length === 0 ? <Vazio>Sem vendas no período.</Vazio> : (
          <>
            <div className="ped-head" style={{ marginBottom: 6 }}>
              <h3 style={{ margin: 0 }}>{grupos.find((a) => a[0] === por)[1]} · {brl(d.total)}</h3>
              <button type="button" className="btn-link" onClick={exportar}>Exportar CSV</button>
            </div>
            {porItem && <p className="form-hint" style={{ marginTop: 0 }}>Valor dos itens, antes do desconto dado na venda inteira.</p>}
            {divisao && <BarraDivisao partes={divisao} titulo={`Como o total se divide ${por === 'pagamento' ? 'entre as formas de pagamento' : 'entre as categorias'}`} />}
            {serie && d.linhas.length > 1 && (
              <Barras titulo="Total vendido" altura={120} dados={d.linhas.map((l) => ({ chave: l.chave, valor: l.total, nome: nome(l) }))} rotulo={(x) => x.nome} />
            )}
            <div className="tabela-wrap">
              <table className="tabela-cartoes rel-comp">
                <thead>
                  <tr>
                    <th>{grupos.find((a) => a[0] === por)[1].replace('Por ', '').replace(/^./, (c) => c.toUpperCase())}</th>
                    <th className="num">Vendas</th><th className="num">{porItem ? 'Quantidade' : 'Itens'}</th><th className="num">Total</th><th>Participação</th>
                    {!porItem && <th className="num">Ticket médio</th>}<th className="num">Lucro bruto</th><th className="num">Margem</th>
                    {!porItem && <th className="num">Canceladas</th>}
                  </tr>
                </thead>
                <tbody>
                  {d.linhas.map((l) => (
                    <tr key={l.chave}>
                      <td><b>{nome(l)}</b></td>
                      <td className="num">{l.vendas}</td>
                      <td className="num">{qtd(l.itens)}</td>
                      <td className="num"><b>{brl(l.total)}</b></td>
                      <td><div className="rel-part" title={`${l.participacao}%`}><span className="rel-trilha"><i style={{ width: `${Math.min(100, l.participacao)}%` }} /></span><span>{l.participacao.toLocaleString('pt-BR')}%</span></div></td>
                      {!porItem && <td className="num">{brl(l.ticket)}</td>}
                      <td className="num">{brl(l.lucro)}</td>
                      <td className="num">{l.margem.toLocaleString('pt-BR')}%</td>
                      {!porItem && <td className="num">{l.canceladas ? <span style={{ color: 'var(--err)' }}>{l.canceladas} ({brl(l.total_cancelado)})</span> : '—'}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Categoria x forma de pagamento: uma linha por categoria, uma coluna por forma; cada linha com a sua divisao (barra fina).
function CategoriaPagamento({ query }) {
  const toast = useToast();
  const [d, setD] = useState(null);
  useEffect(() => { setD(null); api.get(`/reports/categoria-pagamento?${query}`).then(setD).catch((err) => toast.erro(err)); }, [query, toast]);
  if (!d) return <div className="card"><p className="muted">Calculando…</p></div>;
  if (!d.linhas.length) return <div className="card"><Vazio>Sem vendas no período.</Vazio></div>;
  const nomeForma = (f) => PAGAMENTO[f] || f;
  const corForma = (f) => `var(--serie-${COR_FORMA[f] || 6})`;
  const partesLinha = (l) => d.formas.map((f) => ({ chave: f, nome: nomeForma(f), valor: l.por_forma[f] || 0, cor: corForma(f) }))
    .filter((x) => x.valor > 0).map((x) => ({ ...x, pct: l.total > 0 ? (x.valor / l.total) * 100 : 0 }));
  function exportar() {
    baixarCsv(nomeArq('vendas_categoria_pagamento', query), ['Categoria', ...d.formas.map(nomeForma), 'Total'],
      [...d.linhas.map((l) => [l.nome, ...d.formas.map((f) => numeroCsv(l.por_forma[f] || 0)), numeroCsv(l.total)]),
        ['Total', ...d.formas.map((f) => numeroCsv(d.totais_forma[f] || 0)), numeroCsv(d.total)]]);
  }
  return (
    <div className="card">
      <div className="ped-head" style={{ marginBottom: 6 }}>
        <h3 style={{ margin: 0 }}>Categoria × forma de pagamento · {brl(d.total)}</h3>
        <button type="button" className="btn-link" onClick={exportar}>Exportar CSV</button>
      </div>
      <p className="form-hint" style={{ marginTop: 0 }}>Quanto de cada categoria foi pago em cada forma. Venda paga em mais de uma forma: o valor dos itens é dividido na proporção do que foi pago em cada forma. Valor dos itens, antes do desconto da venda inteira.</p>
      <div className="rel-divisao-legenda" aria-label="Formas de pagamento">
        {d.formas.map((f) => <span key={f} className="rel-divisao-item"><i style={{ background: corForma(f) }} aria-hidden="true" /><b>{nomeForma(f)}</b></span>)}
      </div>
      <div className="tabela-wrap">
        <table className="tabela-cartoes rel-comp rel-cruz">
          <thead>
            <tr><th>Categoria</th>{d.formas.map((f) => <th key={f} className="num">{nomeForma(f)}</th>)}<th className="num">Total</th><th>Divisão</th></tr>
          </thead>
          <tbody>
            {d.linhas.map((l) => (
              <tr key={l.chave}>
                <td><b>{l.nome}</b></td>
                {d.formas.map((f) => {
                  const v = l.por_forma[f] || 0;
                  return <td key={f} className="num">{v > 0 ? <>{brl(v)}<div className="celula-sub">{pctBR(l.total > 0 ? (v / l.total) * 100 : 0)}</div></> : <span className="muted">—</span>}</td>;
                })}
                <td className="num"><b>{brl(l.total)}</b></td>
                <td className="rel-cruz-barra"><BarraDivisao partes={partesLinha(l)} titulo={`Divisão de ${l.nome} por forma de pagamento`} fina legenda={false} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td><b>Total</b></td>
              {d.formas.map((f) => <td key={f} className="num"><b>{brl(d.totais_forma[f] || 0)}</b><div className="celula-sub">{pctBR(d.total > 0 ? ((d.totais_forma[f] || 0) / d.total) * 100 : 0)}</div></td>)}
              <td className="num"><b>{brl(d.total)}</b></td>
              <td className="rel-cruz-barra"><BarraDivisao partes={partesLinha({ total: d.total, por_forma: d.totais_forma })} titulo="Divisão do total por forma de pagamento" fina legenda={false} /></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

// Indicadores do periodo x periodo anterior de mesmo tamanho.
export function AbaIndicadores({ query }) {
  const toast = useToast();
  const [d, setD] = useState(null);
  useEffect(() => { setD(null); api.get(`/reports/indicadores?${query}`).then(setD).catch((err) => toast.erro(err)); }, [query, toast]);
  if (!d) return <p className="muted">Calculando…</p>;
  const { atual: a, anterior: b, variacao: v } = d;
  const K = ({ t, val, ant, vari, pp, ruim, hero }) => (
    <div className={`ped-kpi ${hero ? 'hero' : ''}`}>
      <small>{t}</small><b>{val}</b>
      <span className="cl-sub">{variacao(vari, pp, ruim)} · antes {ant}</span>
    </div>
  );
  return (
    <div className="form-stack">
      <p className="form-hint" style={{ margin: 0 }}>Período {diaBR(a.de)} a {diaBR(a.ate)} ({a.dias} dia{a.dias > 1 ? 's' : ''}) comparado com {diaBR(b.de)} a {diaBR(b.ate)}.</p>
      <div className="ped-kpis rel-ind" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
        <K hero t="Faturamento" val={brl(a.faturamento)} ant={brl(b.faturamento)} vari={v.faturamento} />
        <K t="Vendas" val={a.vendas} ant={b.vendas} vari={v.vendas} />
        <K t="Ticket médio" val={brl(a.ticket_medio)} ant={brl(b.ticket_medio)} vari={v.ticket_medio} />
        <K t="Lucro bruto" val={brl(a.lucro_bruto)} ant={brl(b.lucro_bruto)} vari={v.lucro_bruto} />
        <K t="Margem bruta" val={`${a.margem.toLocaleString('pt-BR')}%`} ant={`${b.margem.toLocaleString('pt-BR')}%`} vari={v.margem} pp />
        <K t="Itens por venda" val={a.itens_por_venda.toLocaleString('pt-BR')} ant={b.itens_por_venda.toLocaleString('pt-BR')} vari={v.itens_por_venda} />
        <K t="Média por dia" val={brl(a.media_por_dia)} ant={brl(b.media_por_dia)} vari={v.media_por_dia} />
        <K t="Descontos" val={`${brl(a.descontos)} (${a.desconto_pct.toLocaleString('pt-BR')}%)`} ant={brl(b.descontos)} vari={v.desconto_pct} pp ruim />
        <K t="Cancelamentos" val={`${a.canceladas} (${a.cancelamento_pct.toLocaleString('pt-BR')}%)`} ant={b.canceladas} vari={v.cancelamento_pct} pp ruim />
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Destaques do período</h3>
        <div className="ped-linha"><span>Dias com venda</span><b>{a.dias_com_venda} de {a.dias}</b></div>
        <div className="ped-linha"><span>Horário de pico (maior faturamento)</span><b>{a.hora_pico || '—'}</b></div>
        <div className="ped-linha"><span>Melhor dia da semana</span><b>{a.melhor_dia_semana || '—'}</b></div>
        <div className="ped-linha"><span>Custo das mercadorias vendidas</span><b>{brl(a.custo)}</b></div>
        <div className="ped-linha"><span>Total cancelado</span><b>{brl(a.total_cancelado)}</b></div>
        <p className="form-hint">Margem, descontos e cancelamentos comparam em pontos percentuais (p.p.). Para ver por loja ou operador, use os filtros acima.</p>
      </div>
    </div>
  );
}

// Estoque: valor parado em cada loja, abaixo do minimo, produtos sem venda no periodo e curva ABC.
export function AbaEstoque({ query }) {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [ver, setVer] = useState('abc');
  const [fornecedor, setFornecedor] = useState('');
  useEffect(() => {
    setD(null);
    const q = new URLSearchParams();
    for (const k of ['location_id', 'data_inicio', 'data_fim', 'hora_inicio', 'hora_fim', 'modo_hora']) if (query.get(k)) q.set(k, query.get(k));
    api.get(`/reports/estoque?${q}`).then(setD).catch((err) => toast.erro(err));
  }, [query, toast]);
  if (!d) return <p className="muted">Calculando…</p>;
  // Estoque baixo: filtro por fornecedor (para montar o pedido de cada um por fora)
  const SEM = 'Sem fornecedor';
  const fornecedores = [...new Set(d.abaixo_minimo.flatMap((x) => (x.fornecedores.length ? x.fornecedores : [SEM])))].sort((a, b) => a.localeCompare(b));
  const baixos = d.abaixo_minimo.filter((x) => !fornecedor || (fornecedor === SEM ? !x.fornecedores.length : x.fornecedores.includes(fornecedor)));
  function imprimirBaixos() {
    const w = window.open('', '_blank', 'width=900,height=900');
    if (!w) return toast.erro('Libere as janelas (pop-up) do navegador para imprimir');
    const esc = (t) => String(t === null || t === undefined ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Estoque baixo</title><style>
      body{font:13px system-ui,sans-serif;margin:24px;color:#111} h1{font-size:20px;margin:0 0 4px} .sub{color:#555}
      table{width:100%;border-collapse:collapse;margin-top:14px} td,th{border-bottom:1px solid #ccc;padding:6px 4px;text-align:left;vertical-align:top}
      th{font-size:11px;text-transform:uppercase;color:#444} .n{text-align:right;white-space:nowrap} small{color:#666} @page{margin:14mm}</style></head><body>
      <h1>Produtos com estoque baixo</h1>
      <div class="sub">${esc(new Date().toLocaleString('pt-BR'))}${fornecedor ? ` · Fornecedor: ${esc(fornecedor)}` : ''} · ${baixos.length} item(ns)</div>
      <table><tr><th>✔</th><th>Produto</th><th>Fornecedor</th><th>Loja</th><th class="n">Saldo</th><th class="n">Mínimo</th><th class="n">Falta</th></tr>
      ${baixos.map((x) => `<tr><td>☐</td><td><b>${esc(x.nome)}</b><br><small>${esc(x.codigo_interno)} · EAN ${esc(x.barcode)}</small></td><td>${esc(x.fornecedores.join(', ') || '—')}</td><td>${esc(x.loja)}</td>
        <td class="n">${esc(qtd(x.saldo, x.unidade))}</td><td class="n">${esc(qtd(x.estoque_minimo, x.unidade))}</td><td class="n"><b>${esc(qtd(x.falta, x.unidade))}</b></td></tr>`).join('')}
      </table><script>window.print()</script></body></html>`);
    w.document.close();
  }
  function exportar() {
    if (ver === 'abc') baixarCsv(nomeArq('curva_abc', query), ['Classe', 'Produto', 'Código', 'Quantidade', 'Faturamento', 'Participação %', 'Acumulado %'], d.abc.map((x) => [x.classe, x.nome, x.codigo_interno, numeroCsv(x.quantidade), numeroCsv(x.faturamento), numeroCsv(x.participacao), numeroCsv(x.acumulado)]));
    if (ver === 'parados') baixarCsv(nomeArq('estoque_parado', query), ['Produto', 'Código', 'Loja', 'Saldo', 'Valor a custo', 'Última venda'], d.parados.map((x) => [x.nome, x.codigo_interno, x.loja, numeroCsv(x.saldo), numeroCsv(x.valor_parado), x.ultima_venda ? new Date(x.ultima_venda).toLocaleDateString('pt-BR') : 'nunca']));
    if (ver === 'minimo') baixarCsv('estoque_baixo.csv', ['Produto', 'Código', 'Código de barras', 'Categoria', 'Fornecedor', 'Loja', 'Saldo', 'Mínimo', 'Falta'], baixos.map((x) => [x.nome, x.codigo_interno, x.barcode, x.categoria || '', x.fornecedores.join(', '), x.loja, numeroCsv(x.saldo), numeroCsv(x.estoque_minimo), numeroCsv(x.falta)]));
  }
  const corClasse = { A: 'ok', B: 'warn', C: '' };
  return (
    <div className="form-stack">
      <div className="ped-kpis" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
        <div className="ped-kpi hero"><small>Estoque a preço de custo</small><b>{brl(d.totais.valor_custo)}</b><span className="cl-sub">a preço de venda {brl(d.totais.valor_venda)}</span></div>
        <div className="ped-kpi"><small>Abaixo do mínimo</small><b style={d.totais.abaixo_minimo ? { color: 'var(--warn)' } : undefined}>{d.totais.abaixo_minimo}</b><span className="cl-sub">produto(s) por loja</span></div>
        <div className="ped-kpi"><small>Sem venda no período</small><b>{d.totais.parados}</b><span className="cl-sub">{brl(d.totais.valor_parado)} parado</span></div>
        <div className="ped-kpi"><small>Curva A</small><b>{(d.resumo_abc.find((c) => c.classe === 'A') || {}).produtos || 0}</b><span className="cl-sub">produtos que fazem 80% das vendas</span></div>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Estoque por loja</h3>
        <div className="tabela-wrap">
          <table className="tabela-cartoes">
            <thead><tr><th>Loja</th><th className="num">Produtos com saldo</th><th className="num">A preço de custo</th><th className="num">A preço de venda</th><th className="num">Abaixo do mínimo</th></tr></thead>
            <tbody>{d.posicao.map((l) => <tr key={l.id}><td><b>{l.nome}</b></td><td className="num">{l.produtos}</td><td className="num"><b>{brl(l.valor_custo)}</b></td><td className="num">{brl(l.valor_venda)}</td><td className="num">{l.abaixo_minimo || '—'}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="form-hint">Produtos de revenda (lanches com ficha técnica e combos não têm estoque próprio; os insumos ficam em Produtos & Estoque → Insumos).</p>
      </div>
      <div className="card">
        <div className="ped-head" style={{ marginBottom: 6 }}>
          <div className="es-chips" role="group" aria-label="Lista" style={{ margin: 0 }}>
            {[['abc', 'Curva ABC'], ['parados', `Sem venda (${d.parados.length})`], ['minimo', `Abaixo do mínimo (${d.abaixo_minimo.length})`]].map(([id, n]) => <button key={id} type="button" className={`es-chip ${ver === id ? 'on' : ''}`} aria-pressed={ver === id} onClick={() => setVer(id)}>{n}</button>)}
          </div>
          <div className="lv-acoes-linha">
            {ver === 'minimo' && d.abaixo_minimo.length > 0 && (
              <select value={fornecedor} onChange={(e) => setFornecedor(e.target.value)} aria-label="Fornecedor">
                <option value="">Todos os fornecedores</option>
                {fornecedores.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            )}
            {ver === 'minimo' && baixos.length > 0 && <button type="button" className="btn-link" onClick={imprimirBaixos}>Imprimir / PDF</button>}
            <button type="button" className="btn-link" onClick={exportar}>Exportar CSV</button>
          </div>
        </div>
        {ver === 'abc' && (d.abc.length === 0 ? <Vazio>Sem vendas no período.</Vazio> : (
          <>
            <p className="form-hint" style={{ marginTop: 0 }}>Pelo faturamento do período: <b>A</b> = os que somam 80% das vendas (nunca podem faltar), <b>B</b> = os próximos 15%, <b>C</b> = o restante.</p>
            <div className="tabela-wrap">
              <table className="tabela-cartoes">
                <thead><tr><th>Produto</th><th>Classe</th><th className="num">Quantidade</th><th className="num">Faturamento</th><th className="num">Participação</th><th className="num">Acumulado</th></tr></thead>
                <tbody>{d.abc.map((x) => <tr key={x.id}><td><b>{x.nome}</b><div className="celula-sub">{x.codigo_interno}</div></td><td><span className={`ped-pill ${corClasse[x.classe]}`}>{x.classe}</span></td><td className="num">{qtd(x.quantidade, x.unidade)}</td><td className="num"><b>{brl(x.faturamento)}</b></td><td className="num">{x.participacao.toLocaleString('pt-BR')}%</td><td className="num">{x.acumulado.toLocaleString('pt-BR')}%</td></tr>)}</tbody>
              </table>
            </div>
          </>
        ))}
        {ver === 'parados' && (d.parados.length === 0 ? <Vazio>Todos os produtos com saldo venderam no período.</Vazio> : (
          <div className="tabela-wrap">
            <table className="tabela-cartoes">
              <thead><tr><th>Produto</th><th>Loja</th><th className="num">Saldo</th><th className="num">Valor parado (custo)</th><th>Última venda</th></tr></thead>
              <tbody>{d.parados.map((x) => <tr key={`${x.id}-${x.loja}`}><td><b>{x.nome}</b><div className="celula-sub">{x.codigo_interno}</div></td><td>{x.loja}</td><td className="num">{qtd(x.saldo, x.unidade)}</td><td className="num"><b>{brl(x.valor_parado)}</b></td><td>{x.ultima_venda ? new Date(x.ultima_venda).toLocaleDateString('pt-BR') : 'nunca vendeu'}</td></tr>)}</tbody>
            </table>
          </div>
        ))}
        {ver === 'minimo' && (d.abaixo_minimo.length === 0 ? <Vazio>Nenhum produto abaixo do estoque mínimo (o mínimo de cada produto por loja fica em Produtos & Estoque → estoque do produto).</Vazio> : (
          <div className="tabela-wrap">
            <table className="tabela-cartoes">
              <thead><tr><th>Produto</th><th>Fornecedor</th><th>Loja</th><th className="num">Saldo</th><th className="num">Mínimo</th><th className="num">Falta</th></tr></thead>
              <tbody>{baixos.map((x) => <tr key={`${x.id}-${x.loja}`}><td><b>{x.nome}</b><div className="celula-sub">{x.codigo_interno} · EAN {x.barcode}</div></td><td>{x.fornecedores.join(', ') || '—'}</td><td>{x.loja}</td><td className="num">{qtd(x.saldo, x.unidade)}</td><td className="num">{qtd(x.estoque_minimo, x.unidade)}</td><td className="num"><b style={{ color: 'var(--warn)' }}>{qtd(x.falta, x.unidade)}</b></td></tr>)}</tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}
