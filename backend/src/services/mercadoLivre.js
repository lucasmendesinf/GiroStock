// Mercado Livre (modulo "mercado_livre"): conta da empresa, central de anuncios e sincronizacao.
//  - Conta: a empresa conecta a propria conta do Mercado Livre (OAuth); tokens cifrados; o estoque sai de um estabelecimento.
//  - Anuncios: cada produto tem um checklist (foto, estoque, categoria permitida, descricao, medidas, codigo de barras, NCM).
//    Publicar: categoria sugerida pelo Mercado Livre, ficha tecnica pedida pela categoria, Classico/Premium, preco (preco do
//    produto + acrescimo %, ou fixo) com a comissao calculada, margem de seguranca no estoque.
//  - Sincronizacao (varredura): estoque disponivel e preco vao para o Mercado Livre sozinhos; a situacao do anuncio (ativo,
//    pausado, em revisao, encerrado) volta para o GiroStock.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../db/pool');
const totp = require('./totp');
const ml = require('../integracoes/mercadolivre');
const guardadas = require('./credenciaisDelivery');
const { HttpError } = require('../utils/http');
const { logAudit } = require('../utils/audit');
const { reservadosDaLoja } = require('../utils/reservas');
const { unidadesDisponiveis } = require('./consumo');

const db = () => pool.producao;
const n2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const urlImagem = (base, id) => `${base}/api/loja/v1/imagens/${id}`;
const segredo = () => process.env.JWT_SECRET || 'dev';

// Nomes que costumam ser proibidos/restritos no Mercado Livre (so alerta; quem bloqueia e a categoria).
const RESTRITO_RE = /\b(tabaco|cigarr|charuto|fumo|vape|pod\b|refil de pod|ess[eê]ncia|cerveja|chopp?|vinho|vodka|whisk|cacha[cç]a|\bgin\b|licor|rum\b|tequila|aguardente|espumante|destilad)/i;

// ---------- app e conta ----------
async function appConfigurado() {
  await guardadas.atualizar();
  return ml.configurado();
}

async function conta(tenantId, dbc = db()) {
  return (await dbc.query(`SELECT * FROM ml_contas WHERE tenant_id = $1`, [tenantId])).rows[0] || null;
}

async function situacaoConta(tenantId) {
  const c = await conta(tenantId);
  const locais = (await db().query(`SELECT id, nome FROM locations WHERE tenant_id = $1 AND ativo ORDER BY nome`, [tenantId])).rows;
  return {
    app_configurado: await appConfigurado(),
    conectado: !!c,
    conta: c ? { apelido: c.apelido, email: c.email, ml_user_id: c.ml_user_id, conectado_em: c.conectado_em, location_id: c.location_id, ultimo_erro: c.ultimo_erro, ultimo_erro_em: c.ultimo_erro_em } : null,
    locais,
  };
}

const redirectUri = (base) => `${String(process.env.URL_PUBLICA || base).replace(/\/+$/, '')}/api/mercadolivre/retorno`;

// Link para a empresa autorizar o app no Mercado Livre (state assinado: empresa e usuario, 15 minutos).
async function urlConectar(user, base) {
  if (!(await appConfigurado())) throw new HttpError(409, 'o app do Mercado Livre ainda não foi cadastrado pelo suporte (Master › Configurações)');
  if (!totp.disponivel()) throw new HttpError(503, 'o servidor ainda não tem a chave de criptografia (TOTP_ENC_KEY)');
  const state = jwt.sign({ t: user.tenantId, u: user.id, n: crypto.randomBytes(8).toString('hex') }, segredo(), { expiresIn: '15m', audience: 'ml-oauth' });
  return { url: ml.urlAutorizacao(redirectUri(base), state) };
}

