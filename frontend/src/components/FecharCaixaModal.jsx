import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/UiContext.jsx';
import { Field, Modal } from './ui.jsx';
import { brl, parseNumero } from '../utils/format';

// Fechar o caixa. Sem a permissao (PDV do funcionario), um administrador se identifica e digita a senha.
// mostrarEsperado: no relatorio o administrador ve a conta da gaveta enquanto digita; no PDV a contagem e as cegas.
export default function FecharCaixaModal({ sessaoId, podeFechar, operador, subtitulo, mostrarEsperado, impedimento, onClose, onFechado }) {
  const toast = useToast();
  const [valor, setValor] = useState('');
  const [administradores, setAdministradores] = useState(null);
  const [quem, setQuem] = useState('');
  const [senha, setSenha] = useState('');
  const [resumo, setResumo] = useState(null);
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (podeFechar) return;
    api.get(`/cash-sessions/${sessaoId}/autorizadores`)
      .then((l) => { setAdministradores(l); if (l.length) setQuem(l[0].id); })
      .catch((err) => { setAdministradores([]); toast.erro(err); });
  }, [podeFechar, sessaoId, toast]);

  useEffect(() => {
    if (mostrarEsperado) api.get(`/cash-sessions/${sessaoId}/resumo`).then(setResumo).catch((err) => toast.erro(err));
  }, [mostrarEsperado, sessaoId, toast]);

  const dinheiroNoCaixa = resumo ? Number(resumo.dinheiro) - Number(resumo.dinheiro_garcom) : 0;
  const esperado = resumo ? Number(resumo.valor_inicial) + dinheiroNoCaixa + Number(resumo.suprimentos) - Number(resumo.sangrias) : null;
  const contado = parseNumero(valor);
  const dif = esperado === null || !(contado >= 0) ? null : Math.round((contado - esperado) * 100) / 100;

  async function enviar(e) {
    e.preventDefault();
    const motivo = impedimento && impedimento();
    if (motivo) { setErro(motivo); return; }
    if (!(contado >= 0)) { setErro('Informe o valor contado em dinheiro.'); return; }
    if (!podeFechar && !senha) { setErro('O administrador precisa digitar a senha.'); return; }
    setEnviando(true); setErro('');
    const corpo = { valor_informado: contado };
    if (!podeFechar) corpo.autorizacao = { usuario_id: quem, senha };
    try {
      onFechado(await api.post(`/cash-sessions/${sessaoId}/close`, corpo));
    } catch (err) {
      setErro(err.message); setSenha(''); setEnviando(false);
    }
  }

  return (
    <Modal titulo="Fechar caixa" subtitulo={subtitulo || 'Conte o dinheiro da gaveta e informe o total.'} onClose={onClose}>
      <form className="form-stack" onSubmit={enviar} autoComplete="off">
        {!podeFechar && (
          <div className="autoriza-bloco">
            <div className="autoriza-titulo">🔒 Autorização para fechar o caixa</div>
            <p className="form-hint" style={{ margin: 0 }}>Seu usuário não tem permissão para fechar o caixa: um administrador precisa autorizar. A senha vale só para este fechamento; {operador} continua logado.</p>
            <Field label="Administrador">
              <select value={quem} onChange={(e) => { setQuem(e.target.value); setErro(''); }} disabled={administradores === null}>
                {administradores === null && <option value="">Carregando…</option>}
                {(administradores || []).map((a) => <option key={a.id} value={a.id}>{a.nome}</option>)}
              </select>
            </Field>
            <Field label="Senha do administrador">
              <input type="password" autoFocus value={senha} onChange={(e) => { setSenha(e.target.value); setErro(''); }} autoComplete="new-password" />
            </Field>
          </div>
        )}
        {mostrarEsperado && resumo && (
          <ul className="lista-simples">
            <li><span>Troco inicial</span><strong>{brl(resumo.valor_inicial)}</strong></li>
            <li><span>Vendas em dinheiro</span><strong>{brl(dinheiroNoCaixa)}</strong></li>
            <li><span>Suprimentos</span><strong>+{brl(resumo.suprimentos)}</strong></li>
            <li><span>Sangrias</span><strong>−{brl(resumo.sangrias)}</strong></li>
            <li className="fech-total"><span>Esperado na gaveta</span><strong>{brl(esperado)}</strong></li>
          </ul>
        )}
        <Field label="Valor contado em dinheiro">
          <input inputMode="decimal" autoFocus={podeFechar} placeholder="0,00" value={valor} onChange={(e) => { setValor(e.target.value); setErro(''); }} />
        </Field>
        {dif !== null && <p style={{ margin: 0, fontWeight: 700, color: dif === 0 ? 'var(--ok)' : 'var(--err)' }}>Diferença: {dif > 0 ? '+' : ''}{brl(dif)} ({dif === 0 ? 'confere' : dif > 0 ? 'sobra' : 'falta'})</p>}
        {mostrarEsperado && <p className="form-hint">Confira antes no PDV se não há venda feita sem internet aguardando envio. Depois de fechado o caixa não reabre.</p>}
        {erro && <p className="error" role="alert">{erro}</p>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Voltar</button>
          <button type="submit" disabled={enviando}>{enviando ? 'Fechando…' : podeFechar ? 'Fechar caixa' : 'Autorizar e fechar'}</button>
        </div>
      </form>
    </Modal>
  );
}
