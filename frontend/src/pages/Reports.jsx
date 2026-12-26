import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { api } from '../api/client';
import { useToast, useConfirm } from '../context/UiContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { Field, Modal, Paginacao, Vazio } from '../components/ui.jsx';
import Cupom, { imprimirCupom, configDaVenda } from '../components/Cupom.jsx';
import { brl, dataHora, isoLocal, pct, qtd, FORMA_PAGAMENTO } from '../utils/format';
import { baixarCsv, numeroCsv } from '../utils/csv';
import { AbaComparativos, AbaEstoque, AbaIndicadores } from './relatorios/Avancados.jsx';
import AbaEventos from './relatorios/AbaEventos.jsx';
import AbaFuncionarios from './relatorios/AbaFuncionarios.jsx';
import CancelarVendaModal from '../components/CancelarVendaModal.jsx';
import { TicketCaixa, imprimirFechamento } from '../components/FechamentoCaixa.jsx';
import { temModulo } from '../utils/permissions';

const LIMITE = 30;

// Periodos rapidos (datas locais, inclusivas).
function periodo(tipo) {
  const hoje = new Date();
  const d = (y, m, dia) => isoLocal(new Date(y, m, dia));
  const [y, m, dia] = [hoje.getFullYear(), hoje.getMonth(), hoje.getDate()];
  switch (tipo) {
    case 'hoje': return { data_inicio: d(y, m, dia), data_fim: d(y, m, dia) };
    case 'ontem': return { data_inicio: d(y, m, dia - 1), data_fim: d(y, m, dia - 1) };
    case '7dias': return { data_inicio: d(y, m, dia - 6), data_fim: d(y, m, dia) };
    case 'mes': return { data_inicio: d(y, m, 1), data_fim: d(y, m, dia) };
    case 'mes_passado': return { data_inicio: d(y, m - 1, 1), data_fim: d(y, m, 0) };
    default: return null;
  }
}
const diaBR = (iso) => (iso ? iso.split('-').reverse().slice(0, 2).join('/') : '');
// Explica o filtro de horario em uma frase (o que entra na conta).
function textoHorario(datas, h) {
  const hi = h.hora_inicio || '00:00';
  const hf = h.hora_fim || '24:00';
  const ini = diaBR(datas.data_inicio);
  const fim = diaBR(datas.data_fim);
  const umDia = !datas.data_fim || datas.data_inicio === datas.data_fim;
  const vira = h.hora_inicio && h.hora_fim && h.hora_fim <= h.hora_inicio;
  if (h.modo_hora === 'continuo') {
    if (umDia) return `De ${ini} às ${hi} até ${vira ? 'o dia seguinte às ' : ''}${hf}.`;
    return `Tudo de ${ini} às ${hi} até ${fim} às ${hf}, sem parar.`;
  }
  if (umDia) return `Só o que aconteceu entre ${hi} e ${hf}${vira ? ' (passando da meia-noite)' : ''} de ${ini}.`;
  return `Em cada dia de ${ini} a ${fim}, só o que aconteceu entre ${hi} e ${hf}${vira ? ' (a madrugada conta como a noite anterior)' : ''}.`;
}
const ABAS = [['vendas', 'Vendas'], ['comparativos', 'Comparativos'], ['indicadores', 'Indicadores'], ['estoque', 'Estoque'], ['eventos', 'Eventos'], ['caixas', 'Fechamentos de caixa'], ['funcionarios', 'Fechamento por funcionário']];
const PERIODOS = [['hoje', 'Hoje'], ['ontem', 'Ontem'], ['7dias', '7 dias'], ['mes', 'Este mês'], ['mes_passado', 'Mês passado'], ['personalizado', 'Período...']];

// Nome do arquivo com o periodo filtrado, ex.: vendas_2026-10-01_a_2026-10-07.csv
function nomeCsv(base, query) {
  const ini = query.get('data_inicio');
  const fim = query.get('data_fim');
  const hi = query.get('hora_inicio');
  const hf = query.get('hora_fim');
  const hora = hi || hf ? `_${(hi || '00:00').replace(':', 'h')}-${(hf || '24:00').replace(':', 'h')}${query.get('modo_hora') === 'continuo' ? '_continuo' : ''}` : '';
  return `${base}${ini || fim ? `_${ini || 'inicio'}_a_${fim || 'hoje'}` : ''}${hora}.csv`;
}

