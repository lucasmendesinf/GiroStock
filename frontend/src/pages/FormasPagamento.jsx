import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { useToast, useConfirm } from '../context/UiContext.jsx';
import { Field, Modal } from '../components/ui.jsx';
import { brl, parseNumero } from '../utils/format';

// Formas de pagamento da empresa: as 4 de sempre (Dinheiro, Pix, Credito, Debito) ja vem cadastradas e ativas, funcionando
// como sempre; aqui se coloca a taxa (% e R$ fixo por venda), o prazo e se aparece no PDV. Vouchers/outras: cadastradas aqui.
// A taxa vale para as vendas feitas DEPOIS de salva (fica gravada em cada venda); os relatorios mostram bruto, taxa e liquido.
const pct = (v) => `${Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}%`;
const taxaEm = (valor, f) => Math.min(valor, Math.round(valor * Number(f.taxa_pct || 0)) / 100 + Number(f.taxa_fixa || 0));
const textoNum = (v) => (Number(v) ? String(v).replace('.', ',') : '');

function FormaModal({ forma, onClose, onSalvo }) {
  const toast = useToast();
  const nova = !forma.id;
  const [f, setF] = useState({ tipo: forma.tipo || 'voucher', nome: forma.nome || '', taxa_pct: textoNum(forma.taxa_pct), taxa_fixa: textoNum(forma.taxa_fixa), prazo_dias: String(forma.prazo_dias ?? 0), ativo: forma.ativo !== false });
  const [salvando, setSalvando] = useState(false);
  const exemplo = { taxa_pct: parseNumero(f.taxa_pct || '0') || 0, taxa_fixa: parseNumero(f.taxa_fixa || '0') || 0 };
  const taxa100 = taxaEm(100, exemplo);
  async function salvar(e) {
    e.preventDefault();
    setSalvando(true);
    const corpo = { nome: f.nome, taxa_pct: parseNumero(f.taxa_pct || '0') || 0, taxa_fixa: parseNumero(f.taxa_fixa || '0') || 0, prazo_dias: Number(f.prazo_dias || 0), ativo: f.ativo };
    try {
      if (nova) await api.post('/formas-pagamento', { ...corpo, tipo: f.tipo });
      else await api.patch(`/formas-pagamento/${forma.id}`, corpo);
      toast.sucesso(nova ? `Forma "${f.nome}" cadastrada` : 'Forma de pagamento salva');
      onSalvo();
    } catch (err) { toast.erro(err); setSalvando(false); }
  }
  return (
    <Modal titulo={nova ? 'Nova forma de pagamento' : `Editar ${forma.nome}`} subtitulo={forma.sistema ? 'Forma padrão do sistema: continua funcionando como sempre; aqui você ajusta nome, taxa e se aparece no PDV.' : 'Ex.: VR Refeição, Alelo, Sodexo, Ticket, Crédito parcelado'} onClose={onClose}>
      <form className="form-stack" onSubmit={salvar}>
        {nova && (
          <Field label="Tipo">
            <select value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value })}>
              <option value="voucher">Voucher / ticket (VR, VA, Alelo, Sodexo...)</option>
              <option value="outro">Outra forma (ex.: crédito parcelado, convênio)</option>
            </select>
          </Field>
        )}
        <Field label="Nome que aparece no PDV e nos relatórios *">
          <input autoFocus maxLength={40} value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} placeholder="Ex.: VR Refeição" required />
        </Field>
        <div className="form-grid">
          <Field label="Taxa (%)" hint="Percentual cobrado sobre o valor" style={{ flex: '1 1 140px' }}>
            <input inputMode="decimal" value={f.taxa_pct} onChange={(e) => setF({ ...f, taxa_pct: e.target.value })} placeholder="0" />
          </Field>
          <Field label="Taxa fixa (R$ por venda)" hint="Valor cobrado em cada venda" style={{ flex: '1 1 160px' }}>
            <input inputMode="decimal" value={f.taxa_fixa} onChange={(e) => setF({ ...f, taxa_fixa: e.target.value })} placeholder="0,00" />
          </Field>
          <Field label="Prazo para receber (dias)" hint="Ex.: crédito 30, débito 1, Pix 0" style={{ flex: '1 1 160px' }}>
            <input inputMode="numeric" value={f.prazo_dias} onChange={(e) => setF({ ...f, prazo_dias: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
          </Field>
        </div>
        <div className="fp-exemplo">Numa venda de <b>{brl(100)}</b>: taxa <b>{brl(taxa100)}</b> · você recebe <b>{brl(100 - taxa100)}</b></div>
        <label className="check">
          <input type="checkbox" checked={f.ativo} disabled={forma.tipo === 'dinheiro'} onChange={(e) => setF({ ...f, ativo: e.target.checked })} /> Ativa (aparece na finalização da venda)
        </label>
        {forma.tipo === 'dinheiro' && <p className="form-hint">O Dinheiro fica sempre ativo: é ele que entra na gaveta do caixa.</p>}
        <p className="form-hint">A taxa vale para as vendas feitas a partir de agora: as vendas antigas continuam com a taxa da época.</p>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn-primario" disabled={salvando}>{salvando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function FormasPagamento() {
  const toast = useToast();
  const confirmar = useConfirm();
  const [formas, setFormas] = useState(null);
  const [editando, setEditando] = useState(null);
  const carregar = useCallback(() => api.get('/formas-pagamento').then(setFormas).catch((err) => { toast.erro(err); setFormas([]); }), [toast]);
  useEffect(() => { carregar(); }, [carregar]);

  async function alternar(f) {
    try { await api.patch(`/formas-pagamento/${f.id}`, { ativo: !f.ativo }); toast.sucesso(`${f.nome}: ${f.ativo ? 'desativada (some do PDV)' : 'ativada'}`); carregar(); } catch (err) { toast.erro(err); }
  }
  async function apagar(f) {
    if (!(await confirmar({ titulo: `Apagar "${f.nome}"?`, mensagem: 'Ela some do PDV. Só dá para apagar forma que nunca foi usada em venda.', confirmar: 'Apagar', perigo: true }))) return;
    try { await api.del(`/formas-pagamento/${f.id}`); toast.sucesso('Forma apagada'); carregar(); } catch (err) { toast.erro(err); }
  }

  return (
    <div className="page">
      <div className="fp-topo">
        <h2>Formas de pagamento</h2>
        <button type="button" className="btn-primario" onClick={() => setEditando({})}>+ Nova forma</button>
      </div>
      <p className="form-hint" style={{ marginTop: 0 }}>
        As formas de sempre (Dinheiro, Pix, Crédito e Débito) já estão aqui e funcionam como antes. Coloque a <b>taxa</b> que cada uma cobra
        (em % e/ou R$ fixo por venda): os relatórios passam a mostrar o valor bruto, a taxa e o líquido de cada forma. Desativar só esconde a forma do PDV.
      </p>
      <div className="card tabela-wrap">
        <table className="compacta fp-tabela">
          <thead><tr><th>Forma</th><th>Tipo</th><th className="num">Taxa (%)</th><th className="num">Taxa fixa</th><th className="num">Prazo</th><th className="num">Em R$ 100</th><th>No PDV</th><th /></tr></thead>
          <tbody>
            {formas === null && <tr><td colSpan={8} className="muted">Carregando…</td></tr>}
            {(formas || []).map((f) => (
              <tr key={f.id} className={f.ativo ? '' : 'row-inativa'}>
                <td><b>{f.nome}</b>{f.sistema && <span className="celula-sub"> padrão</span>}</td>
                <td>{f.tipo_nome}</td>
                <td className="num">{pct(f.taxa_pct)}</td>
                <td className="num">{Number(f.taxa_fixa) > 0 ? brl(f.taxa_fixa) : '—'}</td>
                <td className="num">{f.prazo_dias === 0 ? 'na hora' : `${f.prazo_dias} dia${f.prazo_dias === 1 ? '' : 's'}`}</td>
                <td className="num">{taxaEm(100, f) > 0 ? <span className="fp-taxa">− {brl(taxaEm(100, f))}</span> : <span className="muted">sem taxa</span>}</td>
                <td>
                  <label className="check" title={f.tipo === 'dinheiro' ? 'O Dinheiro fica sempre ativo' : ''}>
                    <input type="checkbox" checked={f.ativo} disabled={f.tipo === 'dinheiro'} onChange={() => alternar(f)} aria-label={`${f.nome} ativa no PDV`} /> {f.ativo ? 'Ativa' : 'Inativa'}
                  </label>
                </td>
                <td className="num">
                  <button type="button" className="btn-link" onClick={() => setEditando(f)}>Editar</button>
                  {!f.sistema && !f.usada && <> · <button type="button" className="btn-link perigo" onClick={() => apagar(f)}>Apagar</button></>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editando && <FormaModal forma={editando} onClose={() => setEditando(null)} onSalvo={() => { setEditando(null); carregar(); }} />}
    </div>
  );
}