// Volta do Mercado Livre com o codigo: troca pelo token e guarda a conta. Devolve { tenantId } (para o redirecionamento).
async function retorno({ code, state }, base) {
  let s;
  try { s = jwt.verify(String(state || ''), segredo(), { audience: 'ml-oauth' }); } catch (err) { throw new HttpError(400, 'link de conexão vencido ou inválido: clique em Conectar de novo'); }
  if (!code) throw new HttpError(400, 'o Mercado Livre não autorizou a conexão');
  await guardadas.atualizar();
  const tk = await ml.trocarCodigo(String(code), redirectUri(base));
  const me = await ml.eu(tk.access_token);
  const userId = String(me.id || tk.user_id);
  const outra = (await db().query(`SELECT tenant_id FROM ml_contas WHERE ml_user_id = $1 AND tenant_id <> $2`, [userId, s.t])).rows[0];
  if (outra) throw new HttpError(409, 'esta conta do Mercado Livre já está ligada a outra empresa do GiroStock');
  const loja = (await db().query(`SELECT location_id FROM lv_lojas WHERE tenant_id = $1`, [s.t])).rows[0];
  await db().query(
    `INSERT INTO ml_contas (tenant_id, ml_user_id, apelido, email, location_id, access_token_cript, refresh_token_cript, expira_em, conectado_por)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8), $9)
     ON CONFLICT (tenant_id) DO UPDATE SET ml_user_id = EXCLUDED.ml_user_id, apelido = EXCLUDED.apelido, email = EXCLUDED.email,
       location_id = COALESCE(ml_contas.location_id, EXCLUDED.location_id), access_token_cript = EXCLUDED.access_token_cript,
       refresh_token_cript = EXCLUDED.refresh_token_cript, expira_em = EXCLUDED.expira_em, conectado_em = now(), conectado_por = EXCLUDED.conectado_por,
       ultimo_erro = NULL, ultimo_erro_em = NULL`,
    [s.t, userId, me.nickname || null, me.email || null, loja ? loja.location_id : null, totp.cifrar(tk.access_token), totp.cifrar(tk.refresh_token), Number(tk.expires_in) || 21600, s.u]
  );
  await logAudit(db(), { tenantId: s.t, usuarioId: s.u, acao: 'ml_conectar', recurso: 'ml_contas', recursoId: null, detalhes: { ml_user_id: userId, apelido: me.nickname } });
  return { tenantId: s.t };
}

async function desconectar(user) {
  await db().query(`DELETE FROM ml_contas WHERE tenant_id = $1`, [user.tenantId]);
  await logAudit(db(), { tenantId: user.tenantId, usuarioId: user.id, acao: 'ml_desconectar', recurso: 'ml_contas', recursoId: null, detalhes: {} });
}

async function definirEstoque(user, locationId) {
  const loc = (await db().query(`SELECT id FROM locations WHERE id = $1 AND tenant_id = $2 AND ativo`, [locationId, user.tenantId])).rows[0];
  if (!loc) throw new HttpError(400, 'estabelecimento inválido');
  const r = await db().query(`UPDATE ml_contas SET location_id = $2 WHERE tenant_id = $1`, [user.tenantId, loc.id]);
  if (!r.rowCount) throw new HttpError(409, 'conecte a conta do Mercado Livre primeiro');
}

// Token valido (renova quando falta pouco; o refresh token e de uso unico: a renovacao e feita com a linha travada).
async function token(tenantId) {
  const c = await conta(tenantId);
  if (!c) throw new HttpError(409, 'conecte a conta do Mercado Livre primeiro');
  if (new Date(c.expira_em).getTime() - Date.now() > 5 * 60 * 1000) return totp.decifrar(c.access_token_cript);
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const atual = (await client.query(`SELECT * FROM ml_contas WHERE tenant_id = $1 FOR UPDATE`, [tenantId])).rows[0];
    if (new Date(atual.expira_em).getTime() - Date.now() > 5 * 60 * 1000) { await client.query('COMMIT'); return totp.decifrar(atual.access_token_cript); }
    await guardadas.atualizar();
    let tk;
    try {
      tk = await ml.renovar(totp.decifrar(atual.refresh_token_cript));
    } catch (err) {
      await client.query('ROLLBACK');
      await db().query(`UPDATE ml_contas SET ultimo_erro = $2, ultimo_erro_em = now() WHERE tenant_id = $1`, [tenantId, 'a autorização do Mercado Livre expirou ou foi revogada: conecte de novo']);
      throw new HttpError(409, 'a autorização do Mercado Livre expirou ou foi revogada: conecte a conta de novo');
    }
    await client.query(
      `UPDATE ml_contas SET access_token_cript = $2, refresh_token_cript = $3, expira_em = now() + make_interval(secs => $4) WHERE tenant_id = $1`,
      [tenantId, totp.cifrar(tk.access_token), totp.cifrar(tk.refresh_token || totp.decifrar(atual.refresh_token_cript)), Number(tk.expires_in) || 21600]
    );
    await client.query('COMMIT');
    return tk.access_token;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Erro do Mercado Livre -> HttpError com a mensagem dele.
async function comMl(fn) {
  try { return await fn(); } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(err.status && err.status < 500 ? 422 : 502, err.message || 'falha ao falar com o Mercado Livre');
  }
}

