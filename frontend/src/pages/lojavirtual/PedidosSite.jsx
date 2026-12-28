import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useToast } from '../../context/UiContext.jsx';
import { Field, Modal, Vazio } from '../../components/ui.jsx';
import { brl, dataHora, fmtTel, qtd } from '../../utils/format';
import SomPedidosControle from '../../components/SomPedidosControle.jsx';

// Pedidos do site da loja online (varejo): separar, embalar, enviar com rastreio e entregar, sem a tela de Pedidos.
// Pedido pago no site vira venda quando sai (enviado ou retirado), sem caixa; a pagar na loja, ao finalizar, no caixa aberto.
const FILTROS = [
  ['abertos', 'Em aberto'], ['a_preparar', 'A preparar'], ['aguardando_pagamento', 'Aguardando pagamento'], ['em_separacao', 'Em separação'],
  ['prontos', 'Prontos'], ['enviados', 'Enviados'], ['concluidos', 'Concluídos'], ['cancelados', 'Cancelados'], ['todos', 'Todos'],
];
const COR = { a_preparar: 'warn', aguardando_pagamento: '', em_separacao: 'warn', aguardando_envio: 'warn', pronto_retirada: 'ok', enviado: 'ok', entregue: 'ok', retirado: 'ok', cancelado: 'err' };
const TRANSPORTADORAS = ['Correios', 'Jadlog', 'Loggi', 'J&T Express', 'Total Express', 'Azul Cargo', 'Entrega própria'];
const METODO = { pix: 'Pix', cartao: 'Cartão', mercado_livre: 'Pago no Mercado Livre' };
const NA_LOJA = { dinheiro: 'Dinheiro', pix: 'Pix', cartao: 'Cartão' };
const SIT_PAG = { aprovado: 'pago', pendente: 'aguardando', recusado: 'recusado', expirado: 'expirado', estornado: 'estornado' };

export function rotuloAcao(p) {
  if (p.proxima === 'em_preparo') return 'Iniciar separação';
  if (p.proxima === 'pronto') return p.tipo === 'entrega' ? 'Marcar como embalado' : 'Pronto para retirada';
  if (p.proxima === 'saiu_entrega') return 'Enviar';
  if (p.proxima === 'finalizado') return p.tipo === 'entrega' ? 'Marcar como entregue' : 'Cliente retirou';
  return null;
}
const pagamentoTexto = (pg, tipo) => (pg.tipo === 'online'
  ? (pg.metodo === 'mercado_livre' ? METODO.mercado_livre : `${METODO[pg.metodo] || pg.metodo} pelo site · ${SIT_PAG[pg.situacao] || pg.situacao}`)
  : `${NA_LOJA[pg.forma] || pg.forma || 'A combinar'} na ${tipo === 'entrega' ? 'entrega' : 'retirada'}${pg.pago ? ' · pago' : ''}`);

// Pode entrar no lote "Faturar e gerar etiquetas": envio, pago, antes de sair (Full: o Mercado Livre envia).
const podeLote = (p) => p.tipo === 'entrega' && ['novo', 'em_preparo', 'pronto'].includes(p.status) && p.situacao !== 'aguardando_pagamento'
  && !(p.ml && p.ml.logistica === 'fulfillment');

