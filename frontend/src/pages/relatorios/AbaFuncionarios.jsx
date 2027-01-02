import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useToast } from '../../context/UiContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { Modal, Vazio } from '../../components/ui.jsx';
import FecharCaixaModal from '../../components/FecharCaixaModal.jsx';
import { TicketFuncionario, imprimirFechamento } from '../../components/FechamentoCaixa.jsx';
import { brl, dataHora, FORMA_PAGAMENTO } from '../../utils/format';
import { baixarCsv, numeroCsv } from '../../utils/csv';

// Fechamento por funcionario (so o Administrador ve): quanto cada usuario vendeu em cada caixa, por forma de pagamento.
const FORMAS = [['dinheiro', 'Dinheiro'], ['pix', 'Pix'], ['cartao_debito', 'Cartão débito'], ['cartao_credito', 'Cartão crédito'], ['outras_formas', 'Voucher / outras']];
const chaveTurno = (t) => `${t.sessao_id}:${t.operador_id}`;

function somar(turnos) {
  const r = { vendas: 0, canceladas: 0, total: 0 };
  for (const [k] of FORMAS) r[k] = 0;
  for (const t of turnos) for (const k of Object.keys(r)) r[k] += Number(t[k]) || 0;
  return r;
}
// Do primeiro inicio a ultima saida (sem saida enquanto houver turno em aberto).
function intervalo(turnos) {
  const inicios = turnos.map((t) => t.inicio).filter(Boolean).sort();
  const saidas = turnos.map((t) => t.saida).filter(Boolean).sort();
  return { inicio: inicios[0] || null, saida: turnos.some((t) => t.em_aberto) ? null : saidas[saidas.length - 1] || null };
}
function duracao(ini, fim) {
  if (!ini || !fim) return '—';
  const min = Math.max(0, Math.round((new Date(fim) - new Date(ini)) / 60000));
  return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
}
const celulas = (x) => FORMAS.map(([k]) => <td key={k} className="num">{x[k] && Number(x[k]) ? brl(x[k]) : '—'}</td>);