// ---------- produtos e checklist ----------
const SELECT_PROD = `
  SELECT p.id, p.nome, p.preco_venda, p.barcode, p.ncm, p.unidade, p.categoria_id, c.nome AS categoria_nome, COALESCE(c.marketplace_bloqueado, false) AS categoria_bloqueada,
         lp.nome_site, lp.descricao, lp.peso_kg, lp.altura_cm, lp.largura_cm, lp.comprimento_cm, lp.publicado AS no_site,
         CASE WHEN lp.imagens IS NOT NULL AND cardinality(lp.imagens) > 0 THEN lp.imagens WHEN p.imagem_id IS NOT NULL THEN ARRAY[p.imagem_id] ELSE '{}'::uuid[] END AS imagens,
         a.id AS anuncio_id, a.item_id, a.situacao, a.sub_situacao, a.pausado_pela_loja, a.titulo, a.categoria_id AS ml_categoria_id, a.categoria_nome AS ml_categoria_nome,
         a.tipo_anuncio, a.preco_modo, a.preco_acrescimo_pct, a.preco_fixo, a.estoque_margem, a.atributos, a.preco_enviado, a.estoque_enviado, a.permalink,
         a.ultimo_erro, a.sincronizado_em
  FROM products p
  LEFT JOIN categories c ON c.id = p.categoria_id
  LEFT JOIN lv_produtos lp ON lp.product_id = p.id
  LEFT JOIN ml_anuncios a ON a.product_id = p.id AND a.tenant_id = p.tenant_id
  WHERE p.tenant_id = $1 AND p.ativo`;

const gtinValido = (b) => /^\d{8}$|^\d{12,14}$/.test(String(b || '')) && !String(b).startsWith('2');

// Preco no Mercado Livre: preco do produto + acrescimo %, ou fixo.
function precoMl(r, cfg = r) {
  if ((cfg.preco_modo || 'acrescimo') === 'fixo' && cfg.preco_fixo) return n2(cfg.preco_fixo);
  return n2(Number(r.preco_venda) * (1 + Number(cfg.preco_acrescimo_pct || 0) / 100));
}

function checklist(r, qtd) {
  const itens = [
    { chave: 'categoria', obrigatorio: true, ok: !r.categoria_bloqueada, texto: r.categoria_bloqueada ? `categoria "${r.categoria_nome}" bloqueada para marketplace` : 'categoria permitida' },
    { chave: 'foto', obrigatorio: true, ok: (r.imagens || []).length > 0, texto: 'ao menos uma foto (Loja virtual › Produtos no site)' },
    { chave: 'preco', obrigatorio: true, ok: Number(r.preco_venda) > 0, texto: 'preço de venda' },
    { chave: 'estoque', obrigatorio: true, ok: qtd > 0, texto: qtd > 0 ? `${qtd} em estoque para o Mercado Livre` : 'sem estoque no estabelecimento do Mercado Livre' },
    { chave: 'descricao', obrigatorio: false, ok: String(r.descricao || '').trim().length >= 20, texto: 'descrição (20+ letras)' },
    { chave: 'medidas', obrigatorio: false, ok: !!(r.peso_kg && r.altura_cm && r.largura_cm && r.comprimento_cm), texto: 'peso e medidas da embalagem (frete do Mercado Envios)' },
    { chave: 'codigo_barras', obrigatorio: false, ok: gtinValido(r.barcode), texto: 'código de barras (EAN/GTIN)' },
    { chave: 'ncm', obrigatorio: false, ok: /^\d{8}$/.test(String(r.ncm || '')), texto: 'NCM (nota fiscal)' },
  ];
  const alerta = RESTRITO_RE.test(`${r.nome} ${r.nome_site || ''} ${r.categoria_nome || ''}`) ? 'o nome parece de produto proibido ou restrito no Mercado Livre (tabaco, vape, bebida alcoólica): confira as regras antes de publicar' : null;
  return { itens, pronto: itens.filter((i) => i.obrigatorio).every((i) => i.ok), pendencias: itens.filter((i) => !i.ok).length, alerta };
}

// Unidades disponiveis no estabelecimento da conta (descontadas as reservas), por produto.
async function disponiveis(tenantId, locationId, ids) {
  if (!locationId || !ids.length) return new Map();
  const reservados = await reservadosDaLoja(db(), tenantId, locationId);
  const m = (await unidadesDisponiveis(db(), tenantId, locationId, ids, [], reservados)).produtos;
  return new Map(ids.map((id) => { const d = m.get(id); const u = d ? d.unidades : 0; return [id, u === null ? 99 : Math.max(0, Math.floor(u))]; }));
}
const qtdParaMl = (disp, margem) => Math.max(0, disp - Number(margem || 0));

