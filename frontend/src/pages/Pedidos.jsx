import { useCallback, useEffect, useMemo, useState } from 'react';
import StatusLoja from '../components/StatusLoja.jsx';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useToast } from '../context/UiContext.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { Field, Modal } from '../components/ui.jsx';
import PedidoForm, { NOME_ORIGEM, vendaDoPedido } from '../components/PedidoForm.jsx';
import Cupom, { imprimirCupom, configDaVenda } from '../components/Cupom.jsx';
import { brl, dataHora, parseNumero, qtd } from '../utils/format';
import { temModulo } from '../utils/permissions.js';
import { BlocoIfood, CancelarIfoodModal, EtiquetasIfood, PendenciasIfood, classePlataforma, nomePlataforma } from '../components/IfoodPedidos.jsx';
import SomPedidosControle from '../components/SomPedidosControle.jsx';
import { BlocoEntregaIfood, EtiquetaEntregaIfood, entregaIfoodAtiva } from '../components/EntregaIfood.jsx';
import { AcoesClienteTeste, BotaoPedidoTesteIfood } from '../components/TesteIfood.jsx';
import { textoComplementos } from '../components/EscolherComplementos.jsx';

const COLUNAS = [
  ['novo', 'Novo', 'novo'],
  ['em_preparo', 'Em preparo', 'prep'],
  ['pronto', 'Pronto', 'pronto'],
  ['saiu_entrega', 'Saiu p/ entrega', 'rota'],
  ['finalizado', 'Finalizado', 'fim'],
];
const NOME_STATUS = { novo: 'Novo', em_preparo: 'Em preparo', pronto: 'Pronto', saiu_entrega: 'Saiu p/ entrega', entregue: 'Entregue', finalizado: 'Finalizado', cancelado: 'Cancelado' };
const ORIGENS_FILTRO = [['todas', 'Todas as origens'], ['balcao', 'Balcão'], ['telefone', 'Telefone'], ['whatsapp', 'WhatsApp']];
const ORIGENS_IFOOD = [['ifood', 'iFood'], ['99food', '99Food']]; // com o modulo "iFood e 99Food"
const ATRASO_PADRAO_MIN = 25; // padrao; o Master pode mudar em Configuracoes globais (user.parametros)
const INTERVALO_MS = 10000;

// Entrega feita pela plataforma (iFood/99Food): a loja nao despacha; de pronto vai direto a finalizado (o entregador dela retira).
const entregaDaLoja = (p) => p.tipo === 'entrega' && !(p.externo && p.externo.entrega_pela_plataforma);
// Rodada de comanda (mesa/pista do garcom): termina em "entregue"; a venda so nasce quando o caixa fecha a comanda.
const proximo = (p) => ({ novo: 'em_preparo', em_preparo: 'pronto', pronto: p.comanda_id ? 'entregue' : entregaDaLoja(p) ? 'saiu_entrega' : 'finalizado', saiu_entrega: 'finalizado' })[p.status];
const textoAcao = (p) => ({ novo: 'Iniciar preparo', em_preparo: 'Marcar pronto', pronto: entregaDaLoja(p) ? 'Saiu p/ entrega' : p.tipo === 'entrega' ? `Retirado pel${p.origem === '99food' ? 'a' : 'o'} ${nomePlataforma(p.origem)}` : 'Entregue ao cliente', saiu_entrega: 'Entregue ao cliente' })[p.status] || '';
const aberto = (p) => !['finalizado', 'cancelado'].includes(p.status);
// Destino legivel: "Mesa 7 · rodada 2 · Marcos" (comanda) ou a mesa/entrega/retirada de sempre.
const destinoDoPedido = (p) => (p.comanda_id ? `${p.tipo === 'pista' ? '🎫' : '🍽'} ${p.endereco} · rodada ${p.rodada}${p.garcom_nome ? ` · ${p.garcom_nome}` : ''}` : p.tipo === 'entrega' ? '🛵 Entrega' : p.tipo === 'mesa' ? `🍽 ${p.endereco || 'Mesa'}` : '🛍 Retirada');
// Loja virtual com pagamento pelo site ainda nao aprovado: a equipe espera (o servidor recusa iniciar o preparo).
const aguardandoPagamento = (p) => p.origem === 'loja_virtual' && !!p.pagamento_online && p.pagamento_status !== 'aprovado' && p.status === 'novo';
const ORIGEM_LOJA = [['loja_virtual', 'Loja virtual']]; // com o modulo "Loja virtual"


