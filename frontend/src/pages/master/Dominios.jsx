import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useConfirm, useToast } from '../../context/UiContext.jsx';
import { Field, Modal } from '../../components/ui.jsx';
import { dataHora } from '../../utils/format';
import { Verificacao } from './LojaEndereco.jsx';

// Master > Dominios: os dominios proprios das lojas, criados no cPanel da conta do GiroStock sem entrar no cPanel.
// 1) acesso ao cPanel (uma vez); 2) Adicionar dominio (digita e escolhe a loja); 3) acompanhar ate ficar verde.
export default function Dominios() {
  const toast = useToast();
  const confirmar = useConfirm();
  const [d, setD] = useState(null);
  const [editandoAcesso, setEditandoAcesso] = useState(false);
  const [novo, setNovo] = useState({ dominio: '', empresa_id: '' });
  const [ocupado, setOcupado] = useState(null); // dominio (ou 'novo') em andamento
  const [verif, setVerif] = useState({}); // dominio -> resultado
  const carregar = useCallback(() => api.get('/master/dominios').then(setD).catch((err) => toast.erro(err)), [toast]);
  useEffect(() => { carregar(); }, [carregar]);
  if (!d) return <p className="muted">Carregando…</p>;

  const a = d.acesso;
  async function adicionar(e) {
    e.preventDefault();
    setOcupado('novo');
    try {
      const r = await api.post('/master/dominios', { dominio: novo.dominio, empresa_id: novo.empresa_id || null });
      toast.sucesso(`${r.dominio} adicionado${r.criado_no_servidor ? ' no servidor' : ''}${novo.empresa_id ? ' e ligado à loja' : ''}. Aponte o DNS e acompanhe aqui.`);
      setNovo({ dominio: '', empresa_id: '' });
      await carregar();
    } catch (err) { toast.erro(err); } finally { setOcupado(null); }
  }
  async function trocar(dom, empresaId) {
    setOcupado(dom);
    try { await api.put(`/master/dominios/${encodeURIComponent(dom)}`, { empresa_id: empresaId || null }); toast.sucesso(empresaId ? 'Domínio ligado à loja' : 'Domínio desligado da loja'); await carregar(); } catch (err) { toast.erro(err); } finally { setOcupado(null); }
  }
  async function remover(dom) {
    if (!(await confirmar({ titulo: `Remover ${dom} do servidor?`, mensagem: 'O domínio sai da loja e é apagado do cPanel. A loja deixa de abrir nesse endereço.', confirmar: 'Remover', perigo: true }))) return;
    setOcupado(dom);
    try { await api.del(`/master/dominios/${encodeURIComponent(dom)}`); toast.sucesso('Domínio removido'); await carregar(); } catch (err) { toast.erro(err); } finally { setOcupado(null); }
  }
  async function verificar(dom) {
    setOcupado(dom);
    try { const r = await api.get(`/master/dominios/${encodeURIComponent(dom)}/verificar`); setVerif((v) => ({ ...v, [dom]: r.resultados })); } catch (err) { toast.erro(err); } finally { setOcupado(null); }
  }
  async function cadeado() {
    try { const r = await api.post('/master/dominios/cadeado', {}); if (r.pedido) toast.sucesso('Cadeado (AutoSSL) pedido ao cPanel: pode levar alguns minutos'); else toast.erro('O cPanel não aceitou o pedido de AutoSSL agora'); } catch (err) { toast.erro(err); }
  }

  return (
    <div className="form-stack">
      <div className="card form-stack">
        <div className="dom-topo">
          <h3 style={{ margin: 0 }}>Acesso ao cPanel</h3>
          {a.configurado && <span className={`ped-pill ${a.erro_criptografia ? 'err' : 'ok'}`}>{a.erro_criptografia ? 'token ilegível: cadastre de novo' : 'conectado'}</span>}
        </div>
        {a.configurado && !editandoAcesso ? (
          <>
            <div className="dom-acesso">
              <div><span className="field-label">Conta</span><b>{a.usuario}</b>{a.dominio_principal ? ` · ${a.dominio_principal}` : ''}</div>
              <div><span className="field-label">Pasta do GiroStock</span><code>{a.pasta}</code></div>
              <div><span className="field-label">Endereço do cPanel</span>{a.url}</div>
              <div><span className="field-label">Conferido em</span>{a.conectado_em ? dataHora(a.conectado_em) : '—'}</div>
            </div>
            {d.erro_servidor && <p className="form-hint texto-erro" style={{ margin: 0 }}>Não foi possível ler os domínios do cPanel agora: {d.erro_servidor}</p>}
            <div className="botoes-linha">
              <button type="button" className="btn-link" onClick={() => setEditandoAcesso(true)}>Trocar dados ou token</button>
              <button type="button" className="btn-link" onClick={cadeado}>Pedir cadeado (AutoSSL) de novo</button>
              <button type="button" className="btn-link perigo" onClick={async () => { if (await confirmar({ titulo: 'Remover o acesso ao cPanel?', mensagem: 'Os domínios continuam funcionando; só não dá mais para adicionar ou remover por aqui.', confirmar: 'Remover acesso', perigo: true })) { try { await api.del('/master/dominios/acesso'); await carregar(); } catch (err) { toast.erro(err); } } }}>Remover acesso</button>
            </div>
          </>
        ) : (
          <AcessoForm a={a} onSalvo={async () => { setEditandoAcesso(false); await carregar(); }} onCancelar={a.configurado ? () => setEditandoAcesso(false) : null} />
        )}
      </div>

      {a.configurado && (
        <form className="card form-stack" onSubmit={adicionar}>
          <h3 style={{ margin: 0 }}>Adicionar domínio</h3>
          <p className="form-hint" style={{ margin: 0 }}>
            Antes (ou logo depois): no Registro.br, aponte o DNS do domínio para a sua revenda. O sistema cria o domínio no cPanel na
            pasta do GiroStock, pede o cadeado e liga à loja (com e sem www).
          </p>
          <div className="form-grid">
            <Field label="Domínio"><input value={novo.dominio} onChange={(e) => setNovo({ ...novo, dominio: e.target.value })} placeholder="lojadocliente.com.br" required /></Field>
            <Field label="Loja (empresa)">
              <select value={novo.empresa_id} onChange={(e) => setNovo({ ...novo, empresa_id: e.target.value })}>
                <option value="">Deixar livre (ligar depois)</option>
                {d.empresas.map((e) => <option key={e.id} value={e.id}>{e.nome}{e.loja_nome && e.loja_nome !== e.nome ? ` · ${e.loja_nome}` : ''}</option>)}
              </select>
            </Field>
          </div>
          <div><button type="submit" className="btn-primario" disabled={ocupado === 'novo'}>{ocupado === 'novo' ? 'Adicionando no cPanel…' : 'Adicionar domínio'}</button></div>
        </form>
      )}

      <div className="card form-stack">
        <h3 style={{ margin: 0 }}>Domínios das lojas</h3>
        {d.dominios.length === 0 ? <p className="muted" style={{ margin: 0 }}>Nenhum domínio ainda.</p> : d.dominios.map((x) => (
          <div key={x.dominio} className="dom-item">
            <div className="dom-linha">
              <div className="dom-nome">
                <b>{x.dominio}</b>
                <div className="cl-sub">{x.no_servidor ? 'no servidor (cPanel)' : 'fora do cPanel do GiroStock (cadastrado à mão na loja)'}{x.loja && x.loja.nomes ? ` · ${x.loja.nomes.join(', ')}` : ''}</div>
              </div>
              <select value={x.loja ? x.loja.empresa_id : ''} onChange={(e) => trocar(x.dominio, e.target.value)} disabled={ocupado === x.dominio} aria-label={`Loja do domínio ${x.dominio}`}>
                <option value="">Livre (sem loja)</option>
                {d.empresas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
              </select>
              <div className="botoes-linha">
                <button type="button" onClick={() => verificar(x.dominio)} disabled={ocupado === x.dominio}>{ocupado === x.dominio ? 'Aguarde…' : 'Verificar'}</button>
                {x.no_servidor && <button type="button" className="btn-link perigo" onClick={() => remover(x.dominio)} disabled={ocupado === x.dominio}>Remover</button>}
              </div>
            </div>
            {verif[x.dominio] && verif[x.dominio].map((r) => <Verificacao key={r.dominio} x={r} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

// Cadastro do acesso: endereco do cPanel, usuario, pasta do GiroStock e o token (so entra; nunca volta para a tela).
function AcessoForm({ a, onSalvo, onCancelar }) {
  const toast = useToast();
  const [f, setF] = useState({ url: a.url || '', usuario: a.usuario || '', pasta: a.pasta || '', token: '' });
  const [salvando, setSalvando] = useState(false);
  const [ajuda, setAjuda] = useState(false);
  const mudar = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function salvar(e) {
    e.preventDefault();
    setSalvando(true);
    try { await api.put('/master/dominios/acesso', { ...f, token: f.token.trim() || undefined }); toast.sucesso('Acesso ao cPanel conferido e salvo'); await onSalvo(); } catch (err) { toast.erro(err); } finally { setSalvando(false); }
  }
  return (
    <form className="form-stack" onSubmit={salvar} autoComplete="off">
      <p className="form-hint" style={{ margin: 0 }}>
        Uma vez só: o GiroStock usa um token de API da conta do cPanel onde ele roda para criar os domínios das lojas.
        O token fica guardado cifrado e nunca aparece de novo na tela. <button type="button" className="btn-link" onClick={() => setAjuda(true)}>Como gerar o token</button>
      </p>
      <div className="form-grid">
        <Field label="Endereço do cPanel"><input value={f.url} onChange={mudar('url')} placeholder="https://servidor.suahospedagem.com.br:2083" required /></Field>
        <Field label="Usuário da conta"><input value={f.usuario} onChange={mudar('usuario')} placeholder="calutecc" required /></Field>
      </div>
      <div className="form-grid">
        <Field label="Pasta do GiroStock (raiz do documento)"><input value={f.pasta} onChange={mudar('pasta')} placeholder="girostock/public" required /></Field>
        <Field label={a.token_salvo ? 'Token de API (em branco = manter o atual)' : 'Token de API'}><input type="password" value={f.token} onChange={mudar('token')} autoComplete="new-password" required={!a.token_salvo} /></Field>
      </div>
      <div className="botoes-linha">
        <button type="submit" className="btn-primario" disabled={salvando}>{salvando ? 'Conferindo no cPanel…' : 'Conferir e salvar'}</button>
        {onCancelar && <button type="button" className="btn-link" onClick={onCancelar}>Cancelar</button>}
      </div>
      {ajuda && (
        <Modal titulo="Como gerar o token de API no cPanel" onClose={() => setAjuda(false)}>
          <ol className="dom-passos">
            <li>Entre no cPanel da conta onde o GiroStock roda (a do <code>girostock…</code>).</li>
            <li>Vá em <b>Segurança → Gerenciar tokens de API</b> (Manage API Tokens) e clique em <b>Criar</b>.</li>
            <li>Dê um nome (ex.: <code>girostock-dominios</code>), deixe <b>sem data de validade</b> (ou com uma data longa) e crie.</li>
            <li>Copie o token mostrado (ele só aparece uma vez) e cole aqui.</li>
            <li>A pasta do GiroStock está em <b>Domínios</b>, na coluna <i>Raiz do documento</i> do <code>girostock…</code> (ex.: <code>girostock/public</code>).</li>
          </ol>
        </Modal>
      )}
    </form>
  );
}