const SITUACOES = { rascunho: 'Não publicado', ativo: 'Ativo', pausado: 'Pausado', em_revisao: 'Em revisão', encerrado: 'Encerrado', erro: 'Com erro' };
function linha(r, disp) {
  const qtd = qtdParaMl(disp, r.estoque_margem);
  const ck = checklist(r, qtd);
  return {
    id: r.id, nome: r.nome_site || r.nome, codigo_barras: r.barcode, categoria: r.categoria_nome, categoria_bloqueada: r.categoria_bloqueada, no_site: !!r.no_site,
    preco_venda: n2(r.preco_venda), estoque_disponivel: disp, foto: (r.imagens || [])[0] || null, checklist: ck,
    anuncio: r.anuncio_id ? {
      item_id: r.item_id, situacao: r.situacao, situacao_nome: SITUACOES[r.situacao], sub_situacao: r.sub_situacao, pausado_pela_loja: r.pausado_pela_loja,
      titulo: r.titulo, categoria_id: r.ml_categoria_id, categoria_nome: r.ml_categoria_nome, tipo_anuncio: r.tipo_anuncio,
      preco_modo: r.preco_modo, preco_acrescimo_pct: Number(r.preco_acrescimo_pct), preco_fixo: r.preco_fixo === null ? null : n2(r.preco_fixo), estoque_margem: r.estoque_margem,
      preco_ml: precoMl(r), estoque_ml: qtd, preco_enviado: r.preco_enviado === null ? null : n2(r.preco_enviado), estoque_enviado: r.estoque_enviado,
      permalink: r.permalink, ultimo_erro: r.ultimo_erro, sincronizado_em: r.sincronizado_em,
    } : null,
  };
}

// Central de anuncios. q: { busca, filtro: todos | anunciados | prontos | pendentes | bloqueados }
async function listar(tenantId, q = {}) {
  const c = await conta(tenantId);
  const params = [tenantId];
  let where = '';
  if (q.busca && String(q.busca).trim()) { params.push(`%${String(q.busca).trim()}%`); where += ` AND (p.nome ILIKE $2 OR lp.nome_site ILIKE $2 OR p.barcode ILIKE $2)`; }
  const rows = (await db().query(`${SELECT_PROD}${where} ORDER BY (a.id IS NULL), lower(COALESCE(lp.nome_site, p.nome)) LIMIT 500`, params)).rows;
  const disp = await disponiveis(tenantId, c && c.location_id, rows.map((r) => r.id));
  let lista = rows.map((r) => linha(r, disp.get(r.id) || 0));
  const contagem = {
    todos: lista.length, anunciados: lista.filter((x) => x.anuncio && x.anuncio.item_id).length,
    prontos: lista.filter((x) => !x.anuncio && x.checklist.pronto).length, pendentes: lista.filter((x) => !x.checklist.pronto && !x.categoria_bloqueada).length,
    bloqueados: lista.filter((x) => x.categoria_bloqueada).length,
  };
  const f = q.filtro || 'todos';
  if (f === 'anunciados') lista = lista.filter((x) => x.anuncio && x.anuncio.item_id);
  if (f === 'prontos') lista = lista.filter((x) => !x.anuncio && x.checklist.pronto);
  if (f === 'pendentes') lista = lista.filter((x) => !x.checklist.pronto && !x.categoria_bloqueada);
  if (f === 'bloqueados') lista = lista.filter((x) => x.categoria_bloqueada);
  return { conectado: !!c, filtro: f, contagem, produtos: lista };
}

async function produto(tenantId, productId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(productId))) throw new HttpError(404, 'produto não encontrado');
  const r = (await db().query(`${SELECT_PROD} AND p.id = $2`, [tenantId, productId])).rows[0];
  if (!r) throw new HttpError(404, 'produto não encontrado');
  return r;
}

// ---------- publicar ----------
// Para o assistente: titulo sugerido, categorias sugeridas pelo Mercado Livre e o que ja esta salvo.
async function preparar(tenantId, productId) {
  const r = await produto(tenantId, productId);
  const c = await conta(tenantId);
  const disp = (await disponiveis(tenantId, c && c.location_id, [r.id])).get(r.id) || 0;
  const tk = await token(tenantId);
  const titulo = (r.titulo || r.nome_site || r.nome).slice(0, 60);
  const sugestoes = await comMl(() => ml.sugerirCategorias(tk, titulo));
  return { produto: linha(r, disp), titulo, categorias: (sugestoes || []).map((s) => ({ id: s.category_id, nome: s.category_name, dominio: s.domain_name })) };
}

