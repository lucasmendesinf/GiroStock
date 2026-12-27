import { forwardRef, useState } from 'react';
import { Field } from '../../components/ui.jsx';
import { brl, brlFino, parseNumero, qtd } from '../../utils/format';
import { sugerirInsumos } from '../../utils/sugerirInsumos';

// Custo dos insumos da receita: soma de (qtd por unidade x custo unitario do insumo).
export function custoDaReceita(ficha, ingredients) {
  return ficha.reduce((soma, f) => {
    const ing = ingredients.find((i) => i.id === f.ingredient_id);
    return soma + (ing ? Number(ing.custo_unitario) * Number(f.quantidade_por_unidade) : 0);
  }, 0);
}

// Nomes dos insumos da receita que ainda estao sem custo (o custo da receita fica incompleto).
export function insumosSemCusto(ficha, ingredients) {
  return ficha.map((f) => ingredients.find((i) => i.id === f.ingredient_id)).filter((i) => i && !(Number(i.custo_unitario) > 0)).map((i) => i.nome);
}

// Quantas unidades do produto ainda dá para vender com os insumos disponiveis (todas as lojas).
export function podeVenderReceita(ficha, ingredients) {
  if (ficha.length === 0) return 0;
  return Math.min(...ficha.map((f) => {
    const ing = ingredients.find((i) => i.id === f.ingredient_id);
    const q = Number(f.quantidade_por_unidade);
    return ing && q > 0 ? Math.floor(Number(ing.saldo_total) / q) : 0;
  }));
}

const pillDa = (n) => (n === 0 ? 'err' : n <= 5 ? 'warn' : 'ok');

