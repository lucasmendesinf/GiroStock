import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/UiContext.jsx';
import { Field, Modal } from './ui.jsx';
import { dataHora } from '../utils/format';

// Status da loja: situacao de cada canal (Site, iFood, 99Food) e as acoes Pausar / Fechar / Abrir agora.
const COR = { aberta: 'ok', pausada: 'warn', fechada: 'err', fechada_horario: 'muted', fora_do_ar: 'muted', indisponivel: 'err', sem_controle: 'muted' };
const ROTULO = { aberta: 'Aberta', pausada: 'Pausada', fechada: 'Fechada', fechada_horario: 'Fechada pelo horário', fora_do_ar: 'Fora do ar', indisponivel: 'Indisponível', sem_controle: 'Pelo app' };
const TEMPOS = [[15, '15 min'], [30, '30 min'], [60, '1 hora'], [120, '2 horas']];
const MOTIVOS = ['Cozinha cheia', 'Sem entregador', 'Falta de produtos', 'Problema técnico'];
const parado = (c) => ['pausada', 'fechada'].includes(c.estado);
const hora = (iso) => (iso ? dataHora(iso).slice(-5) : '');
const hojeSP = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

function detalhe(c) {
  if (c.canal === 'site' && c.estado === 'fechada_horario') return c.texto ? c.texto.replace(/^a loja está fechada: /, '') : '';
  if (c.canal === 'ifood' && c.estado === 'indisponivel') return (c.no_ifood && (c.no_ifood.motivos[0] || c.no_ifood.mensagem)) || 'o iFood deixou a loja indisponível';
  if (c.canal === '99food' && c.estado === 'sem_controle') return 'abrir e pausar pelo app da 99Food';
  if (parado(c)) return `${c.ate_texto ? `até ${c.ate_texto}` : 'até abrir'}${c.motivo ? ` · ${c.motivo}` : ''}`;
  if (c.estado === 'aberta' && c.fora_do_horario) return 'fora do horário';
  return '';
}

export default function StatusLoja({ locationId, compacto = false }) {
  const toast = useToast();
  const [s, setS] = useState(null);
  const [modal, setModal] = useState(null); // 'pausa' | 'fechada' | 'abrir'

  const carregar = useCallback(async (atualizar = false) => {
    if (!locationId) return;
    try { setS(await api.get(`/status-loja?location_id=${locationId}${atualizar ? '&atualizar=1' : ''}`)); } catch { setS(null); }
  }, [locationId]);
  useEffect(() => {
    setS(null);
    carregar(true);
    const t = setInterval(() => carregar(), 30000);
    return () => clearInterval(t);
  }, [carregar]);

  if (!s || s.canais.length === 0) return null;
  const parados = s.canais.filter(parado);
  const programados = s.registros.filter((r) => !r.ativa);
  const siteFechadoHorario = s.canais.some((c) => c.canal === 'site' && c.estado === 'fechada_horario');

  async function feito(r, msg) {
    toast.sucesso(msg);
    for (const a of (r && r.avisos) || []) toast.erro(a);
    setModal(null);
    await carregar(true);
  }
  async function cancelar(reg) {
    try { await feito(await api.del(`/status-loja/registros/${reg.id}`), 'Cancelado'); } catch (err) { toast.erro(err); }
  }

  return (
    <div className={`sl-card ${parados.length ? 'sl-alerta' : ''} ${compacto ? 'sl-compacto' : ''}`}>
      {parados.length > 0 && (
        <div className="sl-faixa">
          ⏸ {parados.map((c) => c.nome).join(', ')} {parados.length > 1 ? 'estão' : 'está'} sem receber pedidos{parados[0].ate_texto ? ` até ${parados[0].ate_texto}` : ''}
          {parados[0].motivo ? ` · ${parados[0].motivo}` : ''}
        </div>
      )}
      <div className="sl-linha">
        <b className="sl-titulo">Status da loja</b>
        <div className="sl-canais">
          {s.canais.map((c) => (
            <span key={c.canal} className={`sl-canal ${COR[c.estado] || 'muted'}`} title={c.texto || ''}>
              <i className="sl-ponto" />
              <b>{c.nome}</b> {ROTULO[c.estado] || c.estado}
              {detalhe(c) && <small> · {detalhe(c)}</small>}
              {c.erro && <small className="sl-erro" title={c.erro}> ⚠</small>}
            </span>
          ))}
        </div>
        <div className="sl-acoes">
          {(parados.length > 0 || siteFechadoHorario) && <button type="button" className="btn-primario" onClick={() => setModal('abrir')}>Abrir agora</button>}
          <button type="button" onClick={() => setModal('pausa')}>Pausar</button>
          <button type="button" onClick={() => setModal('fechada')}>Fechar</button>
        </div>
      </div>
      {programados.length > 0 && (
        <div className="sl-programados">
          {programados.map((r) => (
            <span key={r.id}>📅 {r.tipo === 'fechada' ? 'Fechada' : 'Pausa'} em {dataHora(r.inicio).slice(0, 5)} {hora(r.inicio) !== '00:00' ? `às ${hora(r.inicio)}` : '(dia todo)'} · {r.canais.map((c) => ({ site: 'Site', ifood: 'iFood', '99food': '99Food' }[c])).join(', ')}{r.motivo ? ` · ${r.motivo}` : ''}
              <button type="button" className="btn-link" onClick={() => cancelar(r)}>cancelar</button>
            </span>
          ))}
        </div>
      )}
      {modal === 'pausa' && <ModalParar tipo="pausa" s={s} onClose={() => setModal(null)} onFeito={feito} />}
      {modal === 'fechada' && <ModalParar tipo="fechada" s={s} onClose={() => setModal(null)} onFeito={feito} />}
      {modal === 'abrir' && <ModalAbrir s={s} onClose={() => setModal(null)} onFeito={feito} />}
    </div>
  );
}

