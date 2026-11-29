// Loja virtual para o Google e para o WhatsApp: o site da loja e um app (React), entao o HTML que sai do servidor ja vem
// com o titulo, a descricao e a previa (foto) da pagina pedida. Assim o link colado no WhatsApp/Instagram mostra a foto
// e o nome do produto, e o Google le o titulo certo de cada pagina. Tambem: sitemap.xml e robots.txt de cada loja.
// Paginas: inicio, produto/:id, produtos?categoria=. As demais (carrinho, conta, finalizar...) ficam fora do Google.
const lv = require('./lojaVirtual');
const pool = require('../db/pool');

const db = () => pool.producao;
const esc = (s) => String(s === undefined || s === null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const resumir = (s, max = 160) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const brl = (v) => `R$ ${Number(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGINAS_PUBLICAS = new Set(['', 'produtos', 'politica']);

// Origem da requisicao (o endereco que o cliente usou: dominio proprio, subdominio ou o do sistema).
function origem(req) {
  return `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`.replace(/\/+$/, '');
}

// Qual loja e qual pagina: /loja/<sub>/..., /loja-previa/<sub>/... ou o endereco proprio da loja (host).
async function identificar(req) {
  const m = req.path.match(/^\/(loja|loja-previa)\/([a-z0-9-]+)(\/.*)?$/);
  if (m) {
    const loja = await lv.lojaPorSubdominio(m[2]);
    return { loja, prefixo: `/${m[1]}/${m[2]}`, resto: (m[3] || '/').replace(/^\/+|\/+$/g, ''), previa: m[1] === 'loja-previa' };
  }
  const loja = await lv.lojaPorHost(req.hostname);
  return { loja, prefixo: '', resto: req.path.replace(/^\/+|\/+$/g, ''), previa: false };
}

async function metaDaPagina(req) {
  const { loja, prefixo, resto, previa } = await identificar(req);
  const base = origem(req);
  const raiz = `${base}${prefixo}`;
  const dados = await lv.dadosPublicos(loja, base);
  const nomeLoja = dados.nome || 'Loja';
  const descLoja = resumir(dados.descricao) || `Compre online na ${nomeLoja}.`;
  const imagemLoja = (dados.banners[0] && dados.banners[0].imagem) || dados.capa || dados.logo || null;
  const meta = {
    titulo: nomeLoja, descricao: descLoja, imagem: imagemLoja, url: `${raiz}/`, tipo: 'website', nomeLoja,
    // fora do ar, pre-visualizacao ou pagina pessoal (carrinho, conta...): o Google nao guarda
    indexar: !previa && dados.no_ar,
  };
  const partes = resto.split('/');
  if (partes[0] === 'produto' && UUID_RE.test(partes[1] || '')) {
    try {
      const p = await lv.produto(loja, base, partes[1]);
      meta.titulo = `${p.nome} | ${nomeLoja}`;
      meta.descricao = resumir(p.descricao) || `${p.nome} por ${brl(p.preco)} na ${nomeLoja}.`;
      meta.imagem = p.imagens[0] || imagemLoja;
      meta.url = `${raiz}/produto/${p.id}`;
      meta.tipo = 'product';
      meta.preco = p.preco;
      meta.disponivel = p.disponivel;
    } catch (err) {
      meta.indexar = false; // produto fora do site
    }
  } else if (partes[0] === 'produtos' && partes.length === 1) {
    const cat = String(req.query.categoria || '');
    if (UUID_RE.test(cat)) {
      const c = (await db().query(`SELECT nome FROM categories WHERE id = $1 AND tenant_id = $2`, [cat, loja.tenant_id])).rows[0];
      if (c) { meta.titulo = `${c.nome} | ${nomeLoja}`; meta.descricao = `${c.nome}: veja os produtos da ${nomeLoja}.`; meta.url = `${raiz}/produtos?categoria=${cat}`; }
    } else {
      meta.titulo = `Produtos | ${nomeLoja}`;
      meta.url = `${raiz}/produtos`;
      if (req.query.busca || req.query.promocao) meta.indexar = false;
    }
  } else if (partes[0] === 'politica' && ['trocas', 'privacidade'].includes(partes[1])) {
    const tit = { trocas: 'Trocas e devoluções', privacidade: 'Política de privacidade' }[partes[1]];
    meta.titulo = `${tit} | ${nomeLoja}`;
    meta.descricao = `${tit} da ${nomeLoja}.`;
    meta.url = `${raiz}/politica/${partes[1]}`;
  } else if (!PAGINAS_PUBLICAS.has(partes[0])) {
    meta.indexar = false;
  }
  return meta;
}

function tagsMeta(m) {
  const t = [
    `<title>${esc(m.titulo)}</title>`,
    `<meta name="description" content="${esc(m.descricao)}" />`,
    `<meta property="og:site_name" content="${esc(m.nomeLoja)}" />`,
    `<meta property="og:title" content="${esc(m.titulo)}" />`,
    `<meta property="og:description" content="${esc(m.descricao)}" />`,
    `<meta property="og:type" content="${m.tipo}" />`,
    `<meta property="og:url" content="${esc(m.url)}" />`,
    '<meta property="og:locale" content="pt_BR" />',
    `<meta name="twitter:card" content="${m.imagem ? 'summary_large_image' : 'summary'}" />`,
  ];
  if (m.imagem) t.push(`<meta property="og:image" content="${esc(m.imagem)}" />`);
  if (m.tipo === 'product') {
    t.push(`<meta property="product:price:amount" content="${Number(m.preco).toFixed(2)}" />`, '<meta property="product:price:currency" content="BRL" />');
    t.push(`<meta property="product:availability" content="${m.disponivel ? 'in stock' : 'out of stock'}" />`);
  }
  if (m.indexar) t.push(`<link rel="canonical" href="${esc(m.url)}" />`);
  else t.push('<meta name="robots" content="noindex" />');
  return t.join('\n    ');
}

// index.html da loja com as tags da pagina. Sem loja/erro: o HTML original (o app trata a pagina).
async function paginaComMeta(req, html) {
  try {
    const m = await metaDaPagina(req);
    return html.replace(/<title>[^<]*<\/title>/, tagsMeta(m));
  } catch (err) {
    return html;
  }
}

// sitemap.xml: inicio, lista de produtos, categorias com produto e cada produto publicado (variacoes de grade incluidas).
async function sitemap(req) {
  const { loja, prefixo, previa } = await identificar(req);
  if (previa || !loja.publicada) return null;
  const raiz = `${origem(req)}${prefixo}`;
  const prods = (await db().query(
    `SELECT lp.product_id, lp.atualizado_em AS em, p.categoria_id FROM lv_produtos lp JOIN products p ON p.id = lp.product_id
     WHERE lp.tenant_id = $1 AND lp.publicado AND p.ativo ORDER BY p.nome`,
    [loja.tenant_id]
  )).rows;
  const dia = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
  const urls = [{ loc: `${raiz}/` }, { loc: `${raiz}/produtos` }];
  for (const c of [...new Set(prods.map((p) => p.categoria_id).filter(Boolean))]) urls.push({ loc: `${raiz}/produtos?categoria=${c}` });
  for (const p of prods) urls.push({ loc: `${raiz}/produto/${p.product_id}`, em: dia(p.em) });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
    urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.em ? `<lastmod>${u.em}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`;
}

async function robots(req) {
  const { loja, prefixo, previa } = await identificar(req);
  if (previa || !loja.publicada) return 'User-agent: *\nDisallow: /\n';
  const raiz = `${origem(req)}${prefixo}`;
  return `User-agent: *\nAllow: /\nDisallow: ${prefixo}/carrinho\nDisallow: ${prefixo}/finalizar\nDisallow: ${prefixo}/conta\nDisallow: ${prefixo}/pedidos\nDisallow: /api/\nSitemap: ${raiz}/sitemap.xml\n`;
}

module.exports = { paginaComMeta, sitemap, robots, metaDaPagina };