export default function Reports() {
  const toast = useToast();
  const { user: usuario } = useAuth();
  const abas = ABAS.filter(([id]) => (id !== 'eventos' || temModulo(usuario, 'eventos')) && (id !== 'funcionarios' || usuario.perfil === 'Administrador'));
  const { state: destino } = useLocation(); // link direto para uma aba (ex.: botao da janela de novidades)
  const [aba, setAba] = useState((destino && destino.aba) || 'vendas');
  useEffect(() => { if (destino && destino.aba) setAba(destino.aba); }, [destino]);
  const [locations, setLocations] = useState([]);
  const [users, setUsers] = useState([]);
  const [tipoPeriodo, setTipoPeriodo] = useState('hoje');
  const [datas, setDatas] = useState(periodo('hoje'));
  // Horario: dia inteiro (padrao) ou de uma hora a outra, em cada dia ("faixa") ou corrido do inicio ao fim ("continuo")
  const [horario, setHorario] = useState({ ativo: false, hora_inicio: '', hora_fim: '', modo_hora: 'faixa' });
  const [filtros, setFiltros] = useState({ location_id: '', operador_id: '', forma_pagamento: '', status: '' });
  const [vendaId, setVendaId] = useState(null);
  const [cupom, setCupom] = useState(null);

  useEffect(() => {
    api.get('/locations').then(setLocations).catch((err) => toast.erro(err));
    api.get('/users').then(setUsers).catch(() => setUsers([]));
  }, [toast]);

  function escolherPeriodo(tipo) {
    setTipoPeriodo(tipo);
    if (tipo !== 'personalizado') setDatas(periodo(tipo));
  }

  const query = useMemo(() => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filtros, ...datas })) if (v) params.set(k, v);
    if (horario.ativo && (horario.hora_inicio || horario.hora_fim)) {
      if (horario.hora_inicio) params.set('hora_inicio', horario.hora_inicio);
      if (horario.hora_fim) params.set('hora_fim', horario.hora_fim);
      params.set('modo_hora', horario.modo_hora);
    }
    return params;
  }, [filtros, datas, horario]);
  // Situacao (concluida/cancelada) so vale para a lista de vendas: os outros relatorios ja separam as canceladas.
  const querySemSituacao = useMemo(() => {
    const p = new URLSearchParams(query);
    p.delete('status');
    return p;
  }, [query]);
  const comVendedor = aba === 'vendas' || aba === 'comparativos' || aba === 'indicadores';

  return (
    <div className="page">
      <div className="page-header">
        <h2>Relatórios</h2>
        <div className="segmentado rel-abas">
          {abas.map(([id, nome]) => <button key={id} type="button" className={aba === id ? 'ativo' : ''} aria-pressed={aba === id} onClick={() => setAba(id)}>{nome}</button>)}
        </div>
      </div>

      <div className="card">
        <div className="periodo-rapido">
          {PERIODOS.map(([id, label]) => (
            <button key={id} type="button" className={`btn-link ${tipoPeriodo === id ? 'ativo' : ''}`} onClick={() => escolherPeriodo(id)}>{label}</button>
          ))}
        </div>
        <div className="filtros" style={{ marginTop: '12px' }}>
          {tipoPeriodo === 'personalizado' && (
            <>
              <Field label="De" style={{ flex: '0 0 170px' }}><input type="date" value={datas.data_inicio || ''} onChange={(e) => setDatas({ ...datas, data_inicio: e.target.value })} /></Field>
              <Field label="Até" style={{ flex: '0 0 170px' }}><input type="date" value={datas.data_fim || ''} onChange={(e) => setDatas({ ...datas, data_fim: e.target.value })} /></Field>
            </>
          )}
          <Field label="Loja" style={{ flex: '0 1 200px' }}>
            <select value={filtros.location_id} onChange={(e) => setFiltros({ ...filtros, location_id: e.target.value })}>
              <option value="">Todas</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          </Field>
          {comVendedor && (
            <>
              {users.length > 0 && (
                <Field label="Operador" style={{ flex: '0 1 200px' }}>
                  <select value={filtros.operador_id} onChange={(e) => setFiltros({ ...filtros, operador_id: e.target.value })}>
                    <option value="">Todos</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
                  </select>
                </Field>
              )}
              <Field label="Pagamento" style={{ flex: '0 1 200px' }}>
                <select value={filtros.forma_pagamento} onChange={(e) => setFiltros({ ...filtros, forma_pagamento: e.target.value })}>
                  <option value="">Todas</option>
                  {Object.entries(FORMA_PAGAMENTO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
            </>
          )}
          {aba === 'vendas' && (
            <Field label="Situação" style={{ flex: '0 1 180px' }}>
              <select value={filtros.status} onChange={(e) => setFiltros({ ...filtros, status: e.target.value })}>
                <option value="">Todas</option>
                <option value="concluida">Concluídas</option>
                <option value="cancelada">Canceladas</option>
              </select>
            </Field>
          )}
        </div>
        <div className="filtros rel-horario" style={{ marginTop: '12px' }}>
          <Field label="Horário" style={{ flex: '0 0 auto' }}>
            <div className="segmentado">
              <button type="button" className={!horario.ativo ? 'ativo' : ''} onClick={() => setHorario({ ...horario, ativo: false })}>Dia inteiro</button>
              <button type="button" className={horario.ativo ? 'ativo' : ''} onClick={() => setHorario({ ...horario, ativo: true, hora_inicio: horario.hora_inicio || '18:00', hora_fim: horario.hora_fim || '22:00' })}>Com horário</button>
            </div>
          </Field>
          {horario.ativo && (
            <>
              <Field label="Das" style={{ flex: '0 0 120px' }}><input type="time" value={horario.hora_inicio} onChange={(e) => setHorario({ ...horario, hora_inicio: e.target.value })} /></Field>
              <Field label="Às" style={{ flex: '0 0 120px' }}><input type="time" value={horario.hora_fim} onChange={(e) => setHorario({ ...horario, hora_fim: e.target.value })} /></Field>
              <Field label="Como contar" style={{ flex: '0 0 auto' }}>
                <div className="segmentado">
                  <button type="button" className={horario.modo_hora === 'faixa' ? 'ativo' : ''} onClick={() => setHorario({ ...horario, modo_hora: 'faixa' })}>Em cada dia</button>
                  <button type="button" className={horario.modo_hora === 'continuo' ? 'ativo' : ''} onClick={() => setHorario({ ...horario, modo_hora: 'continuo' })}>Contínuo</button>
                </div>
              </Field>
              <p className="form-hint rel-horario-dica">{textoHorario(datas, horario)}</p>
            </>
          )}
        </div>
      </div>

      {aba === 'vendas' && <AbaVendas query={query} onAbrirVenda={setVendaId} />}
      {aba === 'comparativos' && <AbaComparativos query={querySemSituacao} />}
      {aba === 'indicadores' && <AbaIndicadores query={querySemSituacao} />}
      {aba === 'estoque' && <AbaEstoque query={querySemSituacao} />}
      {aba === 'eventos' && <AbaEventos query={querySemSituacao} />}
      {aba === 'caixas' && <AbaCaixas query={query} />}
      {aba === 'funcionarios' && <AbaFuncionarios query={querySemSituacao} />}

      {vendaId && (
        <DetalheVenda id={vendaId} onClose={() => setVendaId(null)} onImprimir={(v, modo) => imprimirCupom(setCupom, v, modo, (m) => toast.sucesso(m))}
          onCancelada={() => { setVendaId(null); setFiltros({ ...filtros }); }} />
      )}
      {cupom && <Cupom venda={cupom} />}
    </div>
  );
}

function AbaVendas({ query, onAbrirVenda }) {
  const toast = useToast();
  const [exportando, setExportando] = useState(false);
  const [resumo, setResumo] = useState(null);
  const [top, setTop] = useState([]);
  const [hist, setHist] = useState({ itens: [], total: 0, offset: 0 });

  const carregarHistorico = useCallback(async (offset = 0) => {
    const p = new URLSearchParams(query);
    p.set('limit', String(LIMITE));
    p.set('offset', String(offset));
    try {
      const r = await api.get(`/reports/sales-history?${p}`);
      setHist({ itens: r.itens, total: r.total, offset });
    } catch (err) { toast.erro(err); }
  }, [query, toast]);

  useEffect(() => {
    const qs = query.toString();
    Promise.all([api.get(`/reports/sales-summary?${qs}`), api.get(`/reports/top-products?${qs}`)])
      .then(([r, t]) => { setResumo(r); setTop(t); })
      .catch((err) => toast.erro(err));
    carregarHistorico(0);
  }, [query, carregarHistorico, toast]);

  // Exporta TODAS as vendas do filtro atual (busca em paginas de 500), nao so a pagina da tela.
  async function exportarVendas() {
    setExportando(true);
    try {
      const todas = [];
      let offset = 0;
      let total = 0;
      do {
        const p = new URLSearchParams(query);
        p.set('limit', '500');
        p.set('offset', String(offset));
        const r = await api.get(`/reports/sales-history?${p}`);
        total = r.total;
        todas.push(...r.itens);
        offset += 500;
        if (r.itens.length === 0) break;
      } while (offset < total);
      baixarCsv(nomeCsv('vendas', query),
        ['Nº', 'Pedido', 'Data/hora', 'Operador', 'Loja', 'PDV', 'Pagamento', 'Desconto (R$)', 'Total (R$)', 'Situação', 'Motivo do cancelamento'],
        todas.map((h) => [h.numero, h.numero_pedido ?? '', dataHora(h.criado_em), h.operador_nome, h.location_nome, h.terminal_nome, h.qtd_formas > 1 ? 'Misto' : (h.forma_nome || FORMA_PAGAMENTO[h.forma_pagamento] || h.forma_pagamento),
          numeroCsv(h.desconto), numeroCsv(h.total), h.status === 'cancelada' ? 'Cancelada' : 'Concluída', h.motivo_cancelamento || '']));
      toast.sucesso(`${todas.length} venda(s) exportada(s).`);
    } catch (err) { toast.erro(err); } finally { setExportando(false); }
  }

  function exportarTop() {
    baixarCsv(nomeCsv('produtos_mais_vendidos', query), ['Posição', 'Produto', 'Unidade', 'Quantidade', 'Faturamento (R$)', 'Lucro (R$)'],
      top.map((t, i) => [i + 1, t.nome, t.unidade, numeroCsv(t.quantidade), numeroCsv(t.faturamento), numeroCsv(t.lucro)]));
  }

  const nomeForma = (r) => r.nome || FORMA_PAGAMENTO[r.forma_pagamento] || r.forma_pagamento;
  function exportarFormas() {
    baixarCsv(nomeCsv('vendas_por_forma_de_pagamento', query), ['Forma', 'Vendas', 'Valor bruto (R$)', 'Taxa (R$)', 'Líquido (R$)', '% do total'],
      resumo.quebra_por_forma_pagamento.map((r) => [nomeForma(r), r.quantidade, numeroCsv(r.total), numeroCsv(r.taxa || 0), numeroCsv(r.liquido ?? r.total), numeroCsv(r.percentual)]));
  }
  return (
    <>
      {resumo && (
        <div className="cards-resumo">
          <div className="card"><h4>Total vendido</h4><p>{brl(resumo.total_vendido)}</p></div>
          <div className="card"><h4>Vendas</h4><p>{resumo.numero_vendas}</p></div>
          <div className="card"><h4>Ticket médio</h4><p>{brl(resumo.ticket_medio)}</p></div>
          <div className="card"><h4>Lucro bruto</h4><p>{brl(resumo.lucro_bruto)}</p><span className="muted">margem {pct(resumo.margem_percentual)}</span></div>
          <div className="card"><h4>Custo das mercadorias</h4><p>{brl(resumo.custo_total)}</p></div>
          <div className="card"><h4>Descontos</h4><p>{brl(resumo.total_descontos)}</p></div>
          <div className="card"><h4>Canceladas</h4><p>{resumo.vendas_canceladas}</p><span className="muted">{brl(resumo.total_cancelado)}</span></div>
          <div className="card"><h4>Forma mais usada</h4><p className="p-menor">{FORMA_PAGAMENTO[resumo.forma_pagamento_mais_usada] || '—'}</p></div>
          <div className="card"><h4>Taxas das formas de pagamento</h4><p>{brl(resumo.total_taxas || 0)}</p><span className="muted">cobradas por maquininha / voucher</span></div>
          <div className="card"><h4>Líquido a receber</h4><p>{brl(resumo.total_liquido ?? resumo.total_vendido)}</p><span className="muted">vendido − taxas</span></div>
        </div>
      )}

      <div className="card">
        <div className="card-titulo-acoes"><h3>Por forma de pagamento</h3>{resumo && resumo.quebra_por_forma_pagamento.length > 0 && <button type="button" className="btn-link" onClick={exportarFormas}>Exportar CSV</button>}</div>
        {resumo && resumo.quebra_por_forma_pagamento.length === 0 && <Vazio>Sem vendas no período.</Vazio>}
        {resumo && resumo.quebra_por_forma_pagamento.length > 0 && (
          <div className="tabela-wrap">
            <table className="compacta rel-formas">
              <thead><tr><th>Forma</th><th className="num">Vendas</th><th className="num">Valor bruto</th><th className="num">Taxa cobrada</th><th className="num">Líquido (cai no banco)</th><th className="num">% do total</th></tr></thead>
              <tbody>
                {resumo.quebra_por_forma_pagamento.map((r) => (
                  <tr key={r.forma_id || r.forma_pagamento}>
                    <td><b>{nomeForma(r)}</b></td>
                    <td className="num">{r.quantidade}</td>
                    <td className="num">{brl(r.total)}</td>
                    <td className="num">{r.taxa > 0 ? <span className="fp-taxa">− {brl(r.taxa)}</span> : <span className="muted">—</span>}</td>
                    <td className="num"><b>{brl(r.liquido ?? r.total)}</b></td>
                    <td className="num">{pct(r.percentual)}</td>
                  </tr>
                ))}
                <tr className="cb-total">
                  <td><b>Total</b></td>
                  <td className="num">{resumo.quebra_por_forma_pagamento.reduce((t, r) => t + r.quantidade, 0)}</td>
                  <td className="num"><b>{brl(resumo.quebra_por_forma_pagamento.reduce((t, r) => t + r.total, 0))}</b></td>
                  <td className="num">{resumo.total_taxas > 0 ? <span className="fp-taxa">− {brl(resumo.total_taxas)}</span> : '—'}</td>
                  <td className="num"><b>{brl(resumo.total_liquido ?? resumo.total_vendido)}</b></td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <p className="form-hint">A taxa de cada venda é a da forma de pagamento no dia da venda (Configurações → Formas de pagamento). Vendas feitas antes de cadastrar a taxa aparecem sem taxa.</p>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-titulo-acoes"><h3>Produtos mais vendidos</h3>{top.length > 0 && <button type="button" className="btn-link" onClick={exportarTop}>Exportar CSV</button>}</div>
          {top.length === 0 && <Vazio>Sem vendas no período.</Vazio>}
          <ul className="lista-simples">
            {top.map((t, i) => (
              <li key={t.id}>
                <span>{i + 1}. {t.nome} <span className="muted">· {qtd(t.quantidade, t.unidade)} {t.unidade}</span></span>
                <span><strong>{brl(t.faturamento)}</strong> <span className="muted">lucro {brl(t.lucro)}</span></span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="card">
        <div className="card-titulo-acoes"><h3>Histórico de vendas</h3><button type="button" className="btn-link" disabled={exportando || hist.total === 0} onClick={exportarVendas}>{exportando ? 'Gerando...' : `Exportar CSV (${hist.total})`}</button></div>
        <div className="tabela-wrap">
          <table className="tabela-cartoes">
            <thead><tr><th>Nº</th><th>Data/hora</th><th className="col-opcional">Operador</th><th className="col-opcional">Loja / PDV</th><th className="col-opcional">Pagamento</th><th className="num">Total</th><th>Situação</th></tr></thead>
            <tbody>
              {hist.itens.map((h) => (
                <tr key={h.id} className={`clicavel ${h.status === 'cancelada' ? 'row-inativa' : ''}`} onClick={() => onAbrirVenda(h.id)} tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter') onAbrirVenda(h.id); }}>
                  <td><strong>{h.numero}</strong>{h.numero_pedido !== null && h.numero_pedido !== undefined && <div className="celula-sub">pedido {h.numero_pedido}</div>}</td>
                  <td>{dataHora(h.criado_em)}</td>
                  <td className="col-opcional">{h.operador_nome}</td>
                  <td className="col-opcional">{h.location_nome}<div className="celula-sub">{h.terminal_nome}</div></td>
                  <td className="col-opcional">{h.qtd_formas > 1 ? 'Misto' : h.forma_nome || FORMA_PAGAMENTO[h.forma_pagamento]}</td>
                  <td className="num">{brl(h.total)}{Number(h.desconto) > 0 && <div className="celula-sub">desc. {brl(h.desconto)}</div>}</td>
                  <td>{h.status === 'cancelada' ? <span className="badge-cancelada" title={h.motivo_cancelamento || ''}>Cancelada</span> : 'Concluída'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {hist.itens.length === 0 && <Vazio>Nenhuma venda no período.</Vazio>}
        <Paginacao total={hist.total} limit={LIMITE} offset={hist.offset} onChange={carregarHistorico} />
      </div>
    </>
  );
}

function AbaCaixas({ query }) {
  const toast = useToast();
  const [sessoes, setSessoes] = useState([]);
  const [ticket, setTicket] = useState(null);

  async function imprimirTicket(id) {
    try {
      const resumo = await api.get(`/cash-sessions/${id}/resumo`);
      await imprimirFechamento(setTicket, resumo);
    } catch (err) { toast.erro(err); }
  }

  function exportarCaixas() {
    baixarCsv(nomeCsv('fechamentos_de_caixa', query),
      ['Loja', 'PDV', 'Aberto por', 'Abertura', 'Fechamento', 'Vendas (qtd)', 'Total vendido (R$)', 'Dinheiro (R$)', 'Pix (R$)', 'Cartão crédito (R$)', 'Cartão débito (R$)', 'Voucher / outras (R$)', 'Taxas (R$)',
        'Sangrias (R$)', 'Suprimentos (R$)', 'Esperado (R$)', 'Contado (R$)', 'Diferença (R$)'],
      sessoes.map((s) => [s.location_nome, s.terminal_nome, s.aberto_por, dataHora(s.aberto_em), s.fechado_em ? dataHora(s.fechado_em) : 'aberto', s.vendas,
        numeroCsv(s.total_vendido), numeroCsv(s.dinheiro), numeroCsv(s.pix), numeroCsv(s.cartao_credito), numeroCsv(s.cartao_debito), numeroCsv(s.outras_formas || 0), numeroCsv(s.taxas || 0), numeroCsv(s.sangrias), numeroCsv(s.suprimentos),
        s.fechado_em ? numeroCsv(s.valor_esperado_fechamento) : '', s.fechado_em ? numeroCsv(s.valor_informado_fechamento) : '', s.diferenca === null ? '' : numeroCsv(s.diferenca)]));
  }
  useEffect(() => {
    const p = new URLSearchParams();
    for (const k of ['location_id', 'data_inicio', 'data_fim', 'hora_inicio', 'hora_fim', 'modo_hora']) if (query.get(k)) p.set(k, query.get(k));
    api.get(`/reports/cash-sessions?${p}`).then(setSessoes).catch((err) => toast.erro(err));
  }, [query, toast]);

  return (
    <div className="card">
      <div className="card-titulo-acoes"><h3>Fechamentos de caixa</h3>{sessoes.length > 0 && <button type="button" className="btn-link" onClick={exportarCaixas}>Exportar CSV</button>}</div>
      <div className="tabela-wrap">
        <table className="tabela-cartoes">
          <thead>
            <tr>
              <th>Caixa</th><th>Abertura → fechamento</th><th className="num">Vendas</th>
              <th className="num">Dinheiro</th><th className="num">Pix</th><th className="num">Cartões</th><th className="num">Voucher / outras</th><th className="num">Taxas</th>
              <th className="num">Sangria / Supr.</th><th className="num">Esperado</th><th className="num">Contado</th><th className="num">Diferença</th><th />
            </tr>
          </thead>
          <tbody>
            {sessoes.map((s) => {
              const dif = s.diferenca === null ? null : Number(s.diferenca);
              return (
                <tr key={s.id}>
                  <td>{s.terminal_nome}<div className="celula-sub">{s.location_nome} · {s.aberto_por}</div></td>
                  <td>{dataHora(s.aberto_em)}<div className="celula-sub">{s.fechado_em ? dataHora(s.fechado_em) : 'aberto'}</div></td>
                  <td className="num">{s.vendas}<div className="celula-sub">{brl(s.total_vendido)}</div></td>
                  <td className="num">{brl(s.dinheiro)}</td>
                  <td className="num">{brl(s.pix)}</td>
                  <td className="num">{brl(Number(s.cartao_credito) + Number(s.cartao_debito))}</td>
                  <td className="num">{Number(s.outras_formas) > 0 ? brl(s.outras_formas) : '—'}</td>
                  <td className="num">{Number(s.taxas) > 0 ? <span className="fp-taxa">−{brl(s.taxas)}</span> : '—'}</td>
                  <td className="num">−{brl(s.sangrias)}<div className="celula-sub">+{brl(s.suprimentos)}</div></td>
                  <td className="num">{s.fechado_em ? brl(s.valor_esperado_fechamento) : '—'}</td>
                  <td className="num">{s.fechado_em ? brl(s.valor_informado_fechamento) : '—'}</td>
                  <td className={`num ${dif ? 'texto-alerta' : ''}`}>{dif === null ? '—' : `${dif > 0 ? '+' : ''}${brl(dif)}`}</td>
                  <td>{s.fechado_em && <button type="button" className="fech-btn-ticket" title="Imprimir o ticket do fechamento" onClick={() => imprimirTicket(s.id)}>🖨 Ticket</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {sessoes.length === 0 && <Vazio>Nenhum caixa aberto no período.</Vazio>}
      {ticket && <TicketCaixa resumo={ticket} />}
      <p className="form-hint">Esperado = valor inicial + vendas em dinheiro no caixa + suprimentos − sangrias. O dinheiro recebido pelo garçom só entra pela prestação de contas (suprimento).</p>
    </div>
  );
}

function DetalheVenda({ id, onClose, onImprimir, onCancelada }) {
  const navigate = useNavigate();
  const toast = useToast();
  const confirmar = useConfirm();
  const { user } = useAuth();
  const [venda, setVenda] = useState(null);
  const [cancelando, setCancelando] = useState(false);

  useEffect(() => {
    api.get(`/sales/${id}`).then(setVenda).catch((err) => toast.erro(err));
  }, [id, toast]);

  // Depois de cancelar (com a permissao ou com a autorizacao de um administrador/gerente).
  async function aposCancelar(r) {
    setCancelando(false);
    toast.sucesso(`Venda nº ${venda.numero} cancelada e estoque devolvido.${r && r.nfce_cancelada ? ` NFC-e nº ${r.nfce_cancelada.numero} cancelada na SEFAZ.` : ''}`);
    onCancelada();
    if (r && r.nfce_pendente) {
      const ver = await confirmar({
        titulo: `A NFC-e nº ${r.nfce_pendente.numero} não foi cancelada`,
        mensagem: `A venda foi cancelada, mas a SEFAZ não aceitou cancelar a nota: ${r.nfce_pendente.motivo}. Ela ficou em Nota fiscal → Notas → “Precisam de devolução”, onde dá para gerar a NF-e de devolução.`,
        confirmar: 'Ver notas para devolução',
      });
      if (ver) navigate('/nota-fiscal', { state: { aba: 'notas', devolucao: true } });
    }
  }

  if (!venda) return null;
  return (
    <Modal titulo={`Venda nº ${venda.numero}${venda.numero_pedido !== null && venda.numero_pedido !== undefined ? ` · pedido ${venda.numero_pedido}` : ''}`} subtitulo={`${dataHora(venda.criado_em)} · ${venda.location_nome} · ${venda.terminal_nome} · ${venda.operador_nome}`} onClose={onClose} largura="larga">
      <div className="tabela-wrap">
        <table className="tabela-cartoes">
          <thead><tr><th>Produto</th><th className="num">Qtd</th><th className="num">Preço</th><th className="num">Subtotal</th></tr></thead>
          <tbody>
            {venda.itens.map((i) => (
              <tr key={i.id}>
                <td>{i.product_nome}<div className="celula-sub">{i.codigo_interno}{i.custo_unitario !== null ? ` · custo ${brl(i.custo_unitario)}` : ''}</div></td>
                <td className="num">{qtd(i.quantidade, i.unidade)} {i.unidade}</td>
                <td className="num">{brl(i.preco_unitario)}</td>
                <td className="num">{brl(i.subtotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pagamento-resumo">
        <div><span>Subtotal</span><span>{brl(venda.subtotal)}</span></div>
        {Number(venda.desconto) > 0 && <div><span>Desconto</span><span>− {brl(venda.desconto)}</span></div>}
        <div className="pagamento-total"><span>Total{venda.pagamentos && venda.pagamentos.length > 1 ? '' : ` · ${FORMA_PAGAMENTO[venda.forma_pagamento]}`}</span><strong>{brl(venda.total)}</strong></div>
        {venda.pagamentos && venda.pagamentos.length > 1 && venda.pagamentos.map((p, i) => <div key={i}><span>{FORMA_PAGAMENTO[p.forma]}</span><span>{brl(p.valor)}</span></div>)}
        {venda.troco !== null && <div><span>Recebido / troco</span><span>{brl(venda.valor_recebido)} / {brl(venda.troco)}</span></div>}
      </div>

      {venda.status === 'cancelada' && (
        <p className="error">Cancelada em {dataHora(venda.cancelado_em)} por {venda.cancelado_por_nome}{venda.cancelamento_autorizado_por_nome ? `, autorizado por ${venda.cancelamento_autorizado_por_nome}` : ''}: {venda.motivo_cancelamento}</p>
      )}

      {(venda.pode_cancelar || venda.pode_pedir_cancelamento) && (
        <div className="detail-section">
          <button type="button" className="btn-link perigo" onClick={() => setCancelando(true)}>
            {venda.pode_cancelar ? 'Cancelar esta venda' : '🔒 Cancelar esta venda (pede autorização)'}
          </button>
        </div>
      )}
      {cancelando && <CancelarVendaModal venda={venda} podeSozinho={!!venda.pode_cancelar} onClose={() => setCancelando(false)} onCancelada={aposCancelar} />}
      {venda.status === 'concluida' && !venda.caixa_aberto && <span className="form-hint">O caixa desta venda já foi fechado; ela não pode mais ser cancelada.</span>}
      {venda.status === 'concluida' && venda.caixa_aberto && !venda.pode_cancelar && !venda.pode_pedir_cancelamento && user && <span className="form-hint">Seu usuário não tem permissão para cancelar vendas.</span>}

      <div className="modal-actions">
        <button type="button" onClick={onClose}>Fechar</button>
        <button type="button" onClick={() => onImprimir(venda, 'cliente')}>Imprimir cupom</button>
        {configDaVenda(venda).cozinha.ativo && <button type="button" onClick={() => onImprimir(venda, 'cozinha')}>Comanda da cozinha</button>}
        {configDaVenda(venda).senha.ativo && <button type="button" onClick={() => onImprimir(venda, 'senha')}>Senha do cliente</button>}
      </div>
    </Modal>
  );
}