// Ficha tecnica pedida pela categoria (obrigatorios e recomendados), ja preenchida com o que o GiroStock sabe.
const INTERNOS = new Set(['GTIN', 'SELLER_SKU', 'SELLER_PACKAGE_HEIGHT', 'SELLER_PACKAGE_WIDTH', 'SELLER_PACKAGE_LENGTH', 'SELLER_PACKAGE_WEIGHT', 'ITEM_CONDITION']);
async function fichaDaCategoria(tenantId, productId, categoriaId) {
  const r = await produto(tenantId, productId);
  const tk = await token(tenantId);
  const [cat, attrs] = await comMl(() => Promise.all([ml.categoria(tk, categoriaId), ml.atributosDaCategoria(tk, categoriaId)]));
  const salvos = new Map(((r.ml_categoria_id === categoriaId && r.atributos) || []).map((a) => [a.id, a]));
  const usados = (attrs || []).filter((a) => !INTERNOS.has(a.id) && a.tags && !a.tags.read_only && !a.tags.hidden && (a.tags.required || a.tags.catalog_required || a.tags.conditional_required || a.relevance === 1));
  return {
    categoria: { id: cat.id, nome: cat.name, caminho: (cat.path_from_root || []).map((x) => x.name).join(' › ') },
    gtin: gtinValido(r.barcode) ? r.barcode : null,
    atributos: usados.map((a) => {
      const s = salvos.get(a.id);
      return {
        id: a.id, nome: a.name, tipo: a.value_type, obrigatorio: !!(a.tags.required || a.tags.catalog_required), valores: (a.values || []).slice(0, 200).map((v) => ({ id: v.id, nome: v.name })),
        unidades: (a.allowed_units || []).map((u) => u.name || u.id), valor: s ? { value_id: s.value_id || null, value_name: s.value_name || null } : null,
      };
    }),
  };
}

function dadosAnuncio(b, r) {
  const titulo = String(b.titulo || '').trim().replace(/\s+/g, ' ');
  if (titulo.length < 5 || titulo.length > 60) throw new HttpError(400, 'título do anúncio: de 5 a 60 letras');
  if (!/^MLB\d+$/.test(String(b.categoria_id || ''))) throw new HttpError(400, 'escolha a categoria do Mercado Livre');
  const tipo = b.tipo_anuncio === 'gold_pro' ? 'gold_pro' : 'gold_special';
  const modo = b.preco_modo === 'fixo' ? 'fixo' : 'acrescimo';
  const pct = Number(String(b.preco_acrescimo_pct ?? 0).replace(',', '.'));
  if (!Number.isFinite(pct) || pct < -50 || pct > 300) throw new HttpError(400, 'acréscimo no preço: de -50% a 300%');
  const fixo = modo === 'fixo' ? n2(String(b.preco_fixo || '').replace(',', '.')) : null;
  if (modo === 'fixo' && !(fixo > 0)) throw new HttpError(400, 'informe o preço fixo do anúncio');
  const margem = Number(b.estoque_margem || 0);
  if (!Number.isInteger(margem) || margem < 0 || margem > 9999) throw new HttpError(400, 'margem de estoque inválida');
  const atributos = (Array.isArray(b.atributos) ? b.atributos : []).filter((a) => a && /^[A-Z0-9_]{2,60}$/.test(String(a.id || '')) && (a.value_id || String(a.value_name || '').trim()))
    .slice(0, 100).map((a) => ({ id: String(a.id), ...(a.value_id ? { value_id: String(a.value_id) } : {}), ...(String(a.value_name || '').trim() ? { value_name: String(a.value_name).trim().slice(0, 255) } : {}) }));
  return { titulo, categoria_id: String(b.categoria_id), categoria_nome: String(b.categoria_nome || '').slice(0, 200) || null, tipo_anuncio: tipo, preco_modo: modo, preco_acrescimo_pct: n2(pct), preco_fixo: fixo, estoque_margem: margem, atributos, r };
}

