import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useToast } from '../../context/UiContext.jsx';
import { Field, Modal } from '../../components/ui.jsx';
import { brl, parseNumero, pct } from '../../utils/format';
import { UNIDADES_PRODUTO, ordenarCategoriasHierarquia, SeletorFornecedores } from './comum.jsx';
import ReceitaEditor, { custoDaReceita, insumosSemCusto } from './ReceitaEditor.jsx';
import Categorias from './Categorias.jsx';
import { CamposIfood, CodigoCombo, ComboEditor, GruposDoProduto, PrecoCombo, avulsoDoComboCent, custoDoCombo, useCombosEmpresa } from './ExtrasProduto.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { temModulo, podeAcessar } from '../../utils/permissions.js';
import PrecosLoja, { estadoInicialPrecos, payloadDePrecos, validarPrecos } from './PrecosLoja.jsx';
import ConversaoInsumo, { estadoInicialConversao, payloadDeConversao, validarConversao } from './ConversaoInsumo.jsx';
import { enviarImagem } from '../../utils/imagem';
import BuscarImagemEan from './BuscarImagemEan.jsx';

// Cadastro de produto: so os dados do produto. O saldo nao e cadastrado aqui (depois de salvar,
// o icone de caixa da lista trata o estoque). Produto controlado por insumos (lanche / receita)
// nao tem estoque proprio: o custo vem da soma dos insumos.
const textoCustoReceita = (ficha, ingredients) => {
  const sem = insumosSemCusto(ficha, ingredients);
  return sem.length ? `Soma dos insumos (atualiza ao mudar a receita). Sem custo: ${sem.join(', ')} — dê entrada informando o custo.` : 'Soma dos insumos (atualiza ao mudar a receita)';
};

