import { useEffect, useState } from 'react';
import { Field, Modal } from './ui.jsx';
import { api, definirPedidoDeCodigo } from '../api/client';

// Acoes sensiveis do Master (baixar backup, exportar dados, senha/e-mail/2FA de usuario, credenciais): o servidor pede
// o codigo do app autenticador (403 precisa_codigo). Esta janela pede o codigo, confirma e a acao e repetida sozinha.
// O codigo vale por alguns minutos para as proximas acoes.
export default function ConfirmarCodigo() {
  const [pedido, setPedido] = useState(null); // { resolver }
  const [codigo, setCodigo] = useState('');
  const [erro, setErro] = useState(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    definirPedidoDeCodigo(() => new Promise((resolver) => { setCodigo(''); setErro(null); setPedido({ resolver }); }));
    return () => definirPedidoDeCodigo(null);
  }, []);

  if (!pedido) return null;
  const fechar = (ok) => { pedido.resolver(ok); setPedido(null); setEnviando(false); };

  async function confirmar(e) {
    e.preventDefault();
    setEnviando(true); setErro(null);
    try {
      await api.post('/master/confirmar-codigo', { codigo }, { semPedirCodigo: true });
      fechar(true);
    } catch (err) { setErro(err.message); setEnviando(false); setCodigo(''); }
  }

  return (
    <Modal titulo="Confirme que é você" onClose={() => fechar(false)}>
      <form onSubmit={confirmar} className="form-stack">
        <p className="muted" style={{ margin: 0 }}>Esta ação é sensível. Digite o código de 6 dígitos do seu app autenticador. Ele vale pelos próximos minutos para as outras ações.</p>
        <Field label="Código do app autenticador">
          <input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ''))} required />
        </Field>
        {erro && <p className="error" role="alert">{erro}</p>}
        <div className="modal-actions">
          <button type="button" onClick={() => fechar(false)}>Cancelar</button>
          <button type="submit" disabled={enviando || codigo.length !== 6}>{enviando ? 'Confirmando…' : 'Confirmar'}</button>
        </div>
      </form>
    </Modal>
  );
}