function montarItem(d, r, qtd, base) {
  const attrs = [...d.atributos];
  const tem = (id) => attrs.some((a) => a.id === id);
  if (gtinValido(r.barcode) && !tem('GTIN')) attrs.push({ id: 'GTIN', value_name: r.barcode });
  if (!tem('SELLER_SKU')) attrs.push({ id: 'SELLER_SKU', value_name: String(r.id).slice(0, 36) });
  if (r.peso_kg && r.altura_cm && r.largura_cm && r.comprimento_cm) {
    attrs.push({ id: 'SELLER_PACKAGE_HEIGHT', value_name: `${Math.ceil(r.altura_cm)} cm` }, { id: 'SELLER_PACKAGE_WIDTH', value_name: `${Math.ceil(r.largura_cm)} cm` },
      { id: 'SELLER_PACKAGE_LENGTH', value_name: `${Math.ceil(r.comprimento_cm)} cm` }, { id: 'SELLER_PACKAGE_WEIGHT', value_name: `${Math.ceil(Number(r.peso_kg) * 1000)} g` });
  }
  return {
    title: d.titulo, category_id: d.categoria_id, price: precoMl(r, d), currency_id: 'BRL', available_quantity: qtd, buying_mode: 'buy_it_now', condition: 'new',
    listing_type_id: d.tipo_anuncio, pictures: (r.imagens || []).slice(0, 10).map((id) => ({ source: urlImagem(base, id) })), attributes: attrs,
    shipping: { mode: 'me2', local_pick_up: false, free_shipping: false },
  };
}

// Previa do preco e da comissao (o que a empresa recebe).
async function previaPreco(tenantId, productId, b) {
  const r = await produto(tenantId, productId);
  const preco = precoMl(r, { preco_modo: b.preco_modo, preco_acrescimo_pct: b.preco_acrescimo_pct, preco_fixo: b.preco_fixo });
  if (!(preco > 0) || !/^MLB\d+$/.test(String(b.categoria_id || ''))) return { preco, comissao: null, recebe: null };
  const tk = await token(tenantId);
  const c = await comMl(() => ml.comissao(tk, { preco, categoriaId: b.categoria_id, tipo: b.tipo_anuncio === 'gold_pro' ? 'gold_pro' : 'gold_special' }));
  const taxa = n2(c && c.sale_fee_amount);
  return { preco, comissao: taxa, comissao_pct: c && c.sale_fee_details ? Number(c.sale_fee_details.percentage_fee) : null, recebe: n2(preco - taxa), frete_nao_incluido: true };
}

// Salva e publica (ou atualiza o anuncio ja publicado).
async function publicar(user, productId, b, base) {
  const r = await produto(user.tenantId, productId);
  const c = await conta(user.tenantId);
  if (!c) throw new HttpError(409, 'conecte a conta do Mercado Livre primeiro');
  if (!c.location_id) throw new HttpError(409, 'escolha de qual estabelecimento sai o estoque do Mercado Livre');
  const d = dadosAnuncio(b, r);
  const disp = (await disponiveis(user.tenantId, c.location_id, [r.id])).get(r.id) || 0;
  const qtd = qtdParaMl(disp, d.estoque_margem);
  const ck = checklist(r, qtd);
  const falta = ck.itens.filter((i) => i.obrigatorio && !i.ok);
  if (falta.length) throw new HttpError(422, `não dá para publicar: ${falta.map((i) => i.texto).join('; ')}`);
  const tk = await token(user.tenantId);
  const item = montarItem(d, r, qtd, base);
  const cols = [d.titulo, d.categoria_id, d.categoria_nome, d.tipo_anuncio, d.preco_modo, d.preco_acrescimo_pct, d.preco_fixo, d.estoque_margem, JSON.stringify(d.atributos)];
  // guarda antes (o que o lojista escolheu nao se perde se o Mercado Livre recusar)
  const salvo = (await db().query(
    `INSERT INTO ml_anuncios (tenant_id, product_id, titulo, categoria_id, categoria_nome, tipo_anuncio, preco_modo, preco_acrescimo_pct, preco_fixo, estoque_margem, atributos)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
     ON CONFLICT (tenant_id, product_id) DO UPDATE SET titulo = EXCLUDED.titulo, categoria_id = EXCLUDED.categoria_id, categoria_nome = EXCLUDED.categoria_nome,
       tipo_anuncio = EXCLUDED.tipo_anuncio, preco_modo = EXCLUDED.preco_modo, preco_acrescimo_pct = EXCLUDED.preco_acrescimo_pct, preco_fixo = EXCLUDED.preco_fixo,
       estoque_margem = EXCLUDED.estoque_margem, atributos = EXCLUDED.atributos, atualizado_em = now()
     RETURNING *`,
    [user.tenantId, r.id, ...cols]
  )).rows[0];
  try {
    if (!salvo.item_id) {
      await comMl(() => ml.validar(tk, item));
      const novo = await comMl(() => ml.publicar(tk, item));
      if (String(r.descricao || '').trim()) await ml.descricao(tk, novo.id, String(r.descricao).trim().slice(0, 50000)).catch(() => {});
      await db().query(
        `UPDATE ml_anuncios SET item_id = $2, situacao = $3, sub_situacao = $4, permalink = $5, preco_enviado = $6, estoque_enviado = $7, ultimo_erro = NULL,
                publicado_em = now(), sincronizado_em = now(), pausado_pela_loja = false WHERE id = $1`,
        [salvo.id, novo.id, situacaoDe(novo.status), (novo.sub_status || [])[0] || null, novo.permalink || null, item.price, qtd]
      );
    } else {
      // ja publicado: atualiza preco, estoque e ficha tecnica (titulo/categoria so mudam antes da primeira venda: o Mercado Livre decide)
      await comMl(() => ml.atualizar(tk, salvo.item_id, { title: item.title, price: item.price, available_quantity: qtd, attributes: item.attributes }));
      await db().query(`UPDATE ml_anuncios SET preco_enviado = $2, estoque_enviado = $3, ultimo_erro = NULL, sincronizado_em = now() WHERE id = $1`, [salvo.id, item.price, qtd]);
    }
  } catch (err) {
    await db().query(`UPDATE ml_anuncios SET ultimo_erro = $2, situacao = CASE WHEN item_id IS NULL THEN 'erro' ELSE situacao END WHERE id = $1`, [salvo.id, String(err.message).slice(0, 600)]);
    throw err;
  }
  await logAudit(db(), { tenantId: user.tenantId, usuarioId: user.id, acao: salvo.item_id ? 'ml_anuncio_atualizar' : 'ml_anuncio_publicar', recurso: 'ml_anuncios', recursoId: salvo.id, detalhes: { produto: r.nome, preco: item.price, estoque: qtd } });
  const atual = (await db().query(`${SELECT_PROD} AND p.id = $2`, [user.tenantId, r.id])).rows[0];
  return linha(atual, disp);
}