// Editor da receita (ficha tecnica) de um produto controlado por insumos.
// ficha = [{ ingredient_id, quantidade_por_unidade (numero) }]
const ReceitaEditor = forwardRef(function ReceitaEditor({ ficha, setFicha, ingredients, onErro, descricao }, ref) {
  const [novo, setNovo] = useState({ ingredient_id: '', quantidade: '' });
  const [sugestao, setSugestao] = useState(null);
  const custo = custoDaReceita(ficha, ingredients);
  const max = podeVenderReceita(ficha, ingredients);
  const livres = ingredients.filter((i) => i.ativo && !ficha.some((f) => f.ingredient_id === i.id));
  const insumo = (id) => ingredients.find((i) => i.id === id);

  function mudarQtd(id, texto) {
    const n = parseNumero(texto);
    setFicha(ficha.map((f) => (f.ingredient_id === id ? { ...f, quantidade_por_unidade: Number.isFinite(n) && n > 0 ? n : 0.001 } : f)));
  }

  function adicionar() {
    const q = parseNumero(novo.quantidade);
    if (!novo.ingredient_id || !(q > 0)) { onErro('Escolha o insumo e informe a quantidade por unidade.'); return; }
    setFicha([...ficha, { ingredient_id: novo.ingredient_id, quantidade_por_unidade: q }]);
    setNovo({ ingredient_id: '', quantidade: '' });
  }

  return (
    <div ref={ref} className="form-stack">
      <div className="es-titulo" style={{ marginBottom: 0 }}>Controle por insumos (receita)</div>
      <div className="es-resumo">
        Este produto <b>não tem estoque próprio</b>: cada venda baixa os insumos abaixo e é bloqueada se algum faltar.{' '}
        {ficha.length > 0
          ? <>Hoje dá para vender <b>{max} unidade(s)</b>{max === 0 ? ' — falta insumo.' : '.'}</>
          : 'Adicione ao menos um insumo.'}
      </div>

      {ficha.length > 0 && (
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="tabela-wrap">
            <table className="compacta">
              <thead>
                <tr><th>Insumo</th><th className="num">Qtd por unidade</th><th className="num">Disponível</th><th className="num">Capac. prod</th><th className="num">Custo</th><th /></tr>
              </thead>
              <tbody>
                {ficha.map((f) => {
                  const ing = insumo(f.ingredient_id);
                  const q = Number(f.quantidade_por_unidade);
                  const dara = ing && q > 0 ? Math.floor(Number(ing.saldo_total) / q) : 0;
                  return (
                    <tr key={f.ingredient_id}>
                      <td><b>{ing ? ing.nome : '?'}</b>
                        {ing && <div className="celula-sub">{Number(ing.custo_unitario) > 0 ? `${brlFino(ing.custo_unitario)} / ${ing.unidade}` : <span style={{ color: 'var(--warn)' }}>sem custo: informe o custo total na entrada do insumo</span>}</div>}
                      </td>
                      <td className="num">
                        <input key={`${f.ingredient_id}-${q}`} className="es-min" inputMode="decimal" aria-label={`Quantidade de ${ing ? ing.nome : 'insumo'} por unidade`}
                          defaultValue={String(q).replace('.', ',')}
                          onBlur={(e) => mudarQtd(f.ingredient_id, e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} /> {ing ? ing.unidade : ''}
                      </td>
                      <td className="num">{qtd(ing ? ing.saldo_total : 0)} {ing ? ing.unidade : ''}</td>
                      <td className="num"><span className={`es-pill ${pillDa(dara)}`}>{dara} un.</span></td>
                      <td className="num">{brl(ing ? Number(ing.custo_unitario) * q : 0)}</td>
                      <td className="num"><button type="button" className="btn-link" aria-label={`Remover ${ing ? ing.nome : 'insumo'}`} onClick={() => setFicha(ficha.filter((x) => x.ingredient_id !== f.ingredient_id))}>×</button></td>
                    </tr>
                  );
                })}
                <tr>
                  <td colSpan={4} className="num"><b>Custo dos insumos (vira o custo do produto)</b></td>
                  <td className="num"><b style={{ color: 'var(--gold-light)' }}>{brl(custo)}</b></td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {descricao && descricao.trim() && !sugestao && (
        <div className="rs-caixa">
          <div><b>Montar pela descrição</b><span className="celula-sub">“{descricao.trim().slice(0, 160)}{descricao.trim().length > 160 ? '…' : ''}”</span></div>
          <button type="button" className="es-btn-ghost" onClick={() => setSugestao(sugerirInsumos(descricao, ingredients, ficha.map((f) => f.ingredient_id)))}>✨ Sugerir insumos</button>
        </div>
      )}
      {sugestao && (
        <SugestaoInsumos sugestao={sugestao} ingredients={ingredients} ficha={ficha}
          onCancelar={() => setSugestao(null)}
          onAdicionar={(itens) => { setFicha([...ficha, ...itens.filter((i) => !ficha.some((f) => f.ingredient_id === i.ingredient_id))]); setSugestao(null); }} />
      )}

      <div className="es-linha-receita">
        <Field label="Adicionar insumo">
          <select value={novo.ingredient_id} onChange={(e) => setNovo({ ...novo, ingredient_id: e.target.value })}>
            <option value="">— selecione —</option>
            {livres.map((i) => <option key={i.id} value={i.id}>{i.nome} ({qtd(i.saldo_total)} {i.unidade})</option>)}
          </select>
        </Field>
        <Field label="Qtd por unidade">
          <input inputMode="decimal" placeholder="0" value={novo.quantidade} onChange={(e) => setNovo({ ...novo, quantidade: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); adicionar(); } }} />
        </Field>
        <button type="button" className="es-btn-ghost" onClick={adicionar}>+ Adicionar</button>
      </div>
      <div className="es-dica" style={{ marginTop: 0 }}>Para repor os insumos use a aba <b>Insumos</b> (entrada, saída, transferência e balanço por loja).</div>
    </div>
  );
});

// Revisao da sugestao: a pessoa confere o insumo, informa a quantidade e escolhe o que entra na receita.
function SugestaoInsumos({ sugestao, ingredients, ficha, onCancelar, onAdicionar }) {
  const [linhas, setLinhas] = useState(() => sugestao.sugestoes.map((s) => ({ ...s, marcado: true, texto: s.quantidade ? String(s.quantidade).replace('.', ',') : '' })));
  const [erro, setErro] = useState('');
  const mudar = (k, m) => setLinhas((ls) => ls.map((l, i) => (i === k ? { ...l, ...m } : l)));
  const ativos = ingredients.filter((i) => i.ativo !== false);
  const marcadas = linhas.filter((l) => l.marcado);
  function adicionar() {
    const faltaQtd = marcadas.filter((l) => !(parseNumero(l.texto) > 0));
    if (faltaQtd.length) { setErro(`Informe a quantidade de: ${faltaQtd.map((l) => (ingredients.find((i) => i.id === l.ingredient_id) || {}).nome).join(', ')}.`); return; }
    const ids = marcadas.map((l) => l.ingredient_id);
    if (new Set(ids).size !== ids.length) { setErro('O mesmo insumo foi escolhido duas vezes.'); return; }
    onAdicionar(marcadas.map((l) => ({ ingredient_id: l.ingredient_id, quantidade_por_unidade: parseNumero(l.texto) })));
  }
  return (
    <div className="rs-caixa rs-aberta">
      <b>Insumos sugeridos pela descrição</b>
      {linhas.length === 0 ? <p className="muted" style={{ margin: 0 }}>Não achei nenhum insumo cadastrado na descrição. Adicione os insumos abaixo.</p> : (
        <div className="tabela-wrap">
          <table className="compacta">
            <thead><tr><th style={{ width: 32 }} /><th>Na descrição</th><th>Insumo</th><th className="num">Qtd por unidade</th></tr></thead>
            <tbody>
              {linhas.map((l, k) => {
                const ing = ingredients.find((i) => i.id === l.ingredient_id) || {};
                const porPeso = String(ing.unidade || '').toUpperCase() !== 'UN';
                return (
                  <tr key={k} className={l.marcado ? '' : 'rs-desmarcada'}>
                    <td><input type="checkbox" aria-label={`Usar ${ing.nome}`} checked={l.marcado} onChange={(e) => mudar(k, { marcado: e.target.checked })} /></td>
                    <td>“{l.trecho}”</td>
                    <td>
                      <select aria-label={`Insumo para ${l.trecho}`} value={l.ingredient_id} onChange={(e) => mudar(k, { ingredient_id: e.target.value })}>
                        {ativos.filter((i) => i.id === l.ingredient_id || !ficha.some((f) => f.ingredient_id === i.id)).map((i) => <option key={i.id} value={i.id}>{i.nome} ({i.unidade})</option>)}
                      </select>
                    </td>
                    <td className="num">
                      <input className="es-min" inputMode="decimal" placeholder={porPeso ? 'informe' : '1'} aria-label={`Quantidade de ${ing.nome}`} value={l.texto}
                        onChange={(e) => { mudar(k, { texto: e.target.value }); setErro(''); }} /> {ing.unidade}
                      {porPeso && l.vezes > 1 && !l.quantidade && <div className="celula-sub">{l.vezes} porções: informe o total em {ing.unidade}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {sugestao.semInsumo.length > 0 && (
        <p className="form-hint" style={{ margin: 0 }}>Sem insumo cadastrado para: <b>{sugestao.semInsumo.join(', ')}</b>. Cadastre na aba <b>Insumos</b> se quiser controlar, ou ignore.</p>
      )}
      {erro && <div className="es-erro">{erro}</div>}
      <div className="modal-actions" style={{ marginTop: 0 }}>
        <button type="button" onClick={onCancelar}>Cancelar</button>
        <button type="button" disabled={marcadas.length === 0} onClick={adicionar}>Adicionar {marcadas.length} à receita</button>
      </div>
    </div>
  );
}

export default ReceitaEditor;