function Canais({ s, sel, setSel, filtro = () => true }) {
  const lista = s.canais.filter(filtro);
  return (
    <div className="sl-escolha">
      {lista.map((c) => (
        <label key={c.canal} className="check-linha">
          <input type="checkbox" checked={sel.includes(c.canal)} onChange={(e) => setSel(e.target.checked ? [...sel, c.canal] : sel.filter((x) => x !== c.canal))} />
          {c.nome}{c.canal === '99food' && <small className="muted"> (lembrete: pause também no app da 99Food)</small>}
        </label>
      ))}
    </div>
  );
}

function ModalParar({ tipo, s, onClose, onFeito }) {
  const toast = useToast();
  const [sel, setSel] = useState(s.canais.map((c) => c.canal));
  const [tempo, setTempo] = useState(tipo === 'pausa' ? 30 : 'agora');
  const [ate, setAte] = useState('');
  const [dia, setDia] = useState(hojeSP());
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);

  async function confirmar() {
    const corpo = { location_id: s.location_id, canais: sel, motivo };
    if (tipo === 'pausa') {
      if (typeof tempo === 'number') corpo.minutos = tempo;
      else if (tempo === 'expediente') corpo.ate_fim_do_expediente = true;
      else {
        if (!/^\d{2}:\d{2}$/.test(ate)) { toast.erro('Informe até que horas (ex.: 21:30)'); return; }
        const [h, m] = ate.split(':').map(Number);
        const d = new Date(); d.setHours(h, m, 0, 0);
        if (d <= new Date()) d.setDate(d.getDate() + 1);
        corpo.ate = d.toISOString();
      }
    } else if (tempo === 'dia') corpo.dia = dia;
    setEnviando(true);
    try {
      const r = await api.post(tipo === 'pausa' ? '/status-loja/pausar' : '/status-loja/fechar', corpo);
      await onFeito(r, tipo === 'pausa' ? 'Loja pausada' : (r.registro.ativa ? 'Loja fechada' : 'Fechamento programado'));
    } catch (err) { toast.erro(err); } finally { setEnviando(false); }
  }

  return (
    <Modal titulo={tipo === 'pausa' ? 'Pausar a loja' : 'Fechar a loja'} subtitulo={s.location_nome} onClose={onClose}
      acoes={<><button type="button" onClick={onClose}>Voltar</button><button type="button" className="btn-primario" disabled={enviando || sel.length === 0} onClick={confirmar}>{tipo === 'pausa' ? 'Pausar' : 'Fechar'}</button></>}>
      <div className="form-stack">
        <Field label="Onde"><Canais s={s} sel={sel} setSel={setSel} /></Field>
        {tipo === 'pausa' ? (
          <Field label="Por quanto tempo" hint="A loja volta sozinha no horário marcado.">
            <div className="segmentado">
              {TEMPOS.map(([m, n]) => <button key={m} type="button" className={tempo === m ? 'ativo' : ''} onClick={() => setTempo(m)}>{n}</button>)}
              {s.fim_do_expediente && <button type="button" className={tempo === 'expediente' ? 'ativo' : ''} onClick={() => setTempo('expediente')}>Até o fim do expediente ({hora(s.fim_do_expediente)})</button>}
              <button type="button" className={tempo === 'ate' ? 'ativo' : ''} onClick={() => setTempo('ate')}>Até um horário</button>
            </div>
            {tempo === 'ate' && <input type="time" value={ate} onChange={(e) => setAte(e.target.value)} style={{ marginTop: 8, width: 140 }} />}
          </Field>
        ) : (
          <Field label="Quando" hint={tempo === 'agora' ? (s.proxima_abertura ? `Fica fechada até o próximo turno: ${dataHora(s.proxima_abertura)}.` : 'Fica fechada até alguém abrir (no iFood, no máximo 7 dias).') : 'Fecha o dia inteiro (de 00:00 a 23:59), por exemplo num feriado.'}>
            <div className="segmentado">
              <button type="button" className={tempo === 'agora' ? 'ativo' : ''} onClick={() => setTempo('agora')}>Agora</button>
              <button type="button" className={tempo === 'dia' ? 'ativo' : ''} onClick={() => setTempo('dia')}>Um dia específico</button>
            </div>
            {tempo === 'dia' && <input type="date" value={dia} min={hojeSP()} onChange={(e) => setDia(e.target.value)} style={{ marginTop: 8, width: 180 }} />}
          </Field>
        )}
        <Field label="Motivo (opcional)" hint="Fica no histórico. No iFood, vai como descrição da pausa.">
          <input value={motivo} maxLength={100} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: cozinha cheia" />
          <div className="sl-sugestoes">{MOTIVOS.map((m) => <button key={m} type="button" className="btn-link" onClick={() => setMotivo(m)}>{m}</button>)}</div>
        </Field>
      </div>
    </Modal>
  );
}