const situacaoDe = (st) => ({ active: 'ativo', paused: 'pausado', under_review: 'em_revisao', closed: 'encerrado', inactive: 'pausado', not_yet_active: 'em_revisao', payment_required: 'em_revisao' }[st] || 'em_revisao');

async function pausarOuReativar(user, productId, pausar) {
  const r = await produto(user.tenantId, productId);
  if (!r.item_id) throw new HttpError(409, 'este produto ainda não foi publicado');
  if (r.situacao === 'encerrado') throw new HttpError(409, 'anúncio encerrado no Mercado Livre: publique de novo');
  const tk = await token(user.tenantId);
  const novo = await comMl(() => ml.atualizar(tk, r.item_id, { status: pausar ? 'paused' : 'active' }));
  await db().query(`UPDATE ml_anuncios SET pausado_pela_loja = $2, situacao = $3, sub_situacao = $4, sincronizado_em = now(), ultimo_erro = NULL WHERE tenant_id = $1 AND product_id = $5`,
    [user.tenantId, pausar, situacaoDe(novo.status || (pausar ? 'paused' : 'active')), (novo.sub_status || [])[0] || null, r.id]);
  await logAudit(db(), { tenantId: user.tenantId, usuarioId: user.id, acao: pausar ? 'ml_anuncio_pausar' : 'ml_anuncio_reativar', recurso: 'ml_anuncios', recursoId: r.anuncio_id, detalhes: { produto: r.nome } });
}

// Tira o anuncio do GiroStock (rascunho ou com erro). Anuncio publicado: encerre no Mercado Livre primeiro.
async function descartar(user, productId) {
  const r = await produto(user.tenantId, productId);
  if (r.item_id && r.situacao !== 'encerrado') throw new HttpError(409, 'anúncio publicado: pause no GiroStock ou encerre no Mercado Livre antes');
  await db().query(`DELETE FROM ml_anuncios WHERE tenant_id = $1 AND product_id = $2`, [user.tenantId, r.id]);
}

