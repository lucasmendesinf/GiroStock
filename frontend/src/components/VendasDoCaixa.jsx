import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/UiContext.jsx';
import { Modal } from './ui.jsx';
import { brl, dataHora, FORMA_PAGAMENTO } from '../utils/format';
import CancelarVendaModal from './CancelarVendaModal.jsx';

// PDV: vendas do caixa aberto, com "Cancelar" (sem a permissao, pede a autorizacao de um administrador/gerente).
export default function VendasDoCaixa({ sessionId, onClose, onMudou }) {
  const toast = useToast();
  const [vendas, setVendas] = useState(null);
  const [cancelando, setCancelando] = useState(null);
  const carregar = useCallback(() => api.get(`/sales?cash_session_id=${sessionId}&status=todas`).then(setVendas).catch((err) => { toast.erro(err); setVendas([]); }), [sessionId, toast]);
  useEffect(() => { carregar(); }, [carregar]);

  async function pedirCancelamento(v) {
    try {
      const d = await api.get(`/sales/${v.id}`);
      if (!d.pode_cancelar && !d.pode_pedir_cancelamento) { toast.erro('Esta venda não pode mais ser cancelada.'); return; }
      setCancelando(d);
    } catch (err) { toast.erro(err); }
  }
  function aposCancelar(r) {
    toast.sucesso(`Venda nº ${cancelando.numero} cancelada e estoque devolvido.${r && r.nfce_cancelada ? ` NFC-e nº ${r.nfce_cancelada.numero} cancelada.` : ''}${r && r.nfce_pendente ? ' A NFC-e não pôde ser cancelada: veja em Nota fiscal → Notas.' : ''}`);
    setCancelando(null);
    carregar();
    if (onMudou) onMudou();
  }

  return (
    <>
      <Modal titulo="Vendas deste caixa" subtitulo="As vendas do caixa aberto. Cancelar devolve o estoque e tira o valor do caixa." onClose={onClose} largura="larga">
        {vendas === null && <p className="muted">Carregando…</p>}
        {vendas && vendas.length === 0 && <p className="muted">Nenhuma venda neste caixa ainda.</p>}
        {vendas && vendas.length > 0 && (
          <div className="tabela-wrap">
            <table className="compacta">
              <thead><tr><th>Venda</th><th>Hora</th><th>Operador</th><th>Pagamento</th><th className="num">Total</th><th /></tr></thead>
              <tbody>
                {vendas.map((v) => (
                  <tr key={v.id} className={v.status === 'cancelada' ? 'row-inativa' : ''}>
                    <td><b>nº {v.numero}</b></td>
                    <td>{dataHora(v.criado_em).slice(-5)}</td>
                    <td>{v.operador_nome}</td>
                    <td>{v.qtd_formas > 1 ? 'Misto' : v.forma_nome || FORMA_PAGAMENTO[v.forma_pagamento] || v.forma_pagamento}</td>
                    <td className="num">{brl(v.total)}</td>
                    <td className="num">{v.status === 'cancelada' ? <span className="es-pill err">cancelada</span>
                      : <button type="button" className="btn-link perigo" onClick={() => pedirCancelamento(v)}>Cancelar</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="modal-actions"><button type="button" onClick={onClose}>Fechar <kbd>Esc</kbd></button></div>
      </Modal>
      {cancelando && <CancelarVendaModal venda={cancelando} podeSozinho={!!cancelando.pode_cancelar} onClose={() => setCancelando(null)} onCancelada={aposCancelar} />}
    </>
  );
}
