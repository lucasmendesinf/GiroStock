import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { useToast, useConfirm } from '../../context/UiContext.jsx';
import { Field, Modal } from '../../components/ui.jsx';
import { brl, parseNumero, pct } from '../../utils/format';
import { UNIDADES_PRODUTO, ordenarCategoriasHierarquia, SeletorFornecedores } from './comum.jsx';
import ReceitaEditor, { custoDaReceita, insumosSemCusto } from './ReceitaEditor.jsx';
import { CamposIfood, CodigoCombo, ComboEditor, GruposDoProduto, PrecoCombo, avulsoDoComboCent, custoDoCombo, useCombosEmpresa } from './ExtrasProduto.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { temModulo, podeAcessar } from '../../utils/permissions.js';
import PrecosLoja, { estadoInicialPrecos, precosDoServidor, payloadDePrecos, validarPrecos } from './PrecosLoja.jsx';
import ConversaoInsumo, { estadoInicialConversao, conversaoDoServidor, payloadDeConversao, validarConversao } from './ConversaoInsumo.jsx';
import { enviarImagem } from '../../utils/imagem';
import BuscarImagemEan from './BuscarImagemEan.jsx';

const numeroParaCampo = (n) => String(n).replace('.', ',');
function IconeImagem() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="M21 15l-5-5L5 21" /></svg>;
}