// ---------- sincronizacao ----------
// Uma empresa: manda estoque/preco que mudaram e traz a situacao dos anuncios. Devolve { enviados, atualizados, erros }.
async function sincronizarEmpresa(tenantId) {
  const c = await conta(tenantId);
  if (!c) return { enviados: 0, atualizados: 0, erros: 0 };
  const rows = (await db().query(`${SELECT_PROD} AND a.item_id IS NOT NULL AND a.situacao <> 'encerrado'`, [tenantId])).rows;
  if (!rows.length) return { enviados: 0, atualizados: 0, erros: 0 };
  const tk = await token(tenantId);
  const disp = await disponiveis(tenantId, c.location_id, rows.map((r) => r.id));
  const r0 = { enviados: 0, atualizados: 0, erros: 0 };
  for (const r of rows) {
    const qtd = qtdParaMl(disp.get(r.id) || 0, r.estoque_margem);
    const preco = precoMl(r);
    if (qtd === r.estoque_enviado && n2(preco) === n2(r.preco_enviado)) continue;
    try {
      await ml.atualizar(tk, r.item_id, { price: preco, available_quantity: qtd });
      await db().query(`UPDATE ml_anuncios SET preco_enviado = $2, estoque_enviado = $3, sincronizado_em = now(), ultimo_erro = NULL WHERE id = $1`, [r.anuncio_id, preco, qtd]);
      r0.enviados += 1;
    } catch (err) {
      r0.erros += 1;
      await db().query(`UPDATE ml_anuncios SET ultimo_erro = $2 WHERE id = $1`, [r.anuncio_id, String(err.message).slice(0, 600)]);
    }
  }
  // situacao no Mercado Livre (20 por chamada)
  for (let i = 0; i < rows.length; i += 20) {
    const grupo = rows.slice(i, i + 20);
    let resp;
    try { resp = await ml.varios(tk, grupo.map((r) => r.item_id)); } catch (err) { r0.erros += 1; continue; }
    for (const x of resp || []) {
      const it = x && x.body;
      if (!it || !it.id) continue;
      const st = situacaoDe(it.status);
      const sub = (it.sub_status || [])[0] || null;
      const u = await db().query(
        `UPDATE ml_anuncios SET situacao = $2, sub_situacao = $3, permalink = COALESCE($4, permalink) WHERE tenant_id = $1 AND item_id = $5 AND (situacao IS DISTINCT FROM $2 OR sub_situacao IS DISTINCT FROM $3)`,
        [tenantId, st, sub, it.permalink || null, it.id]
      );
      r0.atualizados += u.rowCount;
    }
  }
  return r0;
}

let rodando = false;
async function varrer() {
  if (rodando) return;
  rodando = true;
  try {
    const { rows } = await db().query(`SELECT c.tenant_id FROM ml_contas c JOIN tenants t ON t.id = c.tenant_id WHERE t.status = 'ativa'`);
    for (const r of rows) {
      try { await sincronizarEmpresa(r.tenant_id); await require('./mercadoLivreVendas').varrerEmpresa(r.tenant_id); } catch (err) {
        await db().query(`UPDATE ml_contas SET ultimo_erro = $2, ultimo_erro_em = now() WHERE tenant_id = $1`, [r.tenant_id, String(err.message).slice(0, 300)]).catch(() => {});
      }
    }
  } finally { rodando = false; }
}
let timer = null;
function iniciarVarredura() {
  if (timer || process.env.ML_VARREDURA === 'desligado') return;
  const seg = Math.max(Number(process.env.ML_VARREDURA_SEGUNDOS) || 120, 2);
  timer = setInterval(() => { varrer().catch(() => {}); }, seg * 1000);
  if (timer.unref) timer.unref();
}

// ---------- regras: categorias que nao vao para marketplace ----------
async function categorias(tenantId) {
  const rows = (await db().query(`SELECT id, nome, parent_id, marketplace_bloqueado FROM categories WHERE tenant_id = $1 ORDER BY lower(nome)`, [tenantId])).rows;
  return rows.map((c) => ({ id: c.id, nome: c.nome, bloqueada: c.marketplace_bloqueado, sugestao_bloquear: !c.marketplace_bloqueado && RESTRITO_RE.test(c.nome) }));
}
async function bloquearCategoria(user, categoriaId, bloqueada) {
  const r = await db().query(`UPDATE categories SET marketplace_bloqueado = $3 WHERE id = $1 AND tenant_id = $2 RETURNING nome`, [categoriaId, user.tenantId, !!bloqueada]);
  if (!r.rowCount) throw new HttpError(404, 'categoria não encontrada');
  await logAudit(db(), { tenantId: user.tenantId, usuarioId: user.id, acao: 'ml_categoria_regra', recurso: 'categories', recursoId: categoriaId, detalhes: { nome: r.rows[0].nome, bloqueada: !!bloqueada } });
}

module.exports = {
  situacaoConta, urlConectar, retorno, desconectar, definirEstoque, token, listar, preparar, fichaDaCategoria, previaPreco, publicar,
  pausarOuReativar, descartar, sincronizarEmpresa, varrer, iniciarVarredura, categorias, bloquearCategoria, checklist, precoMl, RESTRITO_RE,
};