export default function FormProduto({ categories, suppliers, ingredients, products = [], locations = [], reload, onClose, onSalvo, lanchonete = true }) {
  const toast = useToast();
  const { user } = useAuth();
  const usaIfood = temModulo(user, 'delivery_apps');
  const [combo, setCombo] = useState(false);
  const [precos, setPrecos] = useState(estadoInicialPrecos());
  const [conv, setConv] = useState(estadoInicialConversao());
  const podePrecos = podeAcessar(user, 'EditarProdutos');
  const [comboItens, setComboItens] = useState([]);
  const empresaCombos = useCombosEmpresa();
  const [pcbEdit, setPcbEdit] = useState(null); // margem/,90/auto escolhidos neste combo; sem isso vale o padrao da empresa
  const pcb = { margem: pcbEdit?.margem ?? String(empresaCombos.margem).replace('.', ','), final90: pcbEdit?.final90 ?? empresaCombos.final90, auto: pcbEdit?.auto ?? true };
  const [codigoAuto, setCodigoAuto] = useState(false);
  const [grupos, setGrupos] = useState([]);
  const [ifood, setIfood] = useState({ vende_ifood: false, codigo_ifood: '' });
  const [form, setForm] = useState({
    descricao: '',
    nome: '', categoria_id: '', unidade: 'UN', barcode: '', preco_custo: '', preco_venda: '', supplier_id: '', supplier_ids: [],
  });
  const [composto, setComposto] = useState(false);
  const [ficha, setFicha] = useState([]);
  const [erro, setErro] = useState('');
  const [categoriasAberto, setCategoriasAberto] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [foto, setFoto] = useState(null);
  const [fotoPreview, setFotoPreview] = useState('');
  const arvore = ordenarCategoriasHierarquia(categories);

  useEffect(() => {
    if (!foto) { setFotoPreview(''); return undefined; }
    const url = URL.createObjectURL(foto);
    setFotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [foto]);

  const custoFicha = custoDaReceita(ficha, ingredients);
  const custo = composto ? custoFicha : combo ? custoDoCombo(comboItens, products) : parseNumero(form.preco_custo);
  const venda = parseNumero(form.preco_venda);
  const margem = venda > 0 && custo >= 0 ? ((venda - custo) / venda) * 100 : null;
  const mostraConversao = podePrecos && !composto && !combo;

  function validar() {
    const ean = form.barcode.replace(/\D/g, '');
    if (form.nome.trim().length < 3) return 'O nome precisa ter pelo menos 3 caracteres.';
    if (!form.categoria_id) return 'Escolha a categoria.';
    if (ean.length < 8 || ean.length > 14) return 'O código de barras deve ter de 8 a 14 dígitos.';
    if (composto && ficha.length === 0) return 'Adicione ao menos um insumo à receita.';
    if (combo && comboItens.length === 0) return 'Adicione ao menos um produto ao combo.';
    if (!(custo > 0)) return 'Informe o preço de custo (maior que zero).';
    if (!(venda > custo)) return composto || combo ? `O preço de venda precisa ser maior que o custo (${brl(custo)}).` : 'O preço de venda precisa ser maior que o custo.';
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
      const produto = await api.post('/products', {
        nome: form.nome.trim(),
        descricao: form.descricao.trim() || undefined,
        categoria_id: form.categoria_id,
        unidade: form.unidade,
        barcode: form.barcode.replace(/\D/g, ''),
        preco_custo: custo,
        preco_venda: venda,
        supplier_id: form.supplier_id || null,
        supplier_ids: form.supplier_ids,
        ficha_tecnica: composto ? ficha.map((f) => ({ ingredient_id: f.ingredient_id, quantidade_por_unidade: f.quantidade_por_unidade })) : [],
        combo: combo ? comboItens : [],
        grupos,
        ...(usaIfood ? { vende_ifood: ifood.vende_ifood, codigo_ifood: ifood.codigo_ifood } : {}),
        ...(podePrecos ? payloadDePrecos(precos, locations) : {}),
        ...(mostraConversao && conv.ativa ? { conversao: payloadDeConversao(conv, false, form.nome) } : {}),
      });
      let avisoFoto = '';
      if (foto) {
        try { await enviarImagem(foto, 800, `/api/products/${produto.id}/imagem`); }
        catch (err) { avisoFoto = ` O produto foi salvo, mas a imagem não foi enviada: ${err.message}`; }
      }
      toast.sucesso(composto || combo
        ? `Produto ${produto.codigo_interno} cadastrado — ${combo ? 'combo' : 'receita'} salvo.${avisoFoto}`
        : `Produto ${produto.codigo_interno} cadastrado — agora use o ícone de caixa para lançar o estoque.${avisoFoto}`);
      await reload();
      onSalvo(produto.id);
    } catch (err) {
      setErro(err.message);
      toast.erro(err);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Modal titulo="Cadastrar produto" subtitulo="Novo produto · o código PRD é gerado ao salvar." onClose={onClose} largura="extra">
      <form onSubmit={salvar} className="form-stack" noValidate>
        <div className="es-resumo">
          {combo
            ? <>Combo: <b>feito de outros produtos</b>, sem estoque próprio. O custo é a soma dos produtos do combo.</>
            : composto
            ? <>Produto controlado por <b>insumos</b>: aqui você define a receita. O custo é calculado pelos insumos e não existe saldo para cadastrar.</>
            : <>Aqui ficam só os <b>dados do produto</b>. O saldo não é cadastrado aqui: depois de salvar, use o <b>ícone de caixa</b> da lista para dar a primeira entrada, transferir ou ajustar estoque.</>}
        </div>

        <div className="form-grid">
          <Field label="Nome do produto *" style={{ flexBasis: '100%' }}>
            <input autoFocus value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} placeholder="Ex.: Cerveja Heineken Long Neck 330ml" />
          </Field>
          <Field label="Descrição (opcional)" style={{ flexBasis: '100%' }}>
            <textarea rows={2} maxLength={1000} value={form.descricao} onChange={(e) => setForm({ ...form, descricao: e.target.value })} placeholder="Detalhes do produto (aparece no detalhe e no site)" />
          </Field>
          {podePrecos && <Field label="Imagem do produto" hint="JPG, PNG ou WebP. Até 2 MB; aparece na lista de produtos.">
            <label className="btn-link lv-arquivo">{foto ? 'Trocar imagem' : 'Escolher imagem'}
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFoto(e.target.files && e.target.files[0] || null)} />
            </label>
            {foto && <button type="button" className="btn-link perigo" onClick={() => setFoto(null)}>Remover seleção</button>}
            <BuscarImagemEan barcode={form.barcode} onUsar={(f) => setFoto(f)} />
            {fotoPreview && <img className="es-imagem-preview" src={fotoPreview} alt="Prévia da imagem do produto" />}
          </Field>}
          <Field label="Categoria *">
            <select value={form.categoria_id} onChange={(e) => setForm({ ...form, categoria_id: e.target.value })}>
              <option value="">Escolha...</option>
              {arvore.map((c) => <option key={c.id} value={c.id}>{'— '.repeat(c.nivel)}{c.nome}</option>)}
            </select>
          </Field>
          <button type="button" className="btn-link" onClick={() => setCategoriasAberto(true)}>+ Nova categoria</button>
          <Field label="Unidade" style={{ flex: '0 0 110px' }}>
            <select value={form.unidade} onChange={(e) => setForm({ ...form, unidade: e.target.value })}>
              {UNIDADES_PRODUTO.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </Field>
          {combo
            ? <CodigoCombo valor={form.barcode} setValor={(v) => setForm((f) => ({ ...f, barcode: v }))} automatico={codigoAuto} setAutomatico={setCodigoAuto} editando={false} />
            : <Field label="Código de barras / EAN *" hint="8 a 14 dígitos. Pode usar o leitor.">
              <input inputMode="numeric" value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} placeholder="8 a 14 dígitos" />
            </Field>}
        </div>

        <div className="es-form" style={{ alignItems: 'start' }}>
          <Field label="Preço de custo (R$) *" hint={composto ? textoCustoReceita(ficha, ingredients) : combo ? 'Soma dos produtos do combo' : undefined}>
            <input inputMode="decimal" readOnly={composto || combo} placeholder="0,00"
              value={composto || combo ? custo.toFixed(2).replace('.', ',') : form.preco_custo}
              onChange={(e) => setForm({ ...form, preco_custo: e.target.value })} />
          </Field>
          {!combo && <Field label="Preço de venda (R$) *" hint={margem !== null && Number.isFinite(margem) ? `Margem: ${pct(margem.toFixed(1))}` : undefined}>
            <input inputMode="decimal" value={form.preco_venda} onChange={(e) => setForm({ ...form, preco_venda: e.target.value })} placeholder="0,00" />
          </Field>}
          <Field label="Fornecedor principal" className="full">
            <SeletorFornecedores suppliers={suppliers} principal={form.supplier_id} extras={form.supplier_ids}
              onChange={(principal, extras) => setForm({ ...form, supplier_id: principal, supplier_ids: principal ? extras : [] })} />
          </Field>
        </div>

        {lanchonete && (
          <label className="check">
            <input type="checkbox" checked={composto} onChange={(e) => { setComposto(e.target.checked); if (e.target.checked) setCombo(false); }} /> Produto controlado por insumos (lanche / receita)
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={combo} onChange={(e) => { setCombo(e.target.checked); if (e.target.checked) setComposto(false); else if (codigoAuto) { setForm((f) => ({ ...f, barcode: '' })); setCodigoAuto(false); } }} /> Combo (feito de outros produtos, ex.: lanche + batata + bebida)
        </label>

        {composto && <ReceitaEditor ficha={ficha} setFicha={setFicha} ingredients={ingredients} onErro={setErro} descricao={form.descricao} />}
        {combo && <ComboEditor itens={comboItens} setItens={setComboItens} produtos={products} locais={locations} insumos={ingredients} />}
        {combo && <PrecoCombo custoCent={Math.round(custo * 100)} avulsoCent={avulsoDoComboCent(comboItens, products)} estado={pcb} setEstado={setPcbEdit}
          vendaTexto={form.preco_venda} setVendaTexto={(t) => setForm((f) => ({ ...f, preco_venda: t }))} />}
        {podePrecos && <PrecosLoja estado={precos} setEstado={setPrecos} locais={locations} venda={venda} custo={custo} combo={combo} />}
        {mostraConversao && <ConversaoInsumo estado={conv} setEstado={setConv} unidade={form.unidade} custo={custo} locais={locations} ingredients={ingredients} />}
        <GruposDoProduto selecionados={grupos} setSelecionados={setGrupos} />
        {usaIfood && <CamposIfood valor={ifood} setValor={setIfood} />}

        {erro && <div className="es-erro">{erro}</div>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Cancelar</button>
          <button type="submit" disabled={salvando}>{salvando ? 'Salvando...' : 'Salvar produto'}</button>
        </div>
      </form>
      {categoriasAberto && (
        <Categorias categories={categories} reload={reload} onClose={() => setCategoriasAberto(false)}
          onCriada={(c) => { setForm((f) => ({ ...f, categoria_id: c.id })); setCategoriasAberto(false); }} />
      )}
    </Modal>
  );
}
