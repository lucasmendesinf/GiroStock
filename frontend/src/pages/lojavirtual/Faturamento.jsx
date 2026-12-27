import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { useToast } from '../../context/UiContext.jsx';

// Nota fiscal dos pedidos: liga a NF-e de venda e escolhe, em cada canal (site, Mercado Livre e os que vierem), QUANDO
// ela sai: assim que a venda entra, numa etapa do pedido, ou só pelo botão "Emitir NF-e".
export default function Faturamento() {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    try { setD(await api.get('/loja-virtual/faturamento')); } catch (err) { toast.erro(err); }
  }, [toast]);
  useEffect(() => { carregar(); }, [carregar]);

  async function salvar(url, corpo, msg) {
    setSalvando(true);
    try { setD(await api.put(url, corpo)); toast.sucesso(msg); } catch (err) { toast.erro(err); } finally { setSalvando(false); }
  }

  if (!d) return <div className="card">Carregando…</div>;
  return (
    <div className="form-stack">
      <div className="card form-stack">
        <div className="ped-head" style={{ marginBottom: 0 }}>
          <h3 style={{ margin: 0 }}>NF-e de venda nos pedidos</h3>
          <span className={`ped-pill ${d.nfe_ligada ? 'ok' : ''}`}>{d.nfe_ligada ? 'Ligada' : 'Desligada'}</span>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          A nota sai direto na SEFAZ com o certificado do estabelecimento da loja (configure em <Link to="/nota-fiscal">Nota fiscal</Link>).
          Se faltar algum dado (CPF do cliente, NCM do produto…), o pedido mostra o motivo e o botão "Emitir NF-e".
        </p>
        <label className="check">
          <input type="checkbox" checked={d.nfe_ligada} disabled={salvando}
            onChange={(ev) => salvar('/loja-virtual/faturamento/nfe', { ligada: ev.target.checked }, ev.target.checked ? 'NF-e ligada' : 'NF-e desligada')} />
          <b>Emitir NF-e de venda</b> nos pedidos enviados (transportadora e marketplaces)
        </label>
      </div>

      <div className="card form-stack">
        <h3 style={{ margin: 0 }}>Regras de cada canal</h3>
        <p className="muted" style={{ margin: 0 }}>
          Cada canal de venda tem a sua operação: quando a nota sai (assim que a venda entrar, numa etapa do pedido ou só pelo botão) e em que etapa o
          pedido fica depois de "Faturar e gerar etiquetas" (Pedidos do site).
        </p>
        {d.canais.length === 0 && <p className="muted">Nenhum canal de venda liberado.</p>}
        {d.canais.map((c) => (
          <div key={c.chave} className="fat-canal">
            <div className="fat-canal-nome"><b>{c.nome}</b><div className="celula-sub">{c.dica}</div></div>
            <div className="fat-canal-regras">
              <label className="fat-rotulo">Quando faturar
                <select aria-label={`Quando faturar: ${c.nome}`} value={c.quando} disabled={salvando || !d.nfe_ligada}
                  onChange={(ev) => salvar(`/loja-virtual/faturamento/${c.chave}`, { quando: ev.target.value }, `${c.nome}: regra salva`)}>
                  {c.opcoes.map((o) => <option key={o.chave} value={o.chave}>{o.nome}{o.chave === c.padrao ? ' (padrão)' : ''}</option>)}
                </select>
              </label>
              <label className="fat-rotulo">Depois de gerar as etiquetas, marcar como
                <select aria-label={`Depois das etiquetas: ${c.nome}`} value={c.apos_lote} disabled={salvando}
                  onChange={(ev) => salvar(`/loja-virtual/faturamento/${c.chave}`, { apos_lote: ev.target.value }, `${c.nome}: etapa salva`)}>
                  {c.opcoes_apos.map((o) => <option key={o.chave} value={o.chave}>{o.nome}{o.chave === c.apos_padrao ? ' (padrão)' : ''}</option>)}
                </select>
              </label>
            </div>
          </div>
        ))}
        {!d.nfe_ligada && d.canais.length > 0 && <p className="muted" style={{ margin: 0 }}>Ligue a NF-e acima para escolher quando faturar.</p>}
      </div>
    </div>
  );
}