// Edicao do produto: so os dados cadastrais. Produto comum tem o botao "Tratar estoque →";
// produto controlado por insumos mostra a receita (e abre ja rolado ate ela).
export default function EditarProduto({ productId, categories, suppliers, ingredients, products = [], locations = [], reload, onClose, onTratarEstoque, lanchonete = true }) {
  const toast = useToast();
  const { user } = useAuth();
  const usaIfood = temModulo(user, 'delivery_apps');
  const usaGarcom = temModulo(user, 'garcom');
  const [foraComissao, setForaComissao] = useState(false);
  const [precos, setPrecos] = useState(estadoInicialPrecos());
  const [conv, setConv] = useState(estadoInicialConversao());
  const podePrecos = podeAcessar(user, 'EditarProdutos');
  const [comboItens, setComboItens] = useState([]);
  const empresaCombos = useCombosEmpresa();
  const [pcbEdit, setPcbEdit] = useState(null); // no combo ja salvo o preco comeca MANUAL (auto = false); "Usar o sugerido" religa
  const pcb = { margem: pcbEdit?.margem ?? String(empresaCombos.margem).replace('.', ','), final90: pcbEdit?.final90 ?? empresaCombos.final90, auto: pcbEdit?.auto ?? false };
  const [viraCombo, setViraCombo] = useState(false);
  const [grupos, setGrupos] = useState([]);
  const [ifood, setIfood] = useState({ vende_ifood: false, codigo_ifood: '' });
  const confirmar = useConfirm();
  const [p, setP] = useState(null);
  const [form, setForm] = useState(null);
  const [ficha, setFicha] = useState([]);
  const [viraComposto, setViraComposto] = useState(false);
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [imagemEnviando, setImagemEnviando] = useState(false);
  const receitaRef = useRef(null);

  const carregar = useCallback(async () => {
    try {
      const d = await api.get(`/products/${productId}`);
      setP(d);
      const principal = d.supplier_id || '';
      setForm({
        nome: d.nome, descricao: d.descricao || '', categoria_id: d.categoria_id || '', barcode: d.barcode, unidade: d.unidade,
        preco_custo: numeroParaCampo(d.preco_custo), preco_venda: numeroParaCampo(d.preco_venda),
        supplier_id: principal, supplier_ids: d.fornecedores.map((f) => f.id).filter((id) => id !== principal),
      });
      setFicha(d.ficha_tecnica.map((f) => ({ ingredient_id: f.ingredient_id, quantidade_por_unidade: Number(f.quantidade_por_unidade) })));
      setComboItens(d.combo.map((c) => ({ product_id: c.product_id, quantidade: Number(c.quantidade) })));
      setGrupos(d.grupos.map((g) => g.id));
      setIfood({ vende_ifood: !!d.vende_ifood, codigo_ifood: d.codigo_ifood || '' });
      setForaComissao(!!d.fora_da_comissao);
      setPrecos(precosDoServidor(d));
      setConv(conversaoDoServidor(d.conversao));
    } catch (err) { toast.erro(err); }
  }, [productId, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  const compostoOriginal = !!p && p.ficha_tecnica.length > 0;
  // Produto composto aberto pelo lapis/caixa: rola ate a receita.
  useEffect(() => {
    if (compostoOriginal) setTimeout(() => receitaRef.current && receitaRef.current.scrollIntoView({ block: 'center' }), 60);
  }, [compostoOriginal]);

  if (!p || !form) return <Modal titulo="Carregando..." onClose={onClose} largura="extra"><p className="muted">Carregando produto...</p></Modal>;

  const semSaldo = p.saldos_por_local.every((s) => Number(s.saldo) === 0);
  const usaReceita = compostoOriginal || viraComposto;
  const comboOriginal = !!p.e_combo;
  const usaCombo = comboOriginal || viraCombo;
  const custoFicha = custoDaReceita(ficha, ingredients);
  const custo = usaReceita ? custoFicha : usaCombo ? custoDoCombo(comboItens, products) : parseNumero(form.preco_custo);
  const venda = parseNumero(form.preco_venda);
  const margem = venda > 0 && custo >= 0 ? ((venda - custo) / venda) * 100 : null;
  // conversao em insumo: so produto com estoque proprio, e so com o modulo Lanchonete (sem insumos nao ha para onde converter)
  const mostraConversao = podePrecos && !usaReceita && !usaCombo;

  function validar() {
    const ean = form.barcode.replace(/\D/g, '');
    if (form.nome.trim().length < 3) return 'O nome precisa ter pelo menos 3 caracteres.';
    if (!form.categoria_id) return 'Escolha a categoria.';
    if (ean.length < 8 || ean.length > 14) return 'O código de barras deve ter de 8 a 14 dígitos.';
    if (usaReceita && ficha.length === 0) return 'Adicione ao menos um insumo à receita.';
    if (usaCombo && comboItens.length === 0) return 'Adicione ao menos um produto ao combo.';
    if (!(custo > 0)) return 'Informe o preço de custo (maior que zero).';
    if (!(venda > custo)) return usaReceita ? `O preço de venda precisa ser maior que o custo dos insumos (${brl(custo)}).` : 'O preço de venda precisa ser maior que o custo.';
    if (podePrecos) {
      const ep = validarPrecos(precos, locations, venda);
      if (ep) return ep;
      if (mostraConversao) { const ec = validarConversao(conv, form.unidade); if (ec) return ec; }
    }
    return '';
  }

  async function salvar(e) {
    e.preventDefault();
    const msg = validar();
    setErro(msg);
    if (msg) return;
    setSalvando(true);
    try {
      const conversaoCorpo = mostraConversao ? payloadDeConversao(conv, !!p.conversao, form.nome) : undefined;
      const resposta = await api.put(`/products/${p.id}`, {
        nome: form.nome.trim(),
        descricao: form.descricao,
        categoria_id: form.categoria_id,
        barcode: form.barcode.replace(/\D/g, ''),
        unidade: form.unidade,
        preco_custo: custo,
        preco_venda: venda,
        supplier_id: form.supplier_id || null,
        supplier_ids: form.supplier_ids,
        grupos,
        ...(usaCombo ? { combo: comboItens } : {}),
        ...(usaIfood ? { vende_ifood: ifood.vende_ifood, codigo_ifood: ifood.codigo_ifood } : {}),
        ...(podePrecos ? payloadDePrecos(precos, locations) : {}),
        ...(conversaoCorpo !== undefined ? { conversao: conversaoCorpo } : {}),
      });
      if (usaReceita) {
        const original = p.ficha_tecnica;
        const mudados = ficha.filter((f) => {
          const o = original.find((x) => x.ingredient_id === f.ingredient_id);
          return !o || Number(o.quantidade_por_unidade) !== Number(f.quantidade_por_unidade);
        });
        const removidos = original.filter((o) => !ficha.some((f) => f.ingredient_id === o.ingredient_id));
        for (const f of mudados) {
          await api.post(`/products/${p.id}/ingredients`, { ingredient_id: f.ingredient_id, quantidade_por_unidade: f.quantidade_por_unidade });
        }
        for (const o of removidos) await api.del(`/products/${p.id}/ingredients/${o.ingredient_id}`);
      }
      if (usaGarcom && foraComissao !== !!p.fora_da_comissao) await api.patch(`/products/${p.id}`, { fora_da_comissao: foraComissao });
      const avisos = (resposta && resposta.avisos_precos) || [];
      toast.sucesso(avisos.length ? `Produto atualizado. Atenção: ${avisos.join(' ')}` : 'Produto atualizado.');
      await reload();
      onClose();
    } catch (err) {
      setErro(err.message);
      toast.erro(err);
    } finally {
      setSalvando(false);
    }
  }

  async function alternarStatus() {
    if (p.ativo && !(await confirmar({
      titulo: `Desativar "${p.nome}"?`,
      mensagem: 'O produto some do PDV e não recebe novas entradas. O histórico e o saldo continuam (ainda dá para transferir ou dar saída).',
      confirmar: 'Desativar', perigo: true,
    }))) return;
    try {
      await api.patch(`/products/${p.id}/status`, { ativo: !p.ativo });
      toast.sucesso(p.ativo ? 'Produto desativado.' : 'Produto reativado.');
      await reload();
      carregar();
    } catch (err) { toast.erro(err); }
  }

  async function trocarImagem(e) {
    const arquivo = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!arquivo) return;
    await enviarArquivoImagem(arquivo);
  }

  async function enviarArquivoImagem(arquivo) {
    setImagemEnviando(true);
    try {
      const r = await enviarImagem(arquivo, 800, `/api/products/${p.id}/imagem`);
      setP((atual) => ({ ...atual, imagem_id: r.id, imagem_url: r.imagem_url }));
      await reload();
      toast.sucesso('Imagem do produto atualizada.');
    } catch (err) { toast.erro(err); }
    finally { setImagemEnviando(false); }
  }

  async function removerImagem() {
    try {
      await api.del(`/products/${p.id}/imagem`);
      setP((atual) => ({ ...atual, imagem_id: null, imagem_url: null }));
      await reload();
      toast.sucesso('Imagem do produto removida.');
    } catch (err) { toast.erro(err); }
  }

  return (
    <Modal titulo={<>{p.nome} {!p.ativo && <span className="badge-inativo">inativo</span>}</>}
      subtitulo={`Editar produto · ${p.codigo_interno}${compostoOriginal ? ' · controlado por insumos' : comboOriginal ? ' · combo' : ''}`} onClose={onClose} largura="extra">
      <form onSubmit={salvar} className="form-stack" noValidate>
        <div className="es-resumo">
          {usaCombo
            ? <>Combo: <b>feito de outros produtos</b>, sem estoque próprio. O custo é a soma dos produtos do combo.</>
            : usaReceita
            ? <>Produto controlado por <b>insumos</b>: aqui você define a receita. O custo é calculado pelos insumos e não existe saldo para cadastrar.</>
            : <>Aqui ficam só os <b>dados do produto</b>. O saldo não é cadastrado aqui: use o botão <b>Tratar estoque</b> (ou o ícone de caixa da lista) para dar entrada, transferir ou ajustar estoque.</>}
        </div>

        <div className="es-imagem-editor">
          {p.imagem_url ? <img src={p.imagem_url} alt={`Imagem de ${p.nome}`} /> : <div className="es-foto"><IconeImagem /></div>}
          <div>
            <b>Imagem do produto</b>
            <div className="cl-sub">JPG, PNG ou WebP · até 2 MB. Também aparece na lista de produtos.</div>
            <label className="btn-link lv-arquivo">{imagemEnviando ? 'Enviando…' : p.imagem_url ? 'Trocar imagem' : 'Adicionar imagem'}
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={trocarImagem} disabled={imagemEnviando} />
            </label>
            {p.imagem_url && <button type="button" className="btn-link perigo" onClick={removerImagem} disabled={imagemEnviando}>Remover</button>}
            <BuscarImagemEan barcode={form.barcode} desabilitado={imagemEnviando} onUsar={enviarArquivoImagem} />
          </div>
        </div>

        <div className="form-grid">
          <Field label="Nome do produto *" style={{ flexBasis: '100%' }}>
            <input autoFocus value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} />
          </Field>
          <Field label="Descrição (opcional)" style={{ flexBasis: '100%' }}>
            <textarea rows={2} maxLength={1000} value={form.descricao} onChange={(e) => setForm({ ...form, descricao: e.target.value })} />
          </Field>
          <Field label="Categoria *">
            <select value={form.categoria_id} onChange={(e) => setForm({ ...form, categoria_id: e.target.value })}>
              {ordenarCategoriasHierarquia(categories).map((c) => <option key={c.id} value={c.id}>{'— '.repeat(c.nivel)}{c.nome}</option>)}
            </select>
          </Field>
          <Field label="Unidade" style={{ flex: '0 0 120px' }}>
            <select value={form.unidade} onChange={(e) => setForm({ ...form, unidade: e.target.value })}>
              {UNIDADES_PRODUTO.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </Field>
          {comboOriginal
            ? <CodigoCombo valor={form.barcode} setValor={(v) => setForm((f) => ({ ...f, barcode: v }))} automatico={false} setAutomatico={() => {}} editando podeTrocar={podeAcessar(user, 'EditarProdutos')} />
            : <Field label="Código de barras / EAN *">
              <input inputMode="numeric" value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
            </Field>}
        </div>

        <div className="es-form" style={{ alignItems: 'start' }}>
          <Field label="Preço de custo (R$) *" hint={usaCombo ? 'Soma dos produtos do combo' : usaReceita ? (insumosSemCusto(ficha, ingredients).length ? `Soma dos insumos. Sem custo: ${insumosSemCusto(ficha, ingredients).join(', ')} — dê entrada informando o custo.` : 'Soma dos insumos (atualiza ao mudar a receita)') : undefined}>
            <input inputMode="decimal" readOnly={usaReceita || usaCombo} value={usaReceita || usaCombo ? custo.toFixed(2).replace('.', ',') : form.preco_custo}
              onChange={(e) => setForm({ ...form, preco_custo: e.target.value })} />
          </Field>
          {!usaCombo && <Field label="Preço de venda (R$) *" hint={margem !== null && Number.isFinite(margem) ? `Margem: ${pct(margem.toFixed(1))}` : undefined}>
            <input inputMode="decimal" value={form.preco_venda} onChange={(e) => setForm({ ...form, preco_venda: e.target.value })} />
          </Field>}
          <Field label="Fornecedores" className="full">
            <SeletorFornecedores suppliers={suppliers} principal={form.supplier_id} extras={form.supplier_ids}
              onChange={(principal, extras) => setForm({ ...form, supplier_id: principal, supplier_ids: principal ? extras : [] })} />
          </Field>
        </div>

        {lanchonete && !compostoOriginal && !usaCombo && semSaldo && (
          <label className="check">
            <input type="checkbox" checked={viraComposto} onChange={(e) => setViraComposto(e.target.checked)} /> Passar a controlar este produto por insumos (lanche / receita)
          </label>
        )}
        {!comboOriginal && !usaReceita && semSaldo && (
          <label className="check">
            <input type="checkbox" checked={viraCombo} onChange={(e) => setViraCombo(e.target.checked)} /> Transformar em combo (feito de outros produtos)
          </label>
        )}

        {usaReceita && <ReceitaEditor ref={receitaRef} ficha={ficha} setFicha={setFicha} ingredients={ingredients} onErro={setErro} descricao={form.descricao} />}
        {usaCombo && <ComboEditor itens={comboItens} setItens={setComboItens} produtos={products} proprioId={p.id} locais={locations} insumos={ingredients} />}
        {usaCombo && <PrecoCombo custoCent={Math.round(custo * 100)} avulsoCent={avulsoDoComboCent(comboItens, products)} estado={pcb} setEstado={setPcbEdit}
          vendaTexto={form.preco_venda} setVendaTexto={(t) => setForm((f) => ({ ...f, preco_venda: t }))} />}
        {podePrecos && <PrecosLoja estado={precos} setEstado={setPrecos} locais={locations} venda={venda} custo={custo} combo={usaCombo} />}
        {mostraConversao && <ConversaoInsumo estado={conv} setEstado={setConv} unidade={form.unidade} custo={custo} locais={locations} ingredients={ingredients} />}
        <GruposDoProduto selecionados={grupos} setSelecionados={setGrupos} />
        {usaIfood && <CamposIfood valor={ifood} setValor={setIfood} codigoInterno={p.codigo_interno} />}
        {usaGarcom && (
          <label className="check" title="Ex.: ingresso, couvert">
            <input type="checkbox" checked={foraComissao} onChange={(e) => setForaComissao(e.target.checked)} /> Fora da comissão (este produto não gera comissão para o garçom)
          </label>
        )}

        {erro && <div className="es-erro">{erro}</div>}
        <div className="modal-actions" style={{ flexWrap: 'wrap' }}>
          <button type="button" className={`btn-link ${p.ativo ? 'perigo' : ''}`} onClick={alternarStatus}>{p.ativo ? 'Desativar' : 'Reativar'}</button>
          {!compostoOriginal && !viraComposto && !usaCombo && (
            <button type="button" className="es-btn-ghost" style={{ marginLeft: 'auto' }} onClick={() => onTratarEstoque(p.id)}>Tratar estoque →</button>
          )}
          <button type="button" onClick={onClose} style={compostoOriginal || viraComposto || usaCombo ? { marginLeft: 'auto' } : undefined}>Cancelar</button>
          <button type="submit" disabled={salvando}>{salvando ? 'Salvando...' : 'Salvar alterações'}</button>
        </div>
      </form>
    </Modal>
  );
}