export default function Pedidos() {
  const toast = useToast();
  const { user } = useAuth();
  const [lojas, setLojas] = useState([]);
  const [lojaId, setLojaId] = useState('');
  const [pedidos, setPedidos] = useState([]);
  const [buscadoEm, setBuscadoEm] = useState(Date.now());
  const [agora, setAgora] = useState(Date.now());
  const [visao, setVisao] = useState('quadro');
  const [origem, setOrigem] = useState('todas');
  const [busca, setBusca] = useState('');
  const [aberta, setAberta] = useState(null); // id do pedido na gaveta
  const [detalhe, setDetalhe] = useState(null);
  const [novoAberto, setNovoAberto] = useState(false);
  const [receber, setReceber] = useState(null);
  const [cancelar, setCancelar] = useState(null);
  const [destino, setDestino] = useState(null);
  const [limiteFinalizados, setLimiteFinalizados] = useState(5); // coluna Finalizado: ultimos 5, "mostrar mais" soma 5
  const [escolherEntregador, setEscolherEntregador] = useState(null);
  const [entregadoresAberto, setEntregadoresAberto] = useState(false);
  const [entregadores, setEntregadores] = useState([]);
  const [cupom, setCupom] = useState(null);
  const usaIfood = temModulo(user, 'delivery_apps');
  const usaLoja = temModulo(user, 'loja_virtual');
  const [pendencias, setPendencias] = useState([]);
  const [vincularId, setVincularId] = useState(null);
  const vinculoAberto = useCallback(() => setVincularId(null), []);

  // Lojas que usam pedidos e que o usuario pode ver.
  useEffect(() => {
    api.get('/locations').then((l) => {
      const permitidas = user.perfil === 'Administrador' || !user.locationIds || user.locationIds.length === 0 ? null : user.locationIds;
      const uteis = l.filter((x) => x.ativo && x.usa_pedidos && (!permitidas || permitidas.includes(x.id)));
      setLojas(uteis);
      setLojaId((atual) => atual || (uteis[0] ? uteis[0].id : ''));
    }).catch((err) => toast.erro(err));
  }, [user, toast]);

  const carregar = useCallback(async () => {
    if (!lojaId) return;
    try {
      // O aviso de pedido novo (cartao + som) fica no AvisoPedidos, em qualquer tela.
      const lista = await api.get(`/orders?location_id=${lojaId}`);
      setPedidos(lista);
      if (usaIfood) api.get('/integracoes/pendencias').then((l) => setPendencias(l.filter((x) => x.location_id === lojaId))).catch(() => setPendencias([]));
      setBuscadoEm(Date.now());
      setAgora(Date.now());
    } catch (err) { toast.erro(err); }
  }, [lojaId, toast, usaIfood]);

  // Atualizacao automatica: a cada 10 s, na hora em que o aviso detecta pedido novo e ao voltar para a aba.
  useEffect(() => {
    carregar();
    const t = setInterval(carregar, INTERVALO_MS);
    const aoChegar = () => carregar();
    const aoVoltar = () => { if (!document.hidden) carregar(); };
    window.addEventListener('girostock:pedido-novo', aoChegar);
    document.addEventListener('visibilitychange', aoVoltar);
    return () => { clearInterval(t); window.removeEventListener('girostock:pedido-novo', aoChegar); document.removeEventListener('visibilitychange', aoVoltar); };
  }, [carregar]);
  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const recarregarEntregadores = useCallback(() => api.get('/couriers?todos=1').then(setEntregadores).catch((err) => toast.erro(err)), [toast]);
  useEffect(() => { recarregarEntregadores(); }, [recarregarEntregadores]);

  const minutos = (p) => p.minutos_etapa + Math.max(0, Math.floor((agora - buscadoEm) / 60000));
  const atrasado = (p) => ['novo', 'em_preparo'].includes(p.status) && minutos(p) > ((user && user.parametros && user.parametros.pedidoAtrasadoMin) || ATRASO_PADRAO_MIN);

  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    return pedidos.filter((p) => (origem === 'todas' || p.origem === origem)
      && (!q || `${p.numero} ${p.codigo_externo || ''} ${p.cliente_nome} ${p.cliente_telefone}`.toLowerCase().includes(q)));
  }, [pedidos, origem, busca]);

  const conta = (s) => pedidos.filter((p) => p.status === s).length;
  const atrasados = pedidos.filter(atrasado).length;

  // Detalhe da gaveta (itens, andamento): recarrega ao abrir e depois de cada acao.
  const abrirDetalhe = useCallback(async (id) => {
    setAberta(id);
    try { setDetalhe(await api.get(`/orders/${id}`)); } catch (err) { toast.erro(err); setAberta(null); }
  }, [toast]);

  // Vindo do PDV ("Ver em Pedidos"): abre direto a gaveta do pedido.
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const id = location.state && location.state.abrir;
    if (id) { abrirDetalhe(id); navigate('/pedidos', { replace: true, state: null }); }
    // aviso de pedido com item sem vinculo: vai para a loja dele e abre o vinculo
    const v = location.state && location.state.vincular;
    if (v) { if (v.location_id) setLojaId(v.location_id); setVincularId(v.id); navigate('/pedidos', { replace: true, state: null }); }
  }, [location.state, navigate, abrirDetalhe]);

  async function executar(promessa, mensagem) {
    try {
      const atualizado = await promessa;
      if (mensagem) toast.sucesso(mensagem(atualizado));
      await carregar();
      window.dispatchEvent(new Event('girostock:pedidos-mudaram')); // o cartao do aviso some na hora
      if (aberta) setDetalhe(await api.get(`/orders/${aberta}`));
      return atualizado;
    } catch (err) {
      toast.erro(err);
      return null;
    }
  }

  function avancar(p, extra = {}) {
    const para = proximo(p);
    if (para === 'saiu_entrega' && !p.entregador_id && !extra.entregador_id && !entregaIfoodAtiva(p)) { setEscolherEntregador(p); return; }
    if (para === 'finalizado' && !p.pago && !extra.forma_pagamento) { setReceber(p); return; }
    executar(api.post(`/orders/${p.id}/status`, { para, ...extra }), (r) => `Pedido #${r.numero} → ${NOME_STATUS[r.status]}${r.status === 'finalizado' ? ' · reserva convertida em baixa definitiva do estoque' : ''}`);
  }

  async function imprimir(id) {
    try {
      const p = await api.get(`/orders/${id}`);
      imprimirCupom(setCupom, vendaDoPedido(p), 'cozinha', (m) => toast.sucesso(m));
    } catch (err) { toast.erro(err); }
  }

  async function aoCriar(p) {
    setNovoAberto(false);
    toast.sucesso(`Pedido #${p.numero} criado · estoque reservado`);
    await carregar();
    const cfg = configDaVenda(p);
    if (cfg.cozinha.ativo && cfg.cozinha.imprimir_automatico) imprimirCupom(setCupom, vendaDoPedido(p), 'cozinha', (m) => toast.sucesso(m));
  }

  if (lojas.length === 0) {
    return (
      <div className="page">
        <h2>Pedidos</h2>
        <div className="card"><p className="muted">Nenhuma loja usa pedidos ainda. Em <b>Lojas &amp; PDVs</b>, marque “Usar pedidos” na loja (por exemplo, a lanchonete).</p></div>
      </div>
    );
  }

  const noQuadro = (s) => filtrados.filter((p) => p.status === s);

  function Card({ p }) {
    const a = textoAcao(p);
    const tarde = atrasado(p);
    return (
      <div className={`ped-card ${tarde ? 'late' : ''}`} onClick={() => abrirDetalhe(p.id)} role="button" tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter') abrirDetalhe(p.id); }}>
        <div className="ped-r1">
          <span className="ped-num">#{p.numero}</span>
          <span className={`ped-tag ${classePlataforma(p.origem)}`}>{NOME_ORIGEM[p.origem]}{p.codigo_externo ? ` #${p.codigo_externo}` : ''}</span>
          <span className={`ped-tm ${tarde ? 'late' : ''}`}>{minutos(p)} min</span>
        </div>
        <div className="ped-cli">{p.cliente_nome || 'Cliente'}</div>
        <div className="ped-its">{p.itens.map((i) => `${qtd(i.quantidade)}× ${i.product_nome}`).join(' · ')}</div>
        <div className="ped-r3">
          <span className="ped-tag">{destinoDoPedido(p)}</span>
          {p.comanda_id ? <span className="ped-pill warn">Na comanda</span>
            : aguardandoPagamento(p) ? <span className="ped-pill warn">Aguardando pagamento</span>
            : <span className={`ped-pill ${p.pago ? 'ok' : 'warn'}`}>{p.pago ? 'Pago' : 'Receber'}</span>}
          {aberto(p) && <span className="ped-tag">🔒 Reservado</span>}
          <span className="ped-tot">{brl(p.total)}</span>
        </div>
        {p.externo && <div className="ped-r3" style={{ marginTop: 6 }}><EtiquetasIfood p={p} /></div>}
        {p.entregador_nome && p.status === 'saiu_entrega' && <div className="ped-its" style={{ marginTop: 6 }}>Entregador: <b>{p.entregador_nome}</b></div>}
        {p.entrega_ifood && aberto(p) && <div className="ped-r3" style={{ marginTop: 6 }}><EtiquetaEntregaIfood p={p} /></div>}
        {a && aberto(p) && !aguardandoPagamento(p) && (
          <div className="ped-act" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => avancar(p)}>{a}</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="ped-head">
        <h2>Pedidos</h2>
        {lojas.length > 1 && (
          <select value={lojaId} onChange={(e) => setLojaId(e.target.value)} aria-label="Loja" style={{ width: 'auto' }}>
            {lojas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
          </select>
        )}
        <SomPedidosControle />
        {usaIfood && user.modoTeste && <BotaoPedidoTesteIfood lojaId={lojaId} onGerado={async (r) => { await carregar(); if (r.order_id) abrirDetalhe(r.order_id); }} />}
        <button type="button" className="btn-link" onClick={() => setEntregadoresAberto(true)}>Entregadores</button>
        <button type="button" className="btn-primario" onClick={() => setNovoAberto(true)}>+ Novo pedido</button>
      </div>

      <StatusLoja locationId={lojaId} />

      <div className="ped-kpis">
        <div className={`ped-kpi hero ${conta('novo') ? 'pulse' : ''}`}><small>Novos</small><b>{conta('novo')}</b></div>
        <div className="ped-kpi"><small>Em preparo</small><b>{conta('em_preparo')}</b></div>
        <div className="ped-kpi"><small>Prontos p/ retirar/entregar</small><b>{conta('pronto')}</b></div>
        <div className="ped-kpi"><small>Em entrega</small><b>{conta('saiu_entrega')}</b></div>
        <div className="ped-kpi"><small>Finalizados hoje</small><b>{conta('finalizado')}</b>{atrasados > 0 && <span className="ped-pill warn" style={{ marginLeft: 6 }}>{atrasados} atrasado{atrasados > 1 ? 's' : ''}</span>}</div>
      </div>

      {usaIfood && <PendenciasIfood pendencias={pendencias} onMudou={carregar} abrirId={vincularId} onAbriu={vinculoAberto} />}

      <div className="ped-bar">
        {[...ORIGENS_FILTRO, ...(usaIfood ? ORIGENS_IFOOD : []), ...(usaLoja ? ORIGEM_LOJA : [])].map(([id, nome]) => (
          <button key={id} type="button" className={`ped-chip ${origem === id ? 'on' : ''}`} onClick={() => setOrigem(id)}>{nome}</button>
        ))}
        <input className="ped-busca" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar por nº, cliente ou telefone" aria-label="Buscar pedido" />
        <div className="ped-seg">
          <button type="button" className={visao === 'quadro' ? 'on' : ''} onClick={() => setVisao('quadro')}>Quadro</button>
          <button type="button" className={visao === 'lista' ? 'on' : ''} onClick={() => setVisao('lista')}>Lista</button>
        </div>
      </div>

      {visao === 'quadro' ? (
        <div className="ped-board">
          {COLUNAS.map(([status, nome, ponto]) => {
            const lista = noQuadro(status);
            const visiveis = status === 'finalizado' ? lista.slice(0, limiteFinalizados) : lista;
            return (
              <div className="ped-col" key={status}>
                <h4><span className={`ped-dot ${ponto}`} />{nome}<span className="ped-cnt">{lista.length}</span></h4>
                {visiveis.map((p) => <Card key={p.id} p={p} />)}
                {lista.length === 0 && <div className="ped-vazio">Nenhum pedido</div>}
                {status === 'finalizado' && lista.length > limiteFinalizados && (
                  <button type="button" className="btn-link" style={{ width: '100%', marginTop: 8 }} onClick={() => setLimiteFinalizados((n) => n + 5)}>Mostrar mais ({lista.length - limiteFinalizados} restantes)</button>
                )}
                {status === 'finalizado' && limiteFinalizados > 5 && lista.length <= limiteFinalizados && lista.length > 5 && (
                  <button type="button" className="btn-link" style={{ width: '100%', marginTop: 8 }} onClick={() => setLimiteFinalizados(5)}>Mostrar menos</button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="card">
          <div className="tabela-wrap">
            <table className="tabela-cartoes">
              <thead><tr><th>Nº</th><th>Origem</th><th>Cliente</th><th>Tipo</th><th>Status</th><th>Pagamento</th><th>Tempo</th><th className="num">Total</th></tr></thead>
              <tbody>
                {filtrados.map((p) => (
                  <tr key={p.id} className="clicavel" onClick={() => abrirDetalhe(p.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') abrirDetalhe(p.id); }}>
                    <td><b>#{p.numero}</b></td>
                    <td><span className={`ped-tag ${classePlataforma(p.origem)}`}>{NOME_ORIGEM[p.origem]}{p.codigo_externo ? ` #${p.codigo_externo}` : ''}</span></td>
                    <td>{p.cliente_nome || 'Cliente'}</td>
                    <td>{p.comanda_id ? `${p.endereco} · rod. ${p.rodada}` : p.tipo === 'entrega' ? 'Entrega' : p.tipo === 'mesa' ? (p.endereco || 'Mesa') : 'Retirada'}</td>
                    <td>{NOME_STATUS[p.status]}</td>
                    <td><span className={`ped-pill ${p.pago ? 'ok' : 'warn'}`}>{p.pago ? 'Pago' : 'Receber'}</span></td>
                    <td style={{ color: atrasado(p) ? 'var(--warn)' : 'var(--muted-2)' }}>{minutos(p)} min</td>
                    <td className="num"><b>{brl(p.total)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filtrados.length === 0 && <div className="ped-vazio">Nenhum pedido</div>}
        </div>
      )}

      <p className="form-hint" style={{ marginTop: 14 }}>
        O estoque é <b>reservado ao criar o pedido</b> (disponível = saldo − reservado). Cancelar libera a reserva; finalizar converte a reserva em baixa definitiva e entra no caixa. A tela atualiza sozinha a cada 15 segundos.
      </p>

      {aberta && detalhe && detalhe.id === aberta && (
        <Gaveta pedido={detalhe} entregadores={entregadores.filter((e) => e.ativo || e.id === detalhe.entregador_id)} agoraMin={minutos}
          onClose={() => { setAberta(null); setDetalhe(null); }}
          onAvancar={() => avancar(detalhe)} onCancelar={() => setCancelar(detalhe)} onDestino={() => setDestino(detalhe)} onImprimir={() => imprimir(detalhe.id)}
          onEntregador={(id) => executar(api.put(`/orders/${detalhe.id}/entregador`, { entregador_id: id || null }))}
          pedidoLista={pedidos.find((p) => p.id === aberta)} usaIfood={usaIfood} emTeste={!!user.modoTeste}
          onIfood={async () => { await carregar(); window.dispatchEvent(new Event('girostock:pedidos-mudaram')); if (aberta) setDetalhe(await api.get(`/orders/${aberta}`)); }} />
      )}

      {novoAberto && (
        <PedidoForm lojaId={lojaId} origemInicial="telefone" permitirBusca mostrarOrigem titulo="Novo pedido" onClose={() => setNovoAberto(false)} onCriado={aoCriar} />
      )}

      {receber && <ReceberModal pedido={receber} onClose={() => setReceber(null)} onConfirmar={(dados) => { const p = receber; setReceber(null); avancar(p, dados); }} />}
      {destino && <DestinoModal pedido={destino} onClose={() => setDestino(null)} onConfirmar={async (dados) => {
        const p = destino;
        const ok = await executar(api.put(`/orders/${p.id}/destino`, dados), (r) => `Pedido #${r.numero} agora é ${r.tipo === 'entrega' ? 'entrega' : r.tipo === 'mesa' ? r.endereco : 'retirada'}`);
        if (ok) setDestino(null);
      }} />}
      {cancelar && !cancelar.externo && <CancelarModal pedido={cancelar} onClose={() => setCancelar(null)} onConfirmar={async (motivo) => {
        const p = cancelar;
        setCancelar(null);
        const ok = await executar(api.post(`/orders/${p.id}/cancel`, { motivo }), (r) => `Pedido #${r.numero} cancelado · reserva liberada, estoque disponível novamente`);
        if (ok) { setAberta(null); setDetalhe(null); }
      }} />}
      {cancelar && cancelar.externo && <CancelarIfoodModal pedido={cancelar} onClose={() => setCancelar(null)} onConfirmar={async (dados) => {
        const p = cancelar;
        setCancelar(null);
        await executar(api.post(`/orders/${p.id}/cancel`, dados), (r) => (r.status === 'cancelado' ? `Pedido #${r.numero} cancelado` : `Cancelamento do pedido ${nomePlataforma(p.origem)} #${p.codigo_externo} pedido à plataforma · aguardando confirmação`));
      }} />}
      {escolherEntregador && (
        <EntregadorModal pedido={escolherEntregador} entregadores={entregadores.filter((e) => e.ativo)} onClose={() => setEscolherEntregador(null)}
          onConfirmar={(id) => { const p = escolherEntregador; setEscolherEntregador(null); avancar(p, { entregador_id: id }); }}
          onGerenciar={() => { setEscolherEntregador(null); setEntregadoresAberto(true); }} />
      )}
      {entregadoresAberto && <EntregadoresModal lista={entregadores} onClose={() => setEntregadoresAberto(false)} onMudou={recarregarEntregadores} />}
      {cupom && <Cupom venda={cupom} />}
    </div>
  );
}

// ---------- gaveta de detalhe ----------
// Avisos de WhatsApp mandados ao cliente deste pedido (modulo WhatsApp).
const NOME_AVISO = { recebido: 'Pedido recebido', em_preparo: 'Em preparo', pronto_retirada: 'Pronto para retirar', saiu_entrega: 'Saiu para entrega', entregue: 'Entregue', cancelado: 'Cancelado' };
const SIT_AVISO = { enviada: ['enviada', ''], entregue: ['entregue', 'ok'], lida: ['lida ✓✓', 'ok'], falhou: ['falhou', 'err'] };
function AvisosWhatsapp({ pedido }) {
  const { user } = useAuth();
  const usa = !!(user && user.modulos && user.modulos.whatsapp);
  const [lista, setLista] = useState(null);
  useEffect(() => {
    if (!usa || !pedido) return undefined;
    let vivo = true;
    const ler = () => api.get(`/whatsapp/mensagens?order_id=${pedido.id}`).then((l) => { if (vivo) setLista(l); }).catch(() => {});
    ler();
    const t = setInterval(ler, 10000);
    return () => { vivo = false; clearInterval(t); };
  }, [usa, pedido]);
  if (!usa || !lista || lista.length === 0) return null;
  return (
    <div className="ped-sec ped-wa">
      <div className="ped-rotulo">WhatsApp do cliente</div>
      {lista.slice().reverse().map((m) => {
        const [st, cor] = SIT_AVISO[m.situacao] || [m.situacao, ''];
        return <div key={m.id} className="ped-wa-linha"><span>{NOME_AVISO[m.evento] || m.evento} · {dataHora(m.criado_em)}</span><span className={`ped-pill ${cor}`} title={m.motivo || ''}>{st}</span></div>;
      })}
    </div>
  );
}

function Gaveta({ pedido: p, entregadores, agoraMin, pedidoLista, usaIfood, emTeste, onClose, onAvancar, onCancelar, onDestino, onImprimir, onEntregador, onIfood }) {
  const entrega = p.tipo === 'entrega';
  const entregaLoja = entregaDaLoja(p);
  const fluxo = entregaLoja ? COLUNAS : COLUNAS.filter(([s]) => s !== 'saiu_entrega');
  const idx = fluxo.findIndex(([s]) => s === p.status);
  const quando = (status) => { const l = p.log.find((x) => x.para === status); return l ? dataHora(l.criado_em).slice(-5) : ''; };
  const a = textoAcao(p);
  const minutosEtapa = pedidoLista ? agoraMin(pedidoLista) : p.minutos_etapa;
  const online = p.origem === 'loja_virtual' ? `Online no site (${p.pagamento_online === 'cartao' ? 'cartão' : 'Pix'})` : `Online ${p.origem === '99food' ? 'na' : 'no'} ${nomePlataforma(p.origem)}`;
  const NOME_PAG = { dinheiro: 'Dinheiro', cartao: 'Cartão', cartao_debito: 'Cartão-Débito', cartao_credito: 'Cartão-Crédito', pix: 'Pix', online };
  const pagLabel = aguardandoPagamento(p)
    ? `Aguardando o pagamento online (${p.pagamento_online === 'cartao' ? 'cartão' : 'Pix'}) no site${p.pagamento_status === 'recusado' ? ' · última tentativa recusada' : ''}`
    : p.pago ? `${NOME_PAG[p.forma_pagamento_prevista] || 'Pix'} (já pago)` : `Pagar ${NOME_PAG[p.forma_pagamento_prevista] || 'Dinheiro'} na retirada/entrega${p.troco_para ? ` · troco para ${brl(p.troco_para)}` : ''}`;
  const subtotal = p.itens.reduce((s, i) => s + Number(i.subtotal), 0);
  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="ped-ov" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="ped-drawer" role="dialog" aria-label={`Pedido ${p.numero}`}>
        <button type="button" className="modal-close" style={{ float: 'right' }} aria-label="Fechar" onClick={onClose}>×</button>
        <h3>Pedido #{p.numero} <span className={`ped-tag ${classePlataforma(p.origem)}`}>{NOME_ORIGEM[p.origem]}{p.codigo_externo ? ` #${p.codigo_externo}` : ''}</span></h3>
        <div className="muted">{p.cliente_nome || 'Cliente'}{p.cliente_telefone ? ` · ${p.cliente_telefone}` : ''}{p.customer_id ? ' · 👤 cliente cadastrado' : ''}</div>
        <div className="muted" style={{ marginTop: 4 }}>{entrega ? `🛵 ${p.endereco}` : p.comanda_id ? destinoDoPedido(p) : p.tipo === 'mesa' ? `🍽 ${p.endereco || 'Mesa'}` : '🛍 Retirada no balcão'}</div>
        {p.observacao && <div className="ped-nota"><b>Obs.:</b> {p.observacao}</div>}
        <BlocoIfood p={p} onFeito={onIfood} />
        {emTeste && usaIfood && <AcoesClienteTeste pedido={p} onFeito={onIfood} />}
        <AvisosWhatsapp pedido={p} />

        {p.status === 'cancelado' ? (
          <div className="ped-nota" style={{ borderColor: 'var(--err)' }}><b>Pedido cancelado</b>{p.motivo_cancelamento ? ` · ${p.motivo_cancelamento}` : ''}</div>
        ) : (
          <div className="ped-sec"><span className="ped-rotulo">Andamento</span>
            <ul className="ped-tl">
              {fluxo.map(([s, nome], i) => (
                <li key={s} className={i < idx ? 'done' : i === idx ? 'cur' : ''}>
                  <span className="ped-dot" />{s === 'finalizado' && !entrega ? 'Entregue ao cliente' : nome}
                  <small>{i === idx ? (s === 'finalizado' ? quando(s) : `há ${minutosEtapa} min`) : i < idx ? quando(s) : ''}</small>
                </li>
              ))}
            </ul>
          </div>
        )}

        {usaIfood && entrega && <BlocoEntregaIfood pedido={p} onMudou={onIfood} />}
        {entregaLoja && ['pronto', 'saiu_entrega'].includes(p.status) && !entregaIfoodAtiva(p) && (
          <Field label="Entregador">
            <select value={p.entregador_id || ''} onChange={(e) => onEntregador(e.target.value)}>
              <option value="">Escolha...</option>
              {entregadores.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
            </select>
          </Field>
        )}
        {entrega && p.status === 'finalizado' && p.entregador_nome && <div className="muted" style={{ marginTop: 8 }}>Entregador: <b>{p.entregador_nome}</b></div>}

        <div className="ped-sec"><span className="ped-rotulo">Itens</span>
          {p.itens.map((i) => (
            <div key={i.id}>
              <div className="ped-linha"><span>{qtd(i.quantidade, i.unidade)}× {i.product_nome}</span><span>{brl(i.subtotal)}</span></div>
              {i.complementos && i.complementos.length > 0 && <div className="ped-item-obsv">{textoComplementos(i.complementos)}</div>}
              {i.observacao && <div className="ped-item-obsv">» {i.observacao}</div>}
            </div>
          ))}
          {Number(p.taxa_entrega) > 0 && <div className="ped-linha"><span>Taxa de entrega</span><span>{brl(p.taxa_entrega)}</span></div>}
          {Number(p.desconto) > 0 && <div className="ped-linha"><span>{p.cupom_codigo ? `Desconto (cupom ${p.cupom_codigo})` : 'Desconto (da loja)'}</span><span>− {brl(p.desconto)}</span></div>}
          <div className="ped-linha ped-total"><span>Total</span><b>{brl(Number(p.total) || subtotal + Number(p.taxa_entrega))}</b></div>
          <div className="ped-linha"><span>Estoque</span><span className="ped-tag">{p.status === 'finalizado' ? 'Baixa definitiva' : p.status === 'cancelado' ? 'Reserva liberada' : '🔒 Reservado até finalizar'}</span></div>
          <div className="ped-linha"><span>{pagLabel}</span><span className={`ped-pill ${p.pago ? 'ok' : 'warn'}`}>{p.pago ? 'Pago' : aguardandoPagamento(p) ? 'Aguardando' : 'A receber'}</span></div>
        </div>

        <div className="ped-botoes">
          {a && aberto(p) && !aguardandoPagamento(p) && <button type="button" className="btn-primario" style={{ flex: 1 }} onClick={onAvancar}>{a}</button>}
          <button type="button" onClick={onImprimir}>🖨 Imprimir comanda</button>
          {aberto(p) && p.status !== 'saiu_entrega' && !p.externo && <button type="button" onClick={onDestino}>Alterar destino</button>}
          {aberto(p) && !(p.externo && p.externo.status_externo === 'CANCELLATION_REQUESTED') && <button type="button" className="perigo" onClick={onCancelar}>Cancelar</button>}
        </div>
      </aside>
    </div>
  );
}

// ---------- modais ----------
function ReceberModal({ pedido, onClose, onConfirmar }) {
  const total = Number(pedido.total);
  const [forma, setForma] = useState(['cartao_credito', 'cartao_debito', 'pix'].includes(pedido.forma_pagamento_prevista) ? pedido.forma_pagamento_prevista : pedido.forma_pagamento_prevista === 'cartao' ? 'cartao_credito' : 'dinheiro');
  const [recebido, setRecebido] = useState(pedido.valor_recebido ? String(Number(pedido.valor_recebido)).replace('.', ',') : '');
  const valor = parseNumero(recebido);
  const troco = forma === 'dinheiro' && valor >= total ? valor - total : 0;
  const ok = forma !== 'dinheiro' || valor >= total;
  return (
    <Modal titulo={`Receber e finalizar · pedido #${pedido.numero}`} subtitulo={`Total ${brl(total)} — o valor entra no caixa agora`} onClose={onClose}>
      <form className="form-stack" onSubmit={(e) => { e.preventDefault(); if (ok) onConfirmar({ forma_pagamento: forma, valor_recebido: forma === 'dinheiro' ? valor : undefined }); }}>
        <Field label="Forma de pagamento">
          <select value={forma} onChange={(e) => setForma(e.target.value)} autoFocus>
            <option value="dinheiro">Dinheiro</option>
            <option value="cartao_credito">Cartão de crédito</option>
            <option value="cartao_debito">Cartão de débito</option>
            <option value="pix">Pix</option>
          </select>
        </Field>
        {forma === 'dinheiro' && (
          <>
            <Field label="Valor recebido (R$)"><input inputMode="decimal" value={recebido} onChange={(e) => setRecebido(e.target.value)} placeholder="0,00" /></Field>
            {valor >= total && <div className="ped-linha ped-total"><span>Troco</span><b>{brl(troco)}</b></div>}
          </>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Voltar</button>
          <button type="submit" disabled={!ok}>Receber e finalizar</button>
        </div>
      </form>
    </Modal>
  );
}

function DestinoModal({ pedido, onClose, onConfirmar }) {
  const [tipo, setTipo] = useState(pedido.tipo);
  const [endereco, setEndereco] = useState(pedido.tipo === 'entrega' ? pedido.endereco : '');
  const [mesa, setMesa] = useState(pedido.tipo === 'mesa' ? String(pedido.endereco || '').replace(/^mesa\s*/i, '') : '');
  const [taxaTxt, setTaxaTxt] = useState(Number(pedido.taxa_entrega) > 0 ? String(Number(pedido.taxa_entrega)).replace('.', ',') : '5,00');
  const taxa = tipo === 'entrega' ? Math.max(0, parseNumero(taxaTxt) || 0) : 0;
  const subtotal = pedido.itens.reduce((s, i) => s + Number(i.subtotal), 0);
  const ok = tipo === 'retirada' || (tipo === 'entrega' && endereco.trim().length >= 3) || (tipo === 'mesa' && mesa.trim().length >= 1);
  function enviar(e) {
    e.preventDefault();
    if (!ok) return;
    onConfirmar({ tipo, endereco: tipo === 'mesa' ? `Mesa ${mesa.trim()}` : endereco, taxa_entrega: taxa });
  }
  return (
    <Modal titulo={`Alterar destino · pedido #${pedido.numero}`} subtitulo="O cliente mudou de ideia? Escolha o novo destino." onClose={onClose} largura="larga">
      <form className="form-stack" onSubmit={enviar}>
        <div className="ped-seg2">
          <button type="button" className={tipo === 'retirada' ? 'on' : ''} onClick={() => setTipo('retirada')}>🛍 Retirada</button>
          <button type="button" className={tipo === 'entrega' ? 'on' : ''} onClick={() => setTipo('entrega')}>🛵 Entrega</button>
          <button type="button" className={tipo === 'mesa' ? 'on' : ''} onClick={() => setTipo('mesa')}>🍽 Mesa</button>
        </div>
        {tipo === 'entrega' && (
          <div className="form-grid">
            <Field label="Endereço"><input autoFocus value={endereco} onChange={(e) => setEndereco(e.target.value)} placeholder="Rua, nº, bairro" /></Field>
            <Field label="Taxa de entrega (R$)"><input value={taxaTxt} onChange={(e) => setTaxaTxt(e.target.value)} inputMode="decimal" /></Field>
          </div>
        )}
        {tipo === 'mesa' && <Field label="Mesa"><input autoFocus value={mesa} onChange={(e) => setMesa(e.target.value)} maxLength={30} placeholder="Número ou nome da mesa" /></Field>}
        <div className="ped-linha ped-total"><span>Novo total</span><b>{brl(subtotal + taxa)}</b></div>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Voltar</button>
          <button type="submit" disabled={!ok}>Alterar destino</button>
        </div>
      </form>
    </Modal>
  );
}

function CancelarModal({ pedido, onClose, onConfirmar }) {
  const [motivo, setMotivo] = useState('');
  return (
    <Modal titulo={`Cancelar pedido #${pedido.numero}?`} subtitulo="A reserva do estoque é liberada na hora." onClose={onClose}>
      <form className="form-stack" onSubmit={(e) => { e.preventDefault(); if (motivo.trim().length >= 3) onConfirmar(motivo.trim()); }}>
        <Field label="Motivo do cancelamento *"><input autoFocus value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: cliente desistiu" /></Field>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Voltar</button>
          <button type="submit" className="perigo" disabled={motivo.trim().length < 3}>Cancelar pedido</button>
        </div>
      </form>
    </Modal>
  );
}

function EntregadorModal({ pedido, entregadores, onClose, onConfirmar, onGerenciar }) {
  const [id, setId] = useState(entregadores[0] ? entregadores[0].id : '');
  return (
    <Modal titulo={`Quem vai entregar o pedido #${pedido.numero}?`} onClose={onClose}>
      <div className="form-stack">
        {entregadores.length === 0 ? (
          <p className="muted">Nenhum entregador cadastrado. <button type="button" className="btn-link" onClick={onGerenciar}>Cadastrar entregadores</button></p>
        ) : (
          <Field label="Entregador"><select value={id} onChange={(e) => setId(e.target.value)} autoFocus>{entregadores.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}</select></Field>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Voltar</button>
          <button type="button" disabled={!id} onClick={() => onConfirmar(id)}>Saiu p/ entrega</button>
        </div>
      </div>
    </Modal>
  );
}

// (41) 98888-7777
const fone = (t) => String(t).replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

function EntregadoresModal({ lista, onClose, onMudou }) {
  const toast = useToast();
  const [nome, setNome] = useState('');
  const [telefone, setTelefone] = useState('');
  async function adicionar(e) {
    e.preventDefault();
    try { await api.post('/couriers', { nome, telefone }); setNome(''); setTelefone(''); onMudou(); } catch (err) { toast.erro(err); }
  }
  async function mudarTelefone(c) {
    const t = window.prompt(`Telefone de ${c.nome} (DDD + número; vazio para apagar)`, c.telefone || '');
    if (t === null) return;
    try { await api.patch(`/couriers/${c.id}`, { telefone: t }); onMudou(); } catch (err) { toast.erro(err); }
  }
  async function alternar(c) {
    try { await api.patch(`/couriers/${c.id}`, { ativo: !c.ativo }); onMudou(); } catch (err) { toast.erro(err); }
  }
  return (
    <Modal titulo="Entregadores" subtitulo="Quem faz as entregas dos pedidos. O telefone vai para o cliente da 99Food acompanhar a entrega." onClose={onClose}>
      <div className="form-stack">
        <form onSubmit={adicionar} className="form-grid">
          <Field label="Novo entregador"><input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Nome" autoFocus /></Field>
          <Field label="Telefone (opcional)"><input value={telefone} onChange={(e) => setTelefone(e.target.value)} placeholder="(41) 99999-0000" inputMode="tel" /></Field>
          <button type="submit" className="btn-primario" disabled={nome.trim().length < 2}>Adicionar</button>
        </form>
        <ul className="lista-simples">
          {lista.map((c) => (
            <li key={c.id} style={{ opacity: c.ativo ? 1 : 0.55 }}>
              <span>{c.nome}{!c.ativo && <span className="badge-inativo"> inativo</span>}
                {' '}<button type="button" className="btn-link" onClick={() => mudarTelefone(c)}>{c.telefone ? fone(c.telefone) : '+ telefone'}</button></span>
              <button type="button" className={`btn-link ${c.ativo ? 'perigo' : ''}`} onClick={() => alternar(c)}>{c.ativo ? 'Desativar' : 'Reativar'}</button>
            </li>
          ))}
          {lista.length === 0 && <li className="muted">Nenhum entregador cadastrado.</li>}
        </ul>
        <div className="modal-actions"><button type="button" onClick={onClose}>Fechar</button></div>
      </div>
    </Modal>
  );
}
