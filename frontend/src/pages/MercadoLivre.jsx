import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useConfirm, useToast } from '../context/UiContext.jsx';
import { Field, Modal } from '../components/ui.jsx';
import { brl, dataHora } from '../utils/format';

// Mercado Livre: central de anuncios (checklist, publicar, pausar), conta conectada e regras de categoria.
const ABAS = [
  { to: '/mercado-livre/anuncios', label: 'Anúncios' },
  { to: '/mercado-livre/conta', label: 'Conta' },
  { to: '/mercado-livre/regras', label: 'Regras' },
];
const COR = { ativo: 'ok', pausado: 'warn', em_revisao: 'warn', encerrado: '', erro: 'err', rascunho: '' };
const SUB = { out_of_stock: 'sem estoque', forbidden: 'proibido pelo Mercado Livre', moderation: 'em moderação', waiting_for_patch: 'precisa de correção', picture_download_pending: 'baixando fotos' };
const imagem = (id) => `/api/loja/v1/imagens/${id}`;

export default function MercadoLivre() {
  const toast = useToast();
  const { search } = useLocation();
  const navegar = useNavigate();
  const [conta, setConta] = useState(null);
  const carregarConta = useCallback(() => api.get('/mercado-livre/conta').then(setConta).catch((err) => toast.erro(err)), [toast]);
  useEffect(() => { carregarConta(); }, [carregarConta]);
  // volta do login do Mercado Livre
  useEffect(() => {
    const p = new URLSearchParams(search);
    if (p.get('conectado')) { toast.sucesso('Conta do Mercado Livre conectada'); navegar('/mercado-livre/anuncios', { replace: true }); }
    if (p.get('erro')) { toast.erro(p.get('erro')); navegar('/mercado-livre/conta', { replace: true }); }
  }, [search, toast, navegar]);
  return (
    <div className="page">
      <div className="ped-head">
        <h2>Mercado Livre</h2>
        {conta && <span className={`ped-pill ${conta.conectado ? 'ok' : 'warn'}`}>{conta.conectado ? `conectado · ${conta.conta.apelido || ''}` : 'conta não conectada'}</span>}
      </div>
      <nav className="mt-abas" aria-label="Seções do Mercado Livre">{ABAS.map((a) => <NavLink key={a.to} to={a.to}>{a.label}</NavLink>)}</nav>
      {!conta ? <p className="muted">Carregando…</p> : (
        <Routes>
          <Route path="anuncios" element={conta.conectado ? <Anuncios /> : <Navigate to="/mercado-livre/conta" replace />} />
          <Route path="conta" element={<Conta conta={conta} onMudou={carregarConta} />} />
          <Route path="regras" element={<Regras />} />
          <Route path="*" element={<Navigate to={conta.conectado ? '/mercado-livre/anuncios' : '/mercado-livre/conta'} replace />} />
        </Routes>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- conta
function Conta({ conta, onMudou }) {
  const toast = useToast();
  const confirmar = useConfirm();
  const [indo, setIndo] = useState(false);
  async function conectar() {
    setIndo(true);
    try { const r = await api.post('/mercado-livre/conectar', {}); window.location.href = r.url; } catch (err) { toast.erro(err); setIndo(false); }
  }
  async function estoque(id) {
    try { await api.put('/mercado-livre/conta/estoque', { location_id: id }); toast.sucesso('Estoque do Mercado Livre alterado'); await onMudou(); } catch (err) { toast.erro(err); }
  }
  async function desconectar() {
    if (!(await confirmar({ titulo: 'Desconectar a conta do Mercado Livre?', mensagem: 'Os anúncios continuam no Mercado Livre, mas o GiroStock para de atualizar estoque e preço deles.', confirmar: 'Desconectar', perigo: true }))) return;
    try { await api.del('/mercado-livre/conta'); toast.sucesso('Conta desconectada'); await onMudou(); } catch (err) { toast.erro(err); }
  }
  if (!conta.conectado) {
    return (
      <div className="card form-stack" style={{ maxWidth: 720 }}>
        <h3 style={{ margin: 0 }}>Conectar a conta do Mercado Livre</h3>
        <p className="form-hint" style={{ margin: 0 }}>
          Você entra na sua conta do Mercado Livre e autoriza o GiroStock. Depois disso, os produtos da loja virtual podem ser publicados
          por aqui, com estoque e preço atualizados sozinhos. A senha do Mercado Livre não passa pelo GiroStock.
        </p>
        {!conta.app_configurado && <p className="form-hint texto-erro" style={{ margin: 0 }}>O app do Mercado Livre ainda não foi cadastrado pelo suporte (Calutec).</p>}
        <div><button type="button" className="btn-primario" onClick={conectar} disabled={indo || !conta.app_configurado}>{indo ? 'Abrindo o Mercado Livre…' : 'Conectar conta do Mercado Livre'}</button></div>
      </div>
    );
  }
  const c = conta.conta;
  return (
    <div className="card form-stack" style={{ maxWidth: 720 }}>
      <h3 style={{ margin: 0 }}>Conta conectada</h3>
      <div className="dom-acesso">
        <div><span className="field-label">Conta</span><b>{c.apelido}</b>{c.email ? ` · ${c.email}` : ''}</div>
        <div><span className="field-label">Conectada em</span>{dataHora(c.conectado_em)}</div>
      </div>
      {c.ultimo_erro && <p className="form-hint texto-erro" style={{ margin: 0 }}>{c.ultimo_erro}{c.ultimo_erro_em ? ` (${dataHora(c.ultimo_erro_em)})` : ''}</p>}
      <Field label="Estoque que vai para o Mercado Livre" hint="As unidades disponíveis deste estabelecimento (menos a margem de cada anúncio) aparecem no Mercado Livre.">
        <select value={c.location_id || ''} onChange={(e) => estoque(e.target.value)}>
          {!c.location_id && <option value="">Escolha…</option>}
          {conta.locais.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
        </select>
      </Field>
      <div className="botoes-linha"><button type="button" className="btn-link perigo" onClick={desconectar}>Desconectar</button></div>
    </div>
  );
}

// ---------------------------------------------------------------- anuncios
const FILTROS = [['todos', 'Todos'], ['anunciados', 'Anunciados'], ['prontos', 'Prontos para publicar'], ['pendentes', 'Com pendências'], ['bloqueados', 'Bloqueados']];
function Anuncios() {
  const toast = useToast();
  const [filtro, setFiltro] = useState('todos');
  const [busca, setBusca] = useState('');
  const [d, setD] = useState(null);
  const [publicando, setPublicando] = useState(null); // produto
  const [verCheck, setVerCheck] = useState(null);
  const [ocupado, setOcupado] = useState(null);
  const temporizador = useRef(null);
  const carregar = useCallback((f = filtro, b = busca) => api.get(`/mercado-livre/anuncios?filtro=${f}&busca=${encodeURIComponent(b)}`).then(setD).catch((err) => toast.erro(err)), [toast, filtro, busca]);
  useEffect(() => { carregar(filtro, ''); }, [filtro]); // eslint-disable-line react-hooks/exhaustive-deps
  function buscar(v) {
    setBusca(v);
    clearTimeout(temporizador.current);
    temporizador.current = setTimeout(() => carregar(filtro, v), 350);
  }
  async function acao(p, tipo) {
    setOcupado(p.id);
    try { await api.post(`/mercado-livre/anuncios/${p.id}/${tipo}`, {}); toast.sucesso(tipo === 'pausar' ? 'Anúncio pausado' : 'Anúncio reativado'); await carregar(); } catch (err) { toast.erro(err); } finally { setOcupado(null); }
  }
  async function sincronizar() {
    try { const r = await api.post('/mercado-livre/sincronizar', {}); toast.sucesso(`Sincronizado: ${r.enviados} anúncio(s) atualizado(s)${r.erros ? `, ${r.erros} com erro` : ''}`); await carregar(); } catch (err) { toast.erro(err); }
  }
  if (!d) return <p className="muted">Carregando…</p>;
  return (
    <div className="form-stack">
      <div className="ml-barra">
        <div className="ml-filtros">
          {FILTROS.map(([k, t]) => <button key={k} type="button" className={`ml-chip ${filtro === k ? 'on' : ''}`} onClick={() => setFiltro(k)}>{t} <span>{d.contagem[k]}</span></button>)}
        </div>
        <div className="botoes-linha">
          <input className="ml-busca" value={busca} onChange={(e) => buscar(e.target.value)} placeholder="Buscar produto ou código de barras" />
          <button type="button" className="btn-link" onClick={sincronizar}>Sincronizar agora</button>
        </div>
      </div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="ml-tabela">
          <thead><tr><th>Produto</th><th>Checklist</th><th className="n">Estoque</th><th className="n">Preço</th><th>Mercado Livre</th><th /></tr></thead>
          <tbody>
            {d.produtos.length === 0 && <tr><td colSpan={6} className="muted" style={{ padding: 18 }}>Nenhum produto neste filtro.</td></tr>}
            {d.produtos.map((p) => {
              const a = p.anuncio;
              return (
                <tr key={p.id}>
                  <td>
                    <div className="ml-prod">
                      {p.foto ? <img src={imagem(p.foto)} alt="" /> : <span className="ml-semfoto">sem foto</span>}
                      <div><b>{p.nome}</b><div className="celula-sub">{p.categoria || 'sem categoria'}{p.no_site ? ' · no site' : ''}</div></div>
                    </div>
                  </td>
                  <td>
                    <button type="button" className={`ped-pill ${p.categoria_bloqueada ? 'err' : p.checklist.pronto ? (p.checklist.pendencias ? 'warn' : 'ok') : 'err'}`} onClick={() => setVerCheck(p)}>
                      {p.categoria_bloqueada ? 'categoria bloqueada' : p.checklist.pronto ? (p.checklist.pendencias ? `pronto · ${p.checklist.pendencias} recomendação(ões)` : 'pronto') : `${p.checklist.itens.filter((i) => i.obrigatorio && !i.ok).length} obrigatório(s) faltando`}
                    </button>
                    {p.checklist.alerta && !p.categoria_bloqueada && <div className="celula-sub texto-erro">⚠ possível produto restrito</div>}
                  </td>
                  <td className="n">{p.estoque_disponivel}{a ? <div className="celula-sub">no ML: {a.estoque_enviado ?? a.estoque_ml}{a.estoque_margem ? ` (margem ${a.estoque_margem})` : ''}</div> : null}</td>
                  <td className="n">{brl(p.preco_venda)}{a ? <div className="celula-sub">no ML: {brl(a.preco_enviado ?? a.preco_ml)}</div> : null}</td>
                  <td>
                    {a ? (
                      <>
                        <span className={`ped-pill ${COR[a.situacao] || ''}`}>{a.situacao_nome}{a.sub_situacao && SUB[a.sub_situacao] ? ` · ${SUB[a.sub_situacao]}` : ''}{a.pausado_pela_loja ? ' (por você)' : ''}</span>
                        <div className="celula-sub">{a.item_id || 'não publicado'}{a.permalink ? <> · <a href={a.permalink} target="_blank" rel="noreferrer">ver no ML ↗</a></> : null}</div>
                        {a.ultimo_erro && <div className="celula-sub texto-erro">{a.ultimo_erro}</div>}
                      </>
                    ) : <span className="muted">—</span>}
                  </td>
                  <td className="n" style={{ whiteSpace: 'nowrap' }}>
                    {!p.categoria_bloqueada && (!a || a.situacao !== 'encerrado') && (p.checklist.pronto || (a && a.item_id)
                      ? <button type="button" className={a && a.item_id ? '' : 'btn-primario'} onClick={() => setPublicando(p)}>{a && a.item_id ? 'Editar' : 'Publicar'}</button>
                      : <button type="button" className="btn-link" onClick={() => setVerCheck(p)}>Ver o que falta</button>)}
                    {a && a.item_id && a.situacao === 'ativo' && <button type="button" className="btn-link" onClick={() => acao(p, 'pausar')} disabled={ocupado === p.id}>Pausar</button>}
                    {a && a.item_id && a.situacao === 'pausado' && a.pausado_pela_loja && <button type="button" className="btn-link" onClick={() => acao(p, 'reativar')} disabled={ocupado === p.id}>Reativar</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {verCheck && (
        <Modal titulo={`Checklist · ${verCheck.nome}`} onClose={() => setVerCheck(null)}>
          {verCheck.checklist.alerta && <p className="form-hint texto-erro">{verCheck.checklist.alerta}</p>}
          <ul className="ml-check">{verCheck.checklist.itens.map((i) => <li key={i.chave} className={i.ok ? 'ok' : i.obrigatorio ? 'err' : 'warn'}><span>{i.ok ? '✔' : i.obrigatorio ? '✖' : '!'}</span>{i.texto}{!i.ok && !i.obrigatorio ? <small> (recomendado)</small> : null}</li>)}</ul>
          <p className="form-hint">Foto, descrição, peso e medidas ficam em Loja virtual › Produtos no site; código de barras e NCM, no cadastro do produto.</p>
        </Modal>
      )}
      {publicando && <Publicar produto={publicando} onClose={() => setPublicando(null)} onPublicado={async () => { setPublicando(null); await carregar(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- assistente de publicacao
function Publicar({ produto, onClose, onPublicado }) {
  const toast = useToast();
  const a = produto.anuncio;
  const [prep, setPrep] = useState(null);
  const [f, setF] = useState({
    titulo: a ? a.titulo : '', categoria_id: a ? a.categoria_id : '', categoria_nome: a ? a.categoria_nome : '', tipo_anuncio: a ? a.tipo_anuncio : 'gold_special',
    preco_modo: a ? a.preco_modo : 'acrescimo', preco_acrescimo_pct: a ? String(a.preco_acrescimo_pct).replace('.', ',') : '0', preco_fixo: a && a.preco_fixo ? String(a.preco_fixo).replace('.', ',') : '', estoque_margem: a ? String(a.estoque_margem) : '0',
  });
  const [ficha, setFicha] = useState(null);
  const [valores, setValores] = useState({}); // id -> { value_id, value_name }
  const [previa, setPrevia] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState(null);
  const num = (v) => Number(String(v || '').replace(',', '.'));
  useEffect(() => {
    api.get(`/mercado-livre/anuncios/${produto.id}/preparar`).then((r) => {
      setPrep(r);
      setF((x) => ({ ...x, titulo: x.titulo || r.titulo, categoria_id: x.categoria_id || (r.categorias[0] && r.categorias[0].id) || '', categoria_nome: x.categoria_nome || (r.categorias[0] && r.categorias[0].nome) || '' }));
    }).catch((err) => { toast.erro(err); onClose(); });
  }, [produto.id, toast, onClose]);
  useEffect(() => {
    if (!/^MLB\d+$/.test(f.categoria_id)) { setFicha(null); return; }
    api.get(`/mercado-livre/anuncios/${produto.id}/ficha?categoria=${f.categoria_id}`).then((r) => {
      setFicha(r);
      setValores(Object.fromEntries(r.atributos.filter((x) => x.valor).map((x) => [x.id, x.valor])));
      setF((x) => ({ ...x, categoria_nome: r.categoria.nome }));
    }).catch((err) => { setFicha(null); toast.erro(err); });
  }, [f.categoria_id, produto.id, toast]);
  useEffect(() => {
    const t = setTimeout(() => {
      api.post(`/mercado-livre/anuncios/${produto.id}/previa`, { preco_modo: f.preco_modo, preco_acrescimo_pct: num(f.preco_acrescimo_pct), preco_fixo: num(f.preco_fixo), categoria_id: f.categoria_id, tipo_anuncio: f.tipo_anuncio })
        .then(setPrevia).catch(() => setPrevia(null));
    }, 400);
    return () => clearTimeout(t);
  }, [f.preco_modo, f.preco_acrescimo_pct, f.preco_fixo, f.categoria_id, f.tipo_anuncio, produto.id]);
  const mudar = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function publicar(e) {
    e.preventDefault();
    setErro(null);
    setEnviando(true);
    try {
      const atributos = Object.entries(valores).filter(([, v]) => v && (v.value_id || String(v.value_name || '').trim())).map(([id, v]) => ({ id, ...v }));
      await api.put(`/mercado-livre/anuncios/${produto.id}`, { ...f, preco_acrescimo_pct: num(f.preco_acrescimo_pct), preco_fixo: f.preco_modo === 'fixo' ? num(f.preco_fixo) : null, estoque_margem: Number(f.estoque_margem) || 0, atributos });
      toast.sucesso(a && a.item_id ? 'Anúncio atualizado no Mercado Livre' : 'Publicado no Mercado Livre');
      await onPublicado();
    } catch (err) { setErro(err.message); } finally { setEnviando(false); }
  }
  const faltaObrig = ficha ? ficha.atributos.filter((x) => x.obrigatorio && !(valores[x.id] && (valores[x.id].value_id || String(valores[x.id].value_name || '').trim()))) : [];
  return (
    <Modal titulo={`${a && a.item_id ? 'Editar anúncio' : 'Publicar no Mercado Livre'} · ${produto.nome}`} onClose={onClose} largura="larga">
      {!prep ? <p className="muted">Consultando o Mercado Livre…</p> : (
        <form className="form-stack" onSubmit={publicar}>
          <Field label={`Título do anúncio (${f.titulo.length}/60)`} hint="Como o cliente procura: produto, marca, modelo e o principal detalhe."><input value={f.titulo} onChange={mudar('titulo')} maxLength={60} required /></Field>
          <Field label="Categoria do Mercado Livre">
            <div className="ml-cats">
              {prep.categorias.map((c) => <label key={c.id} className={`ml-cat ${f.categoria_id === c.id ? 'on' : ''}`}><input type="radio" name="cat" checked={f.categoria_id === c.id} onChange={() => setF({ ...f, categoria_id: c.id, categoria_nome: c.nome })} /> {c.nome} <small>{c.id}</small></label>)}
              <input value={f.categoria_id} onChange={(e) => setF({ ...f, categoria_id: e.target.value.trim().toUpperCase() })} placeholder="ou o código (ex.: MLB1234)" style={{ maxWidth: 220 }} />
            </div>
            {ficha && <small className="muted">{ficha.categoria.caminho}</small>}
          </Field>
          {ficha && (
            <div className="ml-ficha">
              <div className="field-label">Ficha técnica pedida pela categoria</div>
              {ficha.atributos.length === 0 && <p className="muted" style={{ margin: 0 }}>Nada a preencher nesta categoria.</p>}
              <div className="form-grid">
                {ficha.atributos.map((x) => (
                  <Field key={x.id} label={`${x.nome}${x.obrigatorio ? ' *' : ''}`}>
                    {x.valores.length ? (
                      <select value={(valores[x.id] && valores[x.id].value_id) || ''} onChange={(e) => setValores({ ...valores, [x.id]: e.target.value ? { value_id: e.target.value } : null })}>
                        <option value="">{x.obrigatorio ? 'Escolha…' : '(não informar)'}</option>
                        {x.valores.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}
                      </select>
                    ) : (
                      <input value={(valores[x.id] && valores[x.id].value_name) || ''} onChange={(e) => setValores({ ...valores, [x.id]: { value_name: e.target.value } })} placeholder={x.unidades.length ? `ex.: 10 ${x.unidades[0]}` : ''} />
                    )}
                  </Field>
                ))}
              </div>
              {ficha.gtin ? <small className="muted">Código de barras {ficha.gtin} vai junto (GTIN).</small> : <small className="texto-erro">Sem código de barras: algumas categorias recusam o anúncio sem ele.</small>}
            </div>
          )}
          <div className="form-grid">
            <Field label="Tipo de anúncio">
              <select value={f.tipo_anuncio} onChange={mudar('tipo_anuncio')}><option value="gold_special">Clássico (comissão menor)</option><option value="gold_pro">Premium (parcelado sem juros, mais exposição)</option></select>
            </Field>
            <Field label="Margem de segurança no estoque" hint="Mostra esta quantidade a menos no Mercado Livre."><input value={f.estoque_margem} onChange={mudar('estoque_margem')} inputMode="numeric" /></Field>
          </div>
          <div className="form-grid">
            <Field label="Preço no Mercado Livre">
              <select value={f.preco_modo} onChange={mudar('preco_modo')}><option value="acrescimo">Preço do produto + acréscimo (acompanha o preço)</option><option value="fixo">Preço fixo</option></select>
            </Field>
            {f.preco_modo === 'acrescimo'
              ? <Field label="Acréscimo (%)" hint={`Preço do produto: ${brl(produto.preco_venda)}`}><input value={f.preco_acrescimo_pct} onChange={mudar('preco_acrescimo_pct')} inputMode="decimal" /></Field>
              : <Field label="Preço fixo (R$)"><input value={f.preco_fixo} onChange={mudar('preco_fixo')} inputMode="decimal" /></Field>}
          </div>
          {previa && (
            <div className="ml-previa">
              <div><span>Preço no anúncio</span><b>{brl(previa.preco)}</b></div>
              {previa.comissao !== null && <div><span>Comissão do Mercado Livre{previa.comissao_pct ? ` (${String(previa.comissao_pct).replace('.', ',')}%${f.tipo_anuncio === 'gold_special' && previa.preco < 79 ? ' + tarifa fixa' : ''})` : ''}</span><b>− {brl(previa.comissao)}</b></div>}
              {previa.recebe !== null && <div className="ml-recebe"><span>Você recebe (antes do frete)</span><b>{brl(previa.recebe)}</b></div>}
            </div>
          )}
          <div className="ml-resumo">Vai para o anúncio: {produto.estoque_disponivel - (Number(f.estoque_margem) || 0) > 0 ? `${produto.estoque_disponivel - (Number(f.estoque_margem) || 0)} unidade(s)` : 'sem estoque (o anúncio fica pausado)'} · fotos, descrição e medidas da loja virtual.</div>
          {erro && <p className="error" role="alert">{erro}</p>}
          <div className="modal-actions">
            <button type="button" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn-primario" disabled={enviando || !ficha || faltaObrig.length > 0} title={faltaObrig.length ? `Falta: ${faltaObrig.map((x) => x.nome).join(', ')}` : ''}>
              {enviando ? 'Enviando ao Mercado Livre…' : a && a.item_id ? 'Atualizar anúncio' : 'Publicar'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- regras
function Regras() {
  const toast = useToast();
  const [cats, setCats] = useState(null);
  useEffect(() => { api.get('/mercado-livre/categorias').then(setCats).catch((err) => toast.erro(err)); }, [toast]);
  async function trocar(c) {
    try { setCats(await api.put(`/mercado-livre/categorias/${c.id}`, { bloqueada: !c.bloqueada })); } catch (err) { toast.erro(err); }
  }
  if (!cats) return <p className="muted">Carregando…</p>;
  return (
    <div className="card form-stack" style={{ maxWidth: 760 }}>
      <h3 style={{ margin: 0 }}>Categorias que não vão para marketplace</h3>
      <p className="form-hint" style={{ margin: 0 }}>
        Produtos de categoria bloqueada ficam fora do Mercado Livre. O Mercado Livre proíbe tabaco, cigarro eletrônico (vape) e seus refis, e restringe
        bebidas alcoólicas; anunciar produto proibido pode suspender a conta. Narguilé e acessórios sem tabaco são aceitos.
      </p>
      <div className="ml-regras">
        {cats.length === 0 && <p className="muted">Nenhuma categoria cadastrada.</p>}
        {cats.map((c) => (
          <label key={c.id} className="ml-regra">
            <input type="checkbox" checked={c.bloqueada} onChange={() => trocar(c)} />
            <span>{c.nome}</span>
            {c.sugestao_bloquear && <span className="ped-pill warn">sugerimos bloquear</span>}
            {c.bloqueada && <span className="ped-pill err">bloqueada</span>}
          </label>
        ))}
      </div>
    </div>
  );
}