export default function AbaFuncionarios({ query }) {
  const toast = useToast();
  const { user } = useAuth();
  const [dados, setDados] = useState(null);
  const [funcionario, setFuncionario] = useState('');
  const [modo, setModo] = useState('turno');
  const [detalhe, setDetalhe] = useState(null); // lista de chaves de turno
  const [fechando, setFechando] = useState(null); // turno de quem abriu o caixa
  const [ticket, setTicket] = useState(null);

  const carregar = useCallback(() => {
    const p = new URLSearchParams();
    for (const k of ['location_id', 'data_inicio', 'data_fim', 'hora_inicio', 'hora_fim', 'modo_hora']) if (query.get(k)) p.set(k, query.get(k));
    api.get(`/reports/funcionarios?${p}`).then(setDados).catch((err) => toast.erro(err));
  }, [query, toast]);
  useEffect(() => { carregar(); }, [carregar]);

  if (!dados) return <div className="card">Carregando…</div>;

  const todos = [...dados.turnos, ...dados.abertos_fora];
  const nomes = [...new Map(todos.map((t) => [t.operador_id, t.operador_nome]))].sort((a, b) => a[1].localeCompare(b[1]));
  const turnos = dados.turnos.filter((t) => !funcionario || t.operador_id === funcionario);
  const total = somar(turnos);
  const porFuncionario = nomes.map(([id, nome]) => ({ id, nome, turnos: turnos.filter((t) => t.operador_id === id) }))
    .filter((f) => f.turnos.length).map((f) => ({ ...f, soma: somar(f.turnos) })).sort((a, b) => b.soma.total - a.soma.total);
  const escolhidos = detalhe ? todos.filter((t) => detalhe.includes(chaveTurno(t))) : [];
  const situacao = (t) => <span className="badge" style={{ color: t.em_aberto ? 'var(--warn)' : 'var(--ok)' }}>{t.em_aberto ? 'Em aberto' : 'Fechado'}</span>;
  const botaoFechar = (t) => t.em_aberto && t.abriu && (
    <button type="button" className="fech-btn-ticket" onClick={(e) => { e.stopPropagation(); setDetalhe(null); setFechando(t); }}>Fechar caixa</button>
  );

  function exportar() {
    baixarCsv(`fechamento_por_funcionario_${query.get('data_inicio') || 'inicio'}_a_${query.get('data_fim') || 'hoje'}.csv`,
      ['Funcionário', 'Loja', 'PDV', 'Entrada', 'Saída', 'Vendas (qtd)', 'Canceladas', ...FORMAS.map(([, n]) => `${n} (R$)`), 'Total (R$)', 'Situação'],
      turnos.map((t) => [t.operador_nome, t.location_nome, t.terminal_nome, t.inicio ? dataHora(t.inicio) : '', t.saida ? dataHora(t.saida) : '', t.vendas, t.canceladas,
        ...FORMAS.map(([k]) => numeroCsv(t[k])), numeroCsv(t.total), t.em_aberto ? 'Em aberto' : 'Fechado']));
  }

  function imprimirLista() {
    const w = window.open('', '_blank', 'width=1100,height=900');
    if (!w) return toast.erro('Libere as janelas (pop-up) do navegador para imprimir');
    const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const n = (v) => `<td class="n">${esc(brl(v))}</td>`;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Fechamento por funcionário</title><style>
      body{font:12px system-ui,sans-serif;margin:20px;color:#111} h1{font-size:18px;margin:0 0 4px}
      table{width:100%;border-collapse:collapse;margin-top:12px} td,th{border-bottom:1px solid #ccc;padding:5px 4px;text-align:left}
      th{font-size:10px;text-transform:uppercase;color:#444} .n{text-align:right;white-space:nowrap} @page{size:landscape;margin:12mm}</style></head><body>
      <h1>Fechamento por funcionário</h1><div>${esc(dataHora(new Date().toISOString()))}</div>
      <table><tr><th>Funcionário</th><th>Loja / PDV</th><th>Entrada</th><th>Saída</th><th class="n">Vendas</th>${FORMAS.map(([, nome]) => `<th class="n">${esc(nome)}</th>`).join('')}<th class="n">Total</th></tr>
      ${turnos.map((t) => `<tr><td>${esc(t.operador_nome)}</td><td>${esc(t.location_nome)} · ${esc(t.terminal_nome)}</td><td>${esc(t.inicio ? dataHora(t.inicio) : '—')}</td><td>${esc(t.saida ? dataHora(t.saida) : 'em aberto')}</td><td class="n">${t.vendas}</td>${FORMAS.map(([k]) => n(t[k])).join('')}${n(t.total)}</tr>`).join('')}
      <tr><th colspan="4">Total</th><th class="n">${total.vendas}</th>${FORMAS.map(([k]) => n(total[k])).join('')}${n(total.total)}</tr>
      </table><script>window.print()</script></body></html>`);
    w.document.close();
  }

  async function imprimirCupomFuncionario(lista) {
    try {
      const resumo = await api.get(`/cash-sessions/${lista[0].sessao_id}/resumo`);
      const s = somar(lista);
      await imprimirFechamento(setTicket, { ...s, ...intervalo(lista), operador_nome: lista[0].operador_nome, empresa_nome: resumo.empresa_nome, largura_mm: resumo.largura_mm, formas: FORMAS.map(([k, nome]) => [nome, s[k]]) });
    } catch (err) { toast.erro(err); }
  }

  const cabFormas = FORMAS.map(([k, n]) => <th key={k} className="num">{n}</th>);
  return (
    <div className="form-stack">
      {dados.abertos_fora.length > 0 && (
        <div className="card">
          <b>Caixas ainda abertos fora do período</b>
          <ul className="lista-simples">
            {dados.abertos_fora.map((t) => <li key={t.sessao_id}><span>{t.operador_nome} · {t.location_nome} · {t.terminal_nome} · aberto em {dataHora(t.inicio)}</span>{botaoFechar(t)}</li>)}
          </ul>
        </div>
      )}

      <div className="ped-kpis" style={{ gridTemplateColumns: 'repeat(4, 1fr)', marginBottom: 0 }}>
        <div className="ped-kpi hero"><small>Total vendido</small><b>{brl(total.total)}</b></div>
        <div className="ped-kpi"><small>Vendas</small><b>{total.vendas}</b><span className="cl-sub"> {total.canceladas} cancelada(s)</span></div>
        <div className="ped-kpi"><small>Ticket médio</small><b>{brl(total.vendas ? total.total / total.vendas : 0)}</b></div>
        <div className="ped-kpi"><small>Funcionários / turnos</small><b>{porFuncionario.length} / {turnos.length}</b></div>
      </div>
      <div className="ped-kpis" style={{ marginBottom: 0 }}>
        {FORMAS.map(([k, nome]) => <div className="ped-kpi" key={k}><small>{nome}</small><b style={{ fontSize: 18 }}>{brl(total[k])}</b></div>)}
      </div>

      <div className="card">
        <div className="card-titulo-acoes">
          <h3>{modo === 'turno' ? 'Turnos' : 'Total por funcionário'}</h3>
          <div className="periodo-rapido">
            <select value={funcionario} onChange={(e) => setFuncionario(e.target.value)} aria-label="Funcionário">
              <option value="">Todos os funcionários</option>
              {nomes.map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
            </select>
            <select value={modo} onChange={(e) => setModo(e.target.value)} aria-label="Como somar">
              <option value="turno">Uma linha por turno</option>
              <option value="funcionario">Somar por funcionário</option>
            </select>
            {turnos.length > 0 && <><button type="button" className="btn-link" onClick={imprimirLista}>Imprimir / PDF</button><button type="button" className="btn-link" onClick={exportar}>Exportar CSV</button></>}
          </div>
        </div>
        <div className="tabela-wrap">
          <table className="tabela-cartoes">
            <thead>
              {modo === 'turno'
                ? <tr><th>Funcionário</th><th>Entrada</th><th>Saída</th><th>Duração</th><th className="num">Vendas</th>{cabFormas}<th className="num">Total</th></tr>
                : <tr><th>Funcionário</th><th className="num">Turnos</th><th className="num">Vendas</th>{cabFormas}<th className="num">Ticket médio</th><th className="num">Total</th></tr>}
            </thead>
            <tbody>
              {modo === 'turno' && turnos.map((t) => (
                <tr key={chaveTurno(t)} style={{ cursor: 'pointer' }} onClick={() => setDetalhe([chaveTurno(t)])}>
                  <td>{t.operador_nome}<div className="celula-sub">{t.location_nome} · {t.terminal_nome}</div><div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 4 }}>{situacao(t)}{botaoFechar(t)}</div></td>
                  <td>{t.inicio ? dataHora(t.inicio) : '—'}</td>
                  <td>{t.saida ? dataHora(t.saida) : '—'}</td>
                  <td>{t.em_aberto ? 'em andamento' : duracao(t.inicio, t.saida)}</td>
                  <td className="num">{t.vendas}</td>
                  {celulas(t)}
                  <td className="num"><b>{brl(t.total)}</b></td>
                </tr>
              ))}
              {modo === 'funcionario' && porFuncionario.map((f) => (
                <tr key={f.id} style={{ cursor: 'pointer' }} onClick={() => setDetalhe(f.turnos.map(chaveTurno))}>
                  <td>{f.nome}</td>
                  <td className="num">{f.turnos.length}</td>
                  <td className="num">{f.soma.vendas}</td>
                  {celulas(f.soma)}
                  <td className="num">{brl(f.soma.vendas ? f.soma.total / f.soma.vendas : 0)}</td>
                  <td className="num"><b>{brl(f.soma.total)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {turnos.length === 0 && <Vazio>Nenhum turno no período.</Vazio>}
        <p className="form-hint">Entrada e saída: abertura e fechamento do caixa. Para quem vendeu num caixa aberto por outra pessoa, primeira e última venda.</p>
      </div>

      {escolhidos.length > 0 && (
        <Detalhe turnos={escolhidos} onClose={() => setDetalhe(null)} onImprimir={() => imprimirCupomFuncionario(escolhidos)}
          onFechar={(t) => { setDetalhe(null); setFechando(t); }} />
      )}
      {fechando && (
        <FecharCaixaModal sessaoId={fechando.sessao_id} podeFechar={user.perfil === 'Administrador'} mostrarEsperado
          subtitulo={`${fechando.location_nome} · ${fechando.terminal_nome} · aberto por ${fechando.operador_nome} em ${dataHora(fechando.inicio)}`}
          onClose={() => setFechando(null)}
          onFechado={() => { toast.sucesso('Caixa fechado.'); setDetalhe([chaveTurno(fechando)]); setFechando(null); carregar(); }} />
      )}
      {ticket && <TicketFuncionario dados={ticket} />}
    </div>
  );
}

// Detalhe de um turno (ou da soma dos turnos de um funcionario): formas, gaveta e as vendas dele.
function Detalhe({ turnos, onClose, onImprimir, onFechar }) {
  const toast = useToast();
  const um = turnos.length === 1 ? turnos[0] : null;
  const [vendas, setVendas] = useState(null);
  const [resumo, setResumo] = useState(null);
  const chaves = turnos.map(chaveTurno).join(',');
  const situacaoCaixa = um ? String(um.em_aberto) : '';

  useEffect(() => {
    let vivo = true;
    Promise.all(chaves.split(',').map((c) => { const [sessao, operador] = c.split(':'); return api.get(`/sales?cash_session_id=${sessao}&operador_id=${operador}&status=todas`); }))
      .then((listas) => { if (vivo) setVendas(listas.flat()); })
      .catch((err) => toast.erro(err));
    return () => { vivo = false; };
  }, [chaves, toast]);
  useEffect(() => {
    if (um && um.abriu) api.get(`/cash-sessions/${um.sessao_id}/resumo`).then(setResumo).catch((err) => toast.erro(err));
  }, [um && um.sessao_id, um && um.abriu, situacaoCaixa, toast]); // eslint-disable-line react-hooks/exhaustive-deps

  const s = somar(turnos);
  const { inicio, saida } = intervalo(turnos);
  const dif = resumo && resumo.diferenca !== null ? Number(resumo.diferenca) : null;
  return (
    <Modal titulo={turnos[0].operador_nome} largura="larga" onClose={onClose}
      subtitulo={`${um ? `${um.location_nome} · ${um.terminal_nome}` : `${turnos.length} turnos`} · Início ${inicio ? dataHora(inicio) : '—'} · Saída ${saida ? dataHora(saida) : 'em aberto'}`}>
      <h3 className="fech-titulo">Vendas por forma de pagamento</h3>
      <ul className="lista-simples">
        {FORMAS.map(([k, nome]) => <li key={k}><span>{nome}</span><strong>{brl(s[k])}</strong></li>)}
        <li className="fech-total"><span>Total vendido</span><strong>{brl(s.total)}</strong></li>
        <li><span>Aprovadas / canceladas</span><strong>{s.vendas} / {s.canceladas}</strong></li>
      </ul>

      {um && um.abriu && resumo && (
        <>
          <h3 className="fech-titulo">Dinheiro na gaveta (caixa inteiro)</h3>
          <ul className="lista-simples">
            <li><span>Troco inicial</span><strong>{brl(resumo.valor_inicial)}</strong></li>
            <li><span>Vendas em dinheiro</span><strong>{brl(Number(resumo.dinheiro) - Number(resumo.dinheiro_garcom))}</strong></li>
            <li><span>Suprimentos</span><strong>+{brl(resumo.suprimentos)}</strong></li>
            <li><span>Sangrias</span><strong>−{brl(resumo.sangrias)}</strong></li>
            {resumo.fechado_em && (
              <>
                <li><span>Esperado</span><strong>{brl(resumo.valor_esperado_fechamento)}</strong></li>
                <li><span>Contado</span><strong>{brl(resumo.valor_informado_fechamento)}</strong></li>
                <li><span>Diferença</span><strong style={{ color: dif ? 'var(--err)' : 'var(--ok)' }}>{dif > 0 ? '+' : ''}{brl(dif)}</strong></li>
                <li><span>Fechado por</span><strong>{resumo.fechado_por}</strong></li>
              </>
            )}
          </ul>
        </>
      )}
      {um && !um.abriu && <p className="form-hint">Vendeu num caixa aberto por outra pessoa: a contagem da gaveta fica no fechamento daquele caixa.</p>}

      <h3 className="fech-titulo">Vendas do funcionário</h3>
      <div style={{ maxHeight: 220, overflow: 'auto' }}>
        <ul className="lista-simples">
          {(vendas || []).map((v) => (
            <li key={v.id}>
              <span>nº {v.numero} · {dataHora(v.criado_em)} · {v.qtd_formas > 1 ? 'Misto' : v.forma_nome || FORMA_PAGAMENTO[v.forma_pagamento] || v.forma_pagamento}{v.status === 'cancelada' && <b style={{ color: 'var(--err)' }}> · cancelada</b>}</span>
              <strong style={v.status === 'cancelada' ? { textDecoration: 'line-through' } : undefined}>{brl(v.total)}</strong>
            </li>
          ))}
        </ul>
        {vendas === null && <p className="form-hint">Carregando…</p>}
        {vendas && vendas.length === 0 && <p className="form-hint">Nenhuma venda neste turno.</p>}
      </div>

      <div className="modal-actions">
        {um && um.em_aberto && um.abriu && <button type="button" onClick={() => onFechar(um)}>Fechar caixa</button>}
        <button type="button" onClick={onImprimir}>🖨 Imprimir fechamento do funcionário</button>
        <button type="button" onClick={onClose}>Voltar</button>
      </div>
    </Modal>
  );
}