function ModalAbrir({ s, onClose, onFeito }) {
  const toast = useToast();
  const parados = s.canais.filter(parado).map((c) => c.canal);
  const siteHorario = s.canais.some((c) => c.canal === 'site' && c.estado === 'fechada_horario');
  const [sel, setSel] = useState(parados.length ? parados : ['site']);
  const [foraAte, setForaAte] = useState('');
  const [enviando, setEnviando] = useState(false);

  async function confirmar() {
    const corpo = { location_id: s.location_id, canais: sel };
    if (siteHorario && sel.includes('site')) {
      if (!/^\d{2}:\d{2}$/.test(foraAte)) { toast.erro('O site está fechado pelo horário: informe até que horas abrir'); return; }
      corpo.fora_do_horario_ate = foraAte;
    }
    setEnviando(true);
    try { await onFeito(await api.post('/status-loja/abrir', corpo), 'Loja aberta'); } catch (err) { toast.erro(err); } finally { setEnviando(false); }
  }

  return (
    <Modal titulo="Abrir a loja agora" subtitulo={s.location_nome} onClose={onClose}
      acoes={<><button type="button" onClick={onClose}>Voltar</button><button type="button" className="btn-primario" disabled={enviando || sel.length === 0} onClick={confirmar}>Abrir</button></>}>
      <div className="form-stack">
        <Field label="Onde"><Canais s={s} sel={sel} setSel={setSel} filtro={(c) => parado(c) || (c.canal === 'site' && c.estado === 'fechada_horario')} /></Field>
        {siteHorario && sel.includes('site') && (
          <Field label="Site fechado pelo horário: abrir até" hint="Depois desse horário volta a valer o horário de funcionamento.">
            <input type="time" value={foraAte} onChange={(e) => setForaAte(e.target.value)} style={{ width: 140 }} />
          </Field>
        )}
      </div>
    </Modal>
  );
}