export default function PedidosSite({ config, onMudou }) {
  const toast = useToast();
  const [marcados, setMarcados] = useState(() => new Set());
  const [lote, setLote] = useState(null); // ids escolhidos para o lote (abre a janela)
  const [filtro, setFiltro] = useState('abertos');
  const [canal, setCanal] = useState('');
  const [busca, setBusca] = useState('');
  const [dados, setDados] = useState(null);
  const [aberto, setAberto] = useState(null);
  const carregar = useCallback(() => api.get(`/loja-virtual/pedidos?situacao=${filtro}${canal ? `&canal=${canal}` : ''}${busca.trim() ? `&busca=${encodeURIComponent(busca.trim())}` : ''}`)
    .then(setDados).catch((err) => toast.erro(err)), [filtro, canal, busca, toast]);
  useEffect(() => { const t = setTimeout(carregar, busca ? 250 : 0); return () => clearTimeout(t); }, [carregar, busca]);
  // Atualiza sozinho: a cada 15 s, na hora em que chega pedido novo (aviso lateral) e ao voltar para a aba.
  useEffect(() => {
    const t = setInterval(carregar, 15000);
    const aoChegar = () => carregar();
    const aoVoltar = () => { if (!document.hidden) carregar(); };
    window.addEventListener('girostock:pedido-novo', aoChegar);
    document.addEventListener('visibilitychange', aoVoltar);
    return () => { clearInterval(t); window.removeEventListener('girostock:pedido-novo', aoChegar); document.removeEventListener('visibilitychange', aoVoltar); };
  }, [carregar]);
  // Vindo do aviso de pedido novo: abre o pedido direto.
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const id = location.state && location.state.abrir;
    if (id) { setAberto(id); navigate('/loja-virtual/pedidos', { replace: true, state: null }); }
  }, [location.state, navigate]);
  const mudou = () => { carregar(); if (onMudou) onMudou(); window.dispatchEvent(new Event('girostock:pedidos-mudaram')); };

  return (
    <div className="card">
      <div className="ped-head" style={{ marginBottom: 6 }}><h3 style={{ margin: 0 }}>Pedidos do site</h3><SomPedidosControle /></div>
      <p className="form-hint" style={{ marginTop: 0 }}>
        Separe, embale e envie com o código de rastreio. O cliente acompanha cada etapa no site e recebe e-mail quando o pedido é enviado ou fica pronto para retirada.
      </p>
      <div className="es-chips" role="group" aria-label="Situação">
        {FILTROS.map(([k, nome]) => (
          <button key={k} type="button" className={`es-chip ${filtro === k ? 'on' : ''}`} onClick={() => setFiltro(k)}>
            {nome}{dados && dados.contagem[k] > 0 && k !== 'todos' ? ` (${dados.contagem[k]})` : ''}
          </button>
        ))}
      </div>
      <div className="botoes-linha" style={{ marginBottom: 6 }}>
        <select value={canal} onChange={(e) => setCanal(e.target.value)} aria-label="Canal">
          <option value="">Todos os canais</option><option value="site">Site da loja</option><option value="mercado_livre">Mercado Livre</option>
        </select>
      </div>
      <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar por nº, cliente, telefone ou rastreio" aria-label="Buscar pedido" style={{ width: '100%' }} />
      {dados && dados.pedidos.some(podeLote) && (
        <div className="lote-barra">
          <button type="button" className="btn-link" onClick={() => setMarcados(new Set(dados.pedidos.filter(podeLote).map((p) => p.id)))}>Selecionar todos prontos para embalar</button>
          {marcados.size > 0 && <button type="button" className="btn-link" onClick={() => setMarcados(new Set())}>Limpar seleção</button>}
          <button type="button" className="btn-primario" disabled={!marcados.size} onClick={() => setLote([...marcados])}>
            Faturar e gerar etiquetas{marcados.size ? ` (${marcados.size})` : ''}
          </button>
        </div>
      )}
      {!dados ? <p className="muted">Carregando…</p> : dados.pedidos.length === 0 ? <Vazio>Nenhum pedido {busca ? 'encontrado' : 'nesta situação'}.</Vazio> : (
        <div className="tabela-wrap" style={{ marginTop: 10 }}>
          <table className="tabela-cartoes">
            <thead><tr><th style={{ width: 34 }} aria-label="Selecionar" /><th>Pedido</th><th>Cliente</th><th>Entrega</th><th className="num">Total</th><th>Pagamento</th><th>Situação</th><th /></tr></thead>
            <tbody>
              {dados.pedidos.map((p) => (
                <tr key={p.id} className="linha-clicavel" onClick={() => setAberto(p.id)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    {podeLote(p) && <input type="checkbox" aria-label={`Selecionar pedido nº ${p.numero}`} checked={marcados.has(p.id)}
                      onChange={(e) => setMarcados((m) => { const n = new Set(m); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })} />}
                  </td>
                  <td><b>nº {p.numero}</b>{p.canal === 'mercado_livre' && <span className="canal-ml">Mercado Livre</span>}<div className="celula-sub">{dataHora(p.criado_em)}</div></td>
                  <td>{p.cliente_nome}<div className="celula-sub">{fmtTel(p.cliente_telefone)}</div></td>
                  <td>{p.tipo === 'entrega' ? (p.frete ? p.frete.servico : p.ml && p.ml.mercado_envios ? `Mercado Envios${p.ml.envio_status_nome ? ` · ${p.ml.envio_status_nome}` : ''}` : p.ml ? 'Envio pela loja (Melhor Envio)' : 'Entrega da loja') : 'Retirada'}<div className="celula-sub">{p.itens} {p.itens === 1 ? 'item' : 'itens'}{p.frete && p.frete.etiqueta ? ' · etiqueta ok' : ''}</div></td>
                  <td className="num">{brl(p.total)}</td>
                  <td>{pagamentoTexto(p.pagamento, p.tipo)}</td>
                  <td><span className={`ped-pill ${COR[p.situacao] || ''}`}>{p.situacao_nome}</span>{p.rastreio && p.rastreio.codigo && <div className="celula-sub">{p.rastreio.codigo}</div>}</td>
                  <td className="num">{rotuloAcao(p) && <button type="button" className="btn-link" onClick={(e) => { e.stopPropagation(); setAberto(p.id); }}>{rotuloAcao(p)} ›</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {lote && <LoteEtiquetas ids={lote} onClose={() => setLote(null)} onFeito={() => { setMarcados(new Set()); mudou(); }} />}
      {aberto && <DetalhePedido id={aberto} config={config} onClose={() => setAberto(null)} onMudou={mudou} />}
    </div>
  );
}

const SIT_NOTA = { processando: 'enviando…', autorizada: 'autorizada', rejeitada: 'rejeitada pela SEFAZ', erro: 'não enviada', cancelada: 'cancelada', contingencia: 'aguardando a SEFAZ' };
async function abrirDanfe(nota, toast) {
  const janela = window.open('', '_blank');
  try {
    const res = await fetch(`/api/fiscal/notas/${nota.id}/danfe`, { headers: { Authorization: `Bearer ${localStorage.getItem('girostock_token')}` } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).erro || 'DANFE indisponível');
    const url = URL.createObjectURL(await res.blob());
    if (janela) janela.location = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) { if (janela) janela.close(); toast.erro(err); }
}
// NF-e de venda do pedido (envio por transportadora): situacao, DANFE e emitir/reenviar.
function NotaDoPedido({ p, salvando, onEmitir }) {
  const toast = useToast();
  const n = p.nfe.nota;
  const podeEmitir = p.situacao !== 'cancelado' && p.situacao !== 'aguardando_pagamento' && (!n || ['rejeitada', 'erro'].includes(n.situacao));
  return (
    <div className="lv-etiqueta">
      <div style={{ flex: 1, minWidth: 200 }}>
        <div className="field-label">Nota fiscal (NF-e)</div>
        {n ? (
          <>
            <b>NF-e nº {n.numero}</b> · série {n.serie} · <span className={n.situacao === 'autorizada' ? 'texto-ok' : ['rejeitada', 'erro'].includes(n.situacao) ? 'texto-erro' : ''}>{SIT_NOTA[n.situacao] || n.situacao}</span>{n.teste ? ' · teste, sem valor fiscal' : ''}
            {['rejeitada', 'erro'].includes(n.situacao) && n.motivo && <div className="celula-sub texto-erro">{n.motivo}</div>}
            {n.pendencia === 'devolucao' && <div className="celula-sub">Precisa de NF-e de devolução (veja em Notas fiscais).</div>}
            {n.situacao === 'autorizada' && <div className="celula-sub">A chave vai na etiqueta. Imprima o DANFE e coloque na caixa.</div>}
          </>
        ) : p.nfe.falha ? (
          <div className="celula-sub texto-erro">Não emitida: {p.nfe.falha}</div>
        ) : (
          <div className="celula-sub">Sai sozinha ao marcar o pedido como "Embalado".</div>
        )}
      </div>
      {n && ['autorizada', 'cancelada'].includes(n.situacao) && <button type="button" onClick={() => abrirDanfe(n, toast)}>Ver DANFE</button>}
      {podeEmitir && <button type="button" className="btn-primario" onClick={onEmitir} disabled={salvando}>{n ? 'Reenviar NF-e' : 'Emitir NF-e'}</button>}
    </div>
  );
}

// Venda do Mercado Livre: numero, comprador, Mercado Envios, tarifa, quanto a loja recebe, XML da nota e a etiqueta.
function VendaMl({ p, onAtualizado }) {
  const toast = useToast();
  const [informando, setInformando] = useState(false);
  const m = p.ml;
  const r = m.rastreio_ml;
  async function informar() {
    setInformando(true);
    try { onAtualizado(await api.post(`/loja-virtual/pedidos/${p.id}/rastreio-ml`, {})); toast.sucesso('Mercado Livre atualizado'); } catch (err) { toast.erro(err); } finally { setInformando(false); }
  }
  async function etiqueta() {
    const janela = window.open('', '_blank');
    try {
      const res = await fetch(`/api/loja-virtual/pedidos/${p.id}/etiqueta-ml`, { headers: { Authorization: `Bearer ${localStorage.getItem('girostock_token')}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).erro || 'etiqueta indisponível');
      const url = URL.createObjectURL(await res.blob());
      if (janela) janela.location = url; else window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) { if (janela) janela.close(); toast.erro(err); }
  }
  return (
    <div className="lv-etiqueta">
      <div style={{ flex: 1, minWidth: 220 }}>
        <div className="field-label">Venda no Mercado Livre</div>
        <b>nº {m.pedido}</b>{m.comprador ? ` · comprador ${m.comprador}` : ''}
        {m.mercado_envios
          ? <div className="celula-sub">Mercado Envios{m.envio_status_nome ? `: ${m.envio_status_nome}` : ''}{m.logistica === 'fulfillment' ? ' (Full: o Mercado Livre envia)' : ''}</div>
          : <div className="celula-sub">Envio pela loja (etiqueta do Melhor Envio)</div>}
        {r && r.recebe && (r.informado
          ? <div className="celula-sub texto-ok">Mercado Livre avisado: {r.informado}{r.codigo ? ` · rastreio ${r.codigo}` : ''}{r.em ? ` (${dataHora(r.em)})` : ''}</div>
          : !r.erro && <div className="celula-sub">Ao marcar como enviado, o rastreio vai sozinho para o Mercado Livre (e depois o "entregue").</div>)}
        {r && r.recebe && r.erro && <div className="celula-sub texto-erro">O Mercado Livre não recebeu o rastreio: {r.erro}{r.desistiu ? ' · tentativas automáticas encerradas' : ' · o GiroStock tenta de novo sozinho'}</div>}
        {r && !r.recebe && <div className="celula-sub">Esta venda não tem envio no Mercado Livre: o comprador não vê o rastreio lá. Combine pelas mensagens da venda.</div>}
        <div className="celula-sub">Tarifa do Mercado Livre: {brl(m.tarifa)}{m.frete_vendedor > 0 ? ` · frete pago pela loja: ${brl(m.frete_vendedor)}` : ''} · <b>você recebe {brl(m.recebe)}</b></div>
        {m.nota_enviada_em ? <div className="celula-sub texto-ok">XML da NF-e enviado ao Mercado Livre</div> : m.nota_erro ? <div className="celula-sub texto-erro">XML não enviado: {m.nota_erro}</div> : null}
        {p.status !== 'cancelado' && p.status !== 'finalizado' && <div className="celula-sub">Cancelamento é feito no Mercado Livre; o GiroStock acompanha sozinho.</div>}
      </div>
      {m.mercado_envios && m.logistica !== 'fulfillment' && !['cancelado'].includes(p.situacao) && <button type="button" onClick={etiqueta}>Etiqueta do Mercado Envios</button>}
      {r && r.recebe && (r.pendente || r.erro) && ['saiu_entrega', 'finalizado'].includes(p.status) && <button type="button" onClick={informar} disabled={informando}>{informando ? 'Informando…' : 'Informar rastreio ao Mercado Livre'}</button>}
    </div>
  );
}

function DetalhePedido({ id, config, onClose, onMudou }) {
  const toast = useToast();
  const [p, setP] = useState(null);
  const [envio, setEnvio] = useState(null); // formulario de envio/rastreio
  const [forma, setForma] = useState('');
  const [cancelando, setCancelando] = useState(null);
  const [salvando, setSalvando] = useState(false);
  const [nfe, setNfe] = useState(null); // chave da NF-e ao comprar a etiqueta (quando a loja nao usa declaracao de conteudo)
  useEffect(() => { api.get(`/loja-virtual/pedidos/${id}`).then(setP).catch((err) => { toast.erro(err); onClose(); }); }, [id, toast, onClose]);
  if (!p) return <Modal titulo="Pedido do site" onClose={onClose}><p className="muted">Carregando…</p></Modal>;

  const precisaForma = p.proxima === 'finalizado' && p.pagamento.tipo !== 'online' && !p.pagamento.pago;
  async function executar(fn, msg) {
    setSalvando(true);
    try { setP(await fn()); toast.sucesso(msg); onMudou(); setEnvio(null); setCancelando(null); } catch (err) { toast.erro(err); } finally { setSalvando(false); }
  }
  const etiqueta = p.frete && p.frete.etiqueta;
  function comprarEtiqueta() {
    if (config && config.envio && !config.envio.nfe && !config.envio.declaracao && nfe === null) return setNfe('');
    return executar(() => api.post(`/loja-virtual/pedidos/${p.id}/etiqueta`, { nfe: nfe || undefined }), 'Etiqueta comprada: imprima e cole na embalagem');
  }
  async function imprimirEtiqueta() {
    const janela = window.open('', '_blank');
    try { const r = await api.get(`/loja-virtual/pedidos/${p.id}/etiqueta`); if (janela) janela.location = r.url; else window.location.href = r.url; } catch (err) { if (janela) janela.close(); toast.erro(err); }
  }
  function avancar() {
    if (p.proxima === 'saiu_entrega' && (etiqueta || p.canal === 'mercado_livre')) return executar(() => api.post(`/loja-virtual/pedidos/${p.id}/avancar`, { para: 'saiu_entrega' }), p.canal === 'mercado_livre' ? 'Marcado como enviado (Mercado Envios)' : 'Pedido enviado: o cliente foi avisado');
    if (p.proxima === 'saiu_entrega') return setEnvio({ transportadora: p.frete ? p.frete.servico : 'Correios', rastreio_codigo: '', rastreio_url: '' });
    const corpo = { para: p.proxima };
    if (precisaForma) {
      const f = p.pagamento.forma === 'cartao' ? forma : p.pagamento.forma;
      if (!f) return toast.erro('Escolha se o cartão foi crédito ou débito');
      corpo.forma_pagamento = f;
    }
    return executar(() => api.post(`/loja-virtual/pedidos/${p.id}/avancar`, corpo), rotuloAcao(p) === 'Iniciar separação' ? 'Separação iniciada' : 'Pedido atualizado');
  }
  function enviar(e) {
    e.preventDefault();
    const jaEnviado = p.status === 'saiu_entrega' || p.status === 'finalizado';
    executar(
      () => (jaEnviado ? api.put(`/loja-virtual/pedidos/${p.id}/rastreio`, { ...envio, avisar_cliente: true }) : api.post(`/loja-virtual/pedidos/${p.id}/avancar`, { para: 'saiu_entrega', ...envio })),
      jaEnviado ? 'Rastreio atualizado' : 'Pedido enviado: o cliente foi avisado',
    );
  }
  function imprimir() {
    const w = window.open('', '_blank', 'width=720,height=900');
    if (!w) return;
    const esc = (t) => String(t === null || t === undefined ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Pedido ${p.numero}</title><style>
      body{font:14px system-ui,sans-serif;margin:24px;color:#111} h1{font-size:20px;margin:0 0 4px} table{width:100%;border-collapse:collapse;margin-top:12px}
      td,th{border-bottom:1px solid #ccc;padding:6px 4px;text-align:left} .n{text-align:right} .box{border:1px solid #999;padding:10px;margin-top:12px}</style></head><body>
      <h1>Pedido nº ${p.numero}</h1><div>${esc(dataHora(p.criado_em))} · ${p.tipo === 'entrega' ? 'Envio' : 'Retirada na loja'}</div>
      <div class="box"><b>${esc(p.cliente_nome)}</b> · ${esc(fmtTel(p.cliente_telefone))}${p.endereco ? `<br>${esc(p.endereco)}` : ''}</div>
      <table><tr><th>✔</th><th>Qtd</th><th>Produto</th><th>Código</th></tr>${p.itens.map((i) => `<tr><td>☐</td><td>${esc(qtd(i.quantidade, i.unidade))}</td><td>${esc(i.nome)}${i.complementos.length ? `<br><small>${esc(i.complementos.map((c) => c.nome).join(', '))}</small>` : ''}${i.observacao ? `<br><small>Obs.: ${esc(i.observacao)}</small>` : ''}</td><td>${esc(i.codigo || '')}</td></tr>`).join('')}</table>
      ${p.observacao ? `<div class="box">Observação: ${esc(p.observacao)}</div>` : ''}<script>window.print()</script></body></html>`);
    w.document.close();
  }

  const acao = rotuloAcao(p);
  return (
    <Modal
      titulo={`Pedido nº ${p.numero}`}
      subtitulo={<><span className={`ped-pill ${COR[p.situacao] || ''}`}>{p.situacao_nome}</span> · {dataHora(p.criado_em)} · {p.tipo === 'entrega' ? 'Envio' : 'Retirada na loja'}</>}
      onClose={onClose}
      largura="larga"
      acoes={(
        <>
          {p.pode_cancelar && <button type="button" className="btn-link perigo" onClick={() => setCancelando('')} disabled={salvando}>Cancelar pedido</button>}
          <button type="button" className="btn-link" onClick={imprimir}>Imprimir separação</button>
          {acao && <button type="button" onClick={avancar} disabled={salvando}>{acao}</button>}
        </>
      )}
    >
      <div className="form-stack">
        {p.situacao === 'aguardando_pagamento' && <p className="form-hint" style={{ margin: 0 }}>Aguardando o cliente pagar no site. A separação libera assim que o pagamento for aprovado.</p>}
        {precisaForma && p.pagamento.forma === 'cartao' && (
          <Field label="Cartão recebido como">
            <select value={forma} onChange={(e) => setForma(e.target.value)}><option value="">Escolha…</option><option value="cartao_credito">Crédito</option><option value="cartao_debito">Débito</option></select>
          </Field>
        )}
        {precisaForma && <p className="form-hint" style={{ margin: 0 }}>O pagamento é recebido na {p.tipo === 'entrega' ? 'entrega' : 'retirada'}: a venda entra no caixa aberto da loja.</p>}

        {p.ml && <VendaMl p={p} onAtualizado={setP} />}
        {p.nfe && <NotaDoPedido p={p} salvando={salvando} onEmitir={() => executar(() => api.post(`/loja-virtual/pedidos/${p.id}/nfe`), 'NF-e enviada à SEFAZ')} />}

        {p.frete && (
          <div className="lv-etiqueta">
            <div style={{ flex: 1, minWidth: 200 }}>
              <div className="field-label">Envio escolhido pelo cliente</div>
              <b>{p.frete.servico}</b>{p.frete.prazo_dias ? ` · até ${p.frete.prazo_dias} dias úteis` : ''}
              <div className="celula-sub">Cobrado do cliente: {p.taxa_entrega > 0 ? brl(p.taxa_entrega) : 'grátis'}{p.frete.custo !== null ? ` · cotado: ${brl(p.frete.custo)}` : ''}</div>
              {etiqueta && <div className="celula-sub">Etiqueta: {etiqueta.nome_status}{etiqueta.comprada_em ? ` · ${dataHora(etiqueta.comprada_em)}` : ''}</div>}
            </div>
            {etiqueta ? (
              <button type="button" onClick={imprimirEtiqueta}>Imprimir etiqueta</button>
            ) : ['em_separacao', 'aguardando_envio'].includes(p.situacao) && (
              <button type="button" className="btn-primario" onClick={comprarEtiqueta} disabled={salvando}>Comprar etiqueta</button>
            )}
            {nfe !== null && !etiqueta && (
              <div className="botoes-linha" style={{ width: '100%' }}>
                <input value={nfe} onChange={(ev) => setNfe(ev.target.value.replace(/\D/g, '').slice(0, 44))} placeholder="Chave da NF-e (44 números)" aria-label="Chave da NF-e" style={{ flex: 1 }} />
                <button type="button" className="btn-primario" onClick={comprarEtiqueta} disabled={salvando || nfe.length !== 44}>Confirmar compra</button>
              </div>
            )}
          </div>
        )}
        {envio && (
          <form className="card form-stack" onSubmit={enviar} style={{ margin: 0 }}>
            <b>Dados do envio</b>
            <div className="form-grid">
              <Field label="Transportadora">
                <input list="lv-transportadoras" value={envio.transportadora} onChange={(e) => setEnvio({ ...envio, transportadora: e.target.value })} required maxLength={60} />
              </Field>
              <Field label="Código de rastreio" hint="Opcional (entrega própria não tem)">
                <input value={envio.rastreio_codigo} onChange={(e) => setEnvio({ ...envio, rastreio_codigo: e.target.value.toUpperCase() })} maxLength={60} placeholder="Ex.: AA123456789BR" />
              </Field>
            </div>
            <Field label="Link para acompanhar" hint="Opcional: o cliente vê um botão “Acompanhar entrega” no site">
              <input type="url" value={envio.rastreio_url} onChange={(e) => setEnvio({ ...envio, rastreio_url: e.target.value })} placeholder="https://…" />
            </Field>
            <datalist id="lv-transportadoras">{TRANSPORTADORAS.map((t) => <option key={t} value={t} />)}</datalist>
            <div className="botoes-linha">
              <button type="button" className="btn-link" onClick={() => setEnvio(null)}>Voltar</button>
              <button type="submit" disabled={salvando}>{p.status === 'pronto' ? 'Confirmar envio' : 'Salvar rastreio'}</button>
            </div>
          </form>
        )}
        {cancelando !== null && (
          <form className="card form-stack" onSubmit={(e) => { e.preventDefault(); executar(() => api.post(`/loja-virtual/pedidos/${p.id}/cancelar`, { motivo: cancelando }), 'Pedido cancelado'); }} style={{ margin: 0 }}>
            <Field label="Motivo do cancelamento" hint={p.pagamento.tipo === 'online' && p.pagamento.situacao === 'aprovado' ? 'O valor pago volta para o cliente pelo Mercado Pago.' : undefined}>
              <input value={cancelando} onChange={(e) => setCancelando(e.target.value)} required minLength={3} maxLength={200} autoFocus />
            </Field>
            <div className="botoes-linha">
              <button type="button" className="btn-link" onClick={() => setCancelando(null)}>Voltar</button>
              <button type="submit" className="perigo" disabled={salvando}>Cancelar pedido</button>
            </div>
          </form>
        )}

        <div className="form-grid">
          <div>
            <div className="field-label">Cliente</div>
            <b>{p.cliente_nome}</b>
            <div className="celula-sub">{fmtTel(p.cliente_telefone)}{p.cliente_email ? ` · ${p.cliente_email}` : ''}</div>
            {p.cliente_telefone && <a className="btn-link" href={`https://wa.me/55${String(p.cliente_telefone).replace(/\D/g, '')}?text=${encodeURIComponent(`Olá! Sobre o seu pedido nº ${p.numero}`)}`} target="_blank" rel="noreferrer">WhatsApp ↗</a>}
          </div>
          <div>
            <div className="field-label">{p.tipo === 'entrega' ? 'Endereço de entrega' : 'Retirada'}</div>
            {p.tipo === 'entrega' ? p.endereco : 'O cliente retira na loja'}
          </div>
        </div>

        {p.rastreio && (
          <div>
            <div className="field-label">Envio</div>
            {p.rastreio.transportadora}{p.rastreio.codigo && <> · <b>{p.rastreio.codigo}</b></>}{p.rastreio.url && <> · <a href={p.rastreio.url} target="_blank" rel="noreferrer">acompanhar ↗</a></>}
            {p.enviado_em && <span className="celula-sub"> · enviado {dataHora(p.enviado_em)}</span>}
            {!envio && <> · <button type="button" className="btn-link" onClick={() => setEnvio({ transportadora: p.rastreio.transportadora || '', rastreio_codigo: p.rastreio.codigo || '', rastreio_url: p.rastreio.url || '' })}>Corrigir</button></>}
          </div>
        )}

        <div className="tabela-wrap">
          <table className="tabela-cartoes">
            <thead><tr><th>Produto</th><th className="num">Qtd</th><th className="num">Preço</th><th className="num">Subtotal</th></tr></thead>
            <tbody>
              {p.itens.map((i, n) => (
                <tr key={n}>
                  <td>{i.nome}{i.codigo && <div className="celula-sub">cód. {i.codigo}</div>}{i.complementos.length > 0 && <div className="celula-sub">{i.complementos.map((c) => `${c.quantidade > 1 ? `${c.quantidade}x ` : ''}${c.nome}`).join(', ')}</div>}{i.observacao && <div className="celula-sub">Obs.: {i.observacao}</div>}</td>
                  <td className="num">{qtd(i.quantidade, i.unidade)}</td>
                  <td className="num">{brl(i.preco_unitario)}</td>
                  <td className="num">{brl(i.subtotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="lv-resumo-pedido">
          <div><span>Produtos</span><span>{brl(p.subtotal)}</span></div>
          {p.tipo === 'entrega' && <div><span>{p.frete ? `Frete (${p.frete.servico})` : 'Entrega'}</span><span>{p.taxa_entrega > 0 ? brl(p.taxa_entrega) : 'Grátis'}</span></div>}
          {p.desconto - p.desconto_pix > 0.004 && <div><span>Desconto{p.cupom ? ` (${p.cupom})` : ''}</span><span>− {brl(p.desconto - p.desconto_pix)}</span></div>}
          {p.desconto_pix > 0 && <div><span>Desconto no Pix</span><span>− {brl(p.desconto_pix)}</span></div>}
          <div className="total"><span>Total</span><b>{brl(p.total)}</b></div>
          <div className="celula-sub">
            {pagamentoTexto(p.pagamento, p.tipo)}
            {p.pagamento.detalhe && p.pagamento.detalhe.parcelas > 1 ? ` · ${p.pagamento.detalhe.parcelas}x` : ''}
            {p.pagamento.detalhe && p.pagamento.detalhe.bandeira ? ` · ${p.pagamento.detalhe.bandeira}${p.pagamento.detalhe.final_cartao ? ` •${p.pagamento.detalhe.final_cartao}` : ''}` : ''}
            {p.pagamento.troco_para ? ` · troco para ${brl(p.pagamento.troco_para)}` : ''}
            {p.venda_numero ? ` · venda nº ${p.venda_numero}` : ''}
          </div>
        </div>
        {p.maior_idade_declarada_em && <p className="form-hint" style={{ margin: 0 }}>+18: o cliente declarou ter 18 anos ou mais em {dataHora(p.maior_idade_declarada_em)}. Confira o documento na entrega/retirada.</p>}
        {p.observacao && <p style={{ margin: 0 }}><span className="field-label">Observação do cliente</span><br />{p.observacao}</p>}
        {p.motivo_cancelamento && <p style={{ margin: 0 }} className="erro-texto">Cancelado: {p.motivo_cancelamento}</p>}

        <details>
          <summary>Histórico</summary>
          <ul className="lv-historico">
            {p.historico.map((h, i) => <li key={i}><span>{h.nome}</span><span className="celula-sub">{dataHora(h.em)}{h.por ? ` · ${h.por}` : ''}</span></li>)}
          </ul>
        </details>
      </div>
    </Modal>
  );
}

// Lote: previa (o que acontece com cada pedido e o valor do Melhor Envio) -> confirma -> acompanha -> baixa o PDF.
const FONTE_CURTA = { mercado_livre: 'Mercado Livre', melhor_envio: 'Melhor Envio', full: 'Full', nenhuma: '—' };
const NOTA_TXT = { tem: 'já emitida', emitir: 'emitir agora', desligada: 'NF-e desligada' };
function LoteEtiquetas({ ids, onClose, onFeito }) {
  const toast = useToast();
  const [prev, setPrev] = useState(null);
  const [lote, setLote] = useState(null);
  const [enviando, setEnviando] = useState(false);
  useEffect(() => { api.post('/loja-virtual/lotes/previa', { pedidos: ids }).then(setPrev).catch((err) => { toast.erro(err); onClose(); }); }, [ids, toast, onClose]);
  useEffect(() => {
    if (!lote || lote.situacao !== 'processando') return undefined;
    const t = setTimeout(() => api.get(`/loja-virtual/lotes/${lote.id}`).then((l) => { setLote(l); if (l.situacao !== 'processando') onFeito(); }).catch((err) => toast.erro(err)), 1500);
    return () => clearTimeout(t);
  }, [lote, toast, onFeito]);

  async function gerar() {
    setEnviando(true);
    try { setLote(await api.post('/loja-virtual/lotes', { pedidos: ids, valor_confirmado: prev.total_melhor_envio })); } catch (err) { toast.erro(err); } finally { setEnviando(false); }
  }
  async function baixar() {
    try {
      const res = await fetch(`/api/loja-virtual/lotes/${lote.id}/pdf`, { headers: { Authorization: `Bearer ${localStorage.getItem('girostock_token')}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).erro || 'não foi possível baixar o PDF');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = `etiquetas-e-notas-${new Date().toISOString().slice(0, 10)}.pdf`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) { toast.erro(err); }
  }

  const linhas = lote ? lote.pedidos : prev ? prev.pedidos : [];
  return (
    <Modal titulo="Faturar e gerar etiquetas" onClose={onClose} largura="extra">
      {!prev ? <p className="muted">Conferindo os pedidos…</p> : (
        <div className="form-stack">
          {!lote && (
            <p className="muted" style={{ margin: 0 }}>
              Emite a NF-e de quem ainda não tem, pega a etiqueta no lugar certo de cada pedido e junta tudo num PDF: a etiqueta e, logo depois, o DANFE de cada caixa.
            </p>
          )}
          <div className="tabela-wrap">
            <table className="tabela-cartoes lote-tabela">
              <thead><tr><th>Pedido</th><th>Nota</th><th>Etiqueta</th><th className="num">Melhor Envio</th><th>Situação</th></tr></thead>
              <tbody>
                {linhas.map((l) => {
                  const pv = prev.pedidos.find((x) => x.id === l.id) || {};
                  const sit = lote ? l.situacao : pv.problema ? 'problema' : 'pronto_para_gerar';
                  return (
                    <tr key={l.id}>
                      <td><b>nº {l.numero}</b>{l.canal === 'mercado_livre' && <span className="canal-ml">Mercado Livre</span>}<div className="celula-sub">{pv.cliente}</div></td>
                      <td>{lote && l.nota ? `nº ${l.nota}` : NOTA_TXT[pv.nota] || '—'}</td>
                      <td>{FONTE_CURTA[pv.etiqueta] || '—'}{pv.servico && <div className="celula-sub">{pv.servico}</div>}{pv.ja_tem_etiqueta && <div className="celula-sub">já comprada</div>}</td>
                      <td className="num">{pv.custo ? brl(pv.custo) : '—'}</td>
                      <td>
                        {sit === 'problema' ? <span className="texto-erro">{l.problema || pv.problema}</span>
                          : sit === 'pronto' ? <span className="ped-pill ok">Pronto</span>
                            : sit === 'gerando' ? <span className="ped-pill warn">Gerando…</span>
                              : sit === 'aguardando' ? <span className="muted">Na fila</span> : <span className="muted">Vai gerar</span>}
                        {l.aviso && <div className="celula-sub">{l.aviso}</div>}
                        {l.link_etiqueta && <div className="celula-sub"><a href={l.link_etiqueta} target="_blank" rel="noreferrer">abrir etiqueta do Melhor Envio</a></div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!lote ? (
            <>
              {prev.total_melhor_envio > 0 && (
                <div className="aviso-box">Etiquetas do Melhor Envio: <b>{brl(prev.total_melhor_envio)}</b> saem do saldo da conta do Melhor Envio (valor da cotação; pode variar centavos).</div>
              )}
              <div className="botoes-linha" style={{ justifyContent: 'flex-end' }}>
                <button type="button" onClick={onClose}>Voltar</button>
                <button type="button" className="btn-primario" disabled={enviando || !prev.prontos} onClick={gerar}>
                  {prev.total_melhor_envio > 0 ? `Confirmar ${brl(prev.total_melhor_envio)} e gerar` : 'Gerar'} ({prev.prontos} {prev.prontos === 1 ? 'pedido' : 'pedidos'})
                </button>
              </div>
            </>
          ) : lote.situacao === 'processando' ? (
            <p className="muted" style={{ margin: 0 }}>Gerando… {lote.prontos} de {lote.prontos + lote.faltam} prontos. Pode deixar esta janela aberta.</p>
          ) : (
            <div className="botoes-linha" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{lote.prontos} {lote.prontos === 1 ? 'pedido pronto' : 'pedidos prontos'}{lote.com_problema ? ` · ${lote.com_problema} com problema (corrija e gere de novo)` : ''}{lote.situacao === 'interrompido' ? ' · interrompido: gere de novo' : ''}</span>
              <span className="botoes-linha">
                <button type="button" onClick={onClose}>Fechar</button>
                {lote.tem_pdf && <button type="button" className="btn-primario" onClick={baixar}>Baixar PDF ({lote.paginas} {lote.paginas === 1 ? 'página' : 'páginas'})</button>}
              </span>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
