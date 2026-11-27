// Formas de pagamento ativas da empresa (Configuracoes -> Formas de pagamento) para o PDV.
// Chave de cada forma no PDV: as 4 de sempre usam o proprio tipo ('dinheiro', 'pix'...), igual a antes;
// as cadastradas (voucher/outro) usam 'fp:<id>'. Sem resposta do servidor: as 4 de sempre (o PDV nunca fica sem forma).
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { FORMA_PAGAMENTO } from './format';

const PADRAO = ['dinheiro', 'pix', 'cartao_credito', 'cartao_debito'].map((t, i) => ({ chave: t, tipo: t, id: null, nome: FORMA_PAGAMENTO[t], ordem: i + 1 }));
const ORDEM_PDV = ['pix', 'cartao_credito', 'cartao_debito', 'dinheiro'];

export const chaveDaForma = (f) => (f.sistema ? f.tipo : `fp:${f.id}`);

export function useFormasPagamento() {
  const [lista, setLista] = useState(null);
  useEffect(() => {
    let vivo = true;
    api.get('/formas-pagamento?ativas=1')
      .then((l) => { if (vivo) setLista(l.map((f) => ({ ...f, chave: chaveDaForma(f) }))); })
      .catch(() => { if (vivo) setLista(PADRAO); });
    return () => { vivo = false; };
  }, []);
  // Ordem do PDV: as de sempre na ordem de hoje (atalhos 1-4 iguais), depois as cadastradas.
  const formas = (lista || PADRAO).slice().sort((a, b) => {
    const ia = ORDEM_PDV.indexOf(a.chave); const ib = ORDEM_PDV.indexOf(b.chave);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return (a.ordem - b.ordem) || a.nome.localeCompare(b.nome);
  });
  const porChave = new Map(formas.map((f) => [f.chave, f]));
  const porId = new Map(formas.filter((f) => f.id).map((f) => [f.id, f]));
  const rotulo = (chave) => (porChave.get(chave) ? porChave.get(chave).nome : FORMA_PAGAMENTO[chave] || chave);
  // pagamento vindo do servidor: { forma, forma_id?, nome? }
  const rotuloPagamento = (p) => (p && (p.nome || (p.forma_id && porId.get(p.forma_id) && porId.get(p.forma_id).nome))) || FORMA_PAGAMENTO[p && p.forma] || (p && p.forma) || '';
  // chave do PDV -> campos da API
  const paraApi = (chave) => {
    const f = porChave.get(chave);
    if (chave.startsWith('fp:') && f) return { forma: f.tipo, forma_id: f.id };
    return { forma: chave };
  };
  return { formas, carregado: lista !== null, rotulo, rotuloPagamento, paraApi };
}
