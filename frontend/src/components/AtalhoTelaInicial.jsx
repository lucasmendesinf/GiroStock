import { useEffect, useState } from 'react';

// Aviso para o garcom colocar o GiroStock como ATALHO na tela inicial do celular (PWA: nao e app de loja,
// abre o mesmo site em tela cheia). Some quando ja esta aberto pelo atalho ou quando o garcom fecha o aviso.
// - Android (Chrome/Edge): botao que abre a janela do proprio navegador ("Adicionar a tela inicial").
// - iPhone/iPad (Safari): o navegador nao permite botao; mostramos o passo a passo.
// O evento do Android chega cedo (antes desta tela montar): ele e guardado em main.jsx (window.__gsAtalho).

const CHAVE = 'gs_atalho_aviso_fechado';
const lerFechado = () => { try { return localStorage.getItem(CHAVE) === '1'; } catch { return false; } };
const gravarFechado = () => { try { localStorage.setItem(CHAVE, '1'); } catch { /* sem armazenamento: so esconde agora */ } };

const abertoPeloAtalho = () => (typeof window !== 'undefined')
  && ((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true);
const ehIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const IconeCompartilhar = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ verticalAlign: '-3px' }}>
    <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
  </svg>
);

export default function AtalhoTelaInicial() {
  const [fechado, setFechado] = useState(lerFechado);
  const [pedido, setPedido] = useState(() => (typeof window !== 'undefined' ? window.__gsAtalho || null : null));
  const [instalado, setInstalado] = useState(abertoPeloAtalho);

  useEffect(() => {
    const chegou = () => setPedido(window.__gsAtalho || null);
    const pronto = () => { setInstalado(true); setPedido(null); };
    window.addEventListener('gs-atalho-disponivel', chegou);
    window.addEventListener('appinstalled', pronto);
    return () => { window.removeEventListener('gs-atalho-disponivel', chegou); window.removeEventListener('appinstalled', pronto); };
  }, []);

  if (fechado || instalado) return null;
  const ios = ehIos();
  if (!ios && !pedido) return null; // navegador sem a opcao (ou ja tem o atalho): nao insiste

  function fechar() { gravarFechado(); setFechado(true); }
  async function colocar() {
    const ev = pedido;
    if (!ev) return;
    window.__gsAtalho = null;
    setPedido(null);
    try {
      ev.prompt();
      const r = await ev.userChoice;
      if (r && r.outcome === 'accepted') setInstalado(true);
    } catch { /* o navegador recusou abrir a janela agora */ }
  }

  return (
    <div className="gc-atalho" role="region" aria-label="Atalho na tela inicial">
      <div className="gc-atalho-t">📲 Coloque o GiroStock na tela inicial</div>
      <div className="gc-sub">É só um atalho para este site (não é aplicativo de loja): abre direto aqui, em tela cheia.</div>
      {ios ? (
        <ol className="gc-atalho-passos">
          <li>Toque em <b>Compartilhar</b> <IconeCompartilhar /> na barra do Safari.</li>
          <li>Escolha <b>Adicionar à Tela de Início</b> e toque em <b>Adicionar</b>.</li>
        </ol>
      ) : null}
      <div className="gc-acoes">
        {!ios && <button type="button" className="gc-btn" onClick={colocar}>Colocar na tela inicial</button>}
        <button type="button" className="gc-btn gc-btn-sec" onClick={fechar}>{ios ? 'Entendi' : 'Agora não'}</button>
      </div>
    </div>
  );
}
