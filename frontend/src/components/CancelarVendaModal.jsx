import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/UiContext.jsx';
import { Field, Modal } from './ui.jsx';
import { brl } from '../utils/format';

// Cancelar uma venda (motivo). Quem NAO tem a permissao "Cancelar vendas" precisa da autorizacao de um administrador/gerente
// da empresa (nome + senha dele) ou do Master da plataforma (e-mail, senha e codigo do app autenticador).
// venda: { id, numero, total, location_nome, nota_fiscal? }. podeSozinho: o usuario tem a permissao.
// onCancelada(resposta): depois de cancelar (a resposta traz nfce_cancelada / nfce_pendente).
export default function CancelarVendaModal({ venda, podeSozinho, onClose, onCancelada }) {
  const toast = useToast();
  const [motivo, setMotivo] = useState('');
  const [autorizadores, setAutorizadores] = useState(null);
  const [quem, setQuem] = useState('');
  const [senha, setSenha] = useState('');
  const [email, setEmail] = useState('');
  const [codigo, setCodigo] = useState('');
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const master = quem === 'master';

  useEffect(() => {
    if (podeSozinho) return;
    api.get(`/sales/${venda.id}/autorizadores`).then((l) => { setAutorizadores(l); if (l.length) setQuem(l[0].id); else setQuem('master'); })
      .catch((err) => { setAutorizadores([]); toast.erro(err); });
  }, [podeSozinho, venda.id, toast]);

  async function enviar(e) {
    e.preventDefault();
    if (motivo.trim().length < 3) { setErro('Informe o motivo do cancelamento (mínimo 3 letras).'); return; }
    if (!podeSozinho && !senha) { setErro('Quem autoriza precisa digitar a senha.'); return; }
    setEnviando(true); setErro('');
    const corpo = { motivo: motivo.trim() };
    if (!podeSozinho) corpo.autorizacao = master ? { master: true, email, senha, codigo } : { usuario_id: quem, senha };
    try {
      const r = await api.post(`/sales/${venda.id}/cancel`, corpo);
      onCancelada(r);
    } catch (err) {
      setErro(err.message); setSenha(''); setCodigo('');
    } finally { setEnviando(false); }
  }

  return (
    <Modal titulo={`Cancelar a venda nº ${venda.numero}?`} subtitulo={`${brl(venda.total)}${venda.location_nome ? ` · o estoque volta para ${venda.location_nome}` : ''} · não dá para desfazer`} onClose={onClose}>
      <form className="form-stack" onSubmit={enviar} autoComplete="off">
        <Field label="Motivo do cancelamento *">
          <input autoFocus value={motivo} onChange={(e) => { setMotivo(e.target.value); setErro(''); }} placeholder="Ex.: cliente desistiu" maxLength={200} />
        </Field>
        {venda.nota_fiscal && <p className="form-hint">A NFC-e nº {venda.nota_fiscal.numero} também é cancelada na SEFAZ (fora do prazo, vai para a lista de devolução).</p>}
        {!podeSozinho && (
          <div className="autoriza-bloco">
            <div className="autoriza-titulo">🔒 Autorização para cancelar</div>
            <p className="form-hint" style={{ margin: 0 }}>Seu usuário não tem permissão para cancelar vendas. Um administrador ou gerente autoriza com a senha dele (vale só para este cancelamento).</p>
            <Field label="Quem autoriza">
              <select value={quem} onChange={(e) => { setQuem(e.target.value); setErro(''); }} disabled={autorizadores === null}>
                {autorizadores === null && <option value="">Carregando…</option>}
                {(autorizadores || []).map((a) => <option key={a.id} value={a.id}>{a.nome} ({a.perfil})</option>)}
                <option value="master">Master da plataforma (suporte)</option>
              </select>
            </Field>
            {master && (
              <Field label="E-mail do Master">
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
              </Field>
            )}
            <Field label={master ? 'Senha do Master' : 'Senha de quem autoriza'}>
              <input type="password" value={senha} onChange={(e) => { setSenha(e.target.value); setErro(''); }} autoComplete="new-password" />
            </Field>
            {master && (
              <Field label="Código do app autenticador (6 dígitos)">
                <input inputMode="numeric" value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))} autoComplete="one-time-code" />
              </Field>
            )}
          </div>
        )}
        {erro && <p className="error" role="alert">{erro}</p>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Voltar</button>
          <button type="submit" className="perigo" disabled={enviando}>{enviando ? 'Cancelando…' : podeSozinho ? 'Cancelar venda' : 'Autorizar e cancelar'}</button>
        </div>
      </form>
    </Modal>
  );
}
