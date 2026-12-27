// Importar o cardapio que ja esta montado no iFood para o GiroStock. Para cada item do iFood a loja escolhe:
// criar o produto no GiroStock (nome, categoria, preco, descricao, foto e codigo PDV), ligar a um produto que ja existe
// ou ignorar. O item fica LIGADO: os pedidos entram sozinhos e "Enviar cardapio" / precos / disponibilidade passam a
// atualizar o MESMO item no iFood (sem criar outro).
// Os produtos criados entram com "Vender no iFood" desligado: sem ficha tecnica ou estoque, o GiroStock pausaria o
// lanche no iFood por falta de estoque. A loja liga quando o produto estiver pronto (ficha ou estoque).
// O custo entra provisorio (R$ 0,01: o cadastro exige custo > 0): a loja preenche o custo ou a ficha tecnica.
// Adicionais (grupos de complementos) entram numa segunda passada, na aba "Adicionais": ver previaAdicionais/importarAdicionais.
const api = require('./api');
const { db } = require('../comum');
const { logAudit } = require('../../utils/audit');
const { HttpError } = require('../../utils/http');
const { gerarCodigoBarrasInterno } = require('../../services/codigoBarras');
const crypto = require('crypto');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normal = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const chaveNome = (nome) => `nome:${normal(nome)}`;
const n2 = (v) => Number(Number(v || 0).toFixed(2));

// Le o cardapio do iFood: [{ categoria, categoria_id, itens: [...] }] (itens sem nome nao servem para importar).
async function lerCardapio(token, integ) {
  const cats = await api.categorias(token, integ.merchant_id);
  return cats.map((c) => ({
    id: c.id, nome: c.nome || 'Sem categoria',
    itens: (c.itens || []).filter((i) => i.id && i.nome).map((i) => ({ ...i, categoria_id: c.id, categoria: c.nome || 'Sem categoria' })),
  }));
}

// Previa: o que esta no iFood e a sugestao para cada item.
async function previa(integ, tokenDa) {
  const token = await tokenDa(integ);
  const cats = await lerCardapio(token, integ);
  const prods = (await db().query(
    `SELECT p.id, p.nome, p.codigo_interno, p.codigo_ifood, p.preco_venda, c.nome AS categoria FROM products p LEFT JOIN categories c ON c.id = p.categoria_id
     WHERE p.tenant_id = $1 AND p.ativo ORDER BY p.nome`, [integ.tenant_id]
  )).rows;
  const ligados = new Map((await db().query(`SELECT ic.item_id::text AS item_id, ic.codigo, ic.product_id, p.nome FROM ifood_cardapio ic JOIN products p ON p.id = ic.product_id
    WHERE ic.integracao_id = $1 AND ic.enviado_em IS NOT NULL`, [integ.id])).rows.map((r) => [r.item_id, r]));
  const ligadosPorCodigo = new Map([...ligados.values()].map((r) => [String(r.codigo).toUpperCase(), r]));
  const porCodigo = new Map();
  for (const p of prods) {
    if (p.codigo_ifood) porCodigo.set(p.codigo_ifood.toUpperCase(), p);
    if (p.codigo_interno && !porCodigo.has(p.codigo_interno.toUpperCase())) porCodigo.set(p.codigo_interno.toUpperCase(), p);
  }
  const porNome = new Map();
  for (const p of prods) if (!porNome.has(normal(p.nome))) porNome.set(normal(p.nome), p);
  const itens = [];
  for (const c of cats) {
    for (const i of c.itens) {
      const ja = ligados.get(String(i.id)) || (i.codigo ? ligadosPorCodigo.get(i.codigo) : null);
      const mesmoCodigo = i.codigo ? porCodigo.get(i.codigo) : null;
      const mesmoNome = porNome.get(normal(i.nome));
      const candidato = ja ? { id: ja.product_id, nome: ja.nome } : mesmoCodigo || mesmoNome || null;
      itens.push({
        item_id: String(i.id), nome: i.nome, descricao: i.descricao || '', categoria: c.nome, categoria_ifood_id: c.id, preco: n2(i.preco),
        codigo: i.codigo, tem_foto: !!i.imagem, pausado_no_ifood: i.status === 'UNAVAILABLE',
        situacao: ja ? 'ja_ligado' : candidato ? 'parecido' : 'novo',
        motivo: ja ? 'já ligado a este produto' : mesmoCodigo ? 'mesmo código PDV' : mesmoNome ? 'mesmo nome' : null,
        sugestao: ja ? 'ligar' : candidato ? 'ligar' : 'criar',
        produto: candidato ? { id: candidato.id, nome: candidato.nome } : null,
      });
    }
  }
  return {
    categorias: cats.map((c) => ({ id: c.id, nome: c.nome, itens: c.itens.length })),
    itens,
    produtos: prods.map((p) => ({ id: p.id, nome: p.nome, categoria: p.categoria, codigo: p.codigo_ifood || p.codigo_interno, preco: n2(p.preco_venda) })),
  };
}

async function proximoCodigoInterno(client, tenantId) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('products:' || $1::text))`, [tenantId]);
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(substring(codigo_interno FROM '^PRD-([0-9]+)$')::int), 0) + 1 AS proximo FROM products WHERE tenant_id = $1`, [tenantId]
  );
  return `PRD-${String(rows[0].proximo).padStart(4, '0')}`;
}

async function categoriaDoGiro(client, tenantId, nome, cache) {
  const k = normal(nome);
  if (cache.has(k)) return cache.get(k);
  const ja = (await client.query(`SELECT id FROM categories WHERE tenant_id = $1 AND lower(nome) = lower($2) ORDER BY id LIMIT 1`, [tenantId, nome.trim()])).rows[0];
  const id = ja ? ja.id : (await client.query(`INSERT INTO categories (tenant_id, nome) VALUES ($1, $2) RETURNING id`, [tenantId, nome.trim().slice(0, 100)])).rows[0].id;
  cache.set(k, id);
  return id;
}

// Grava o vinculo do item do iFood com o produto: cardapio (mesmo item nos proximos envios) e pedidos (entram sozinhos).
async function ligar(client, integ, item, productId, categoriaGiroId) {
  const prod = (await client.query(`SELECT codigo_ifood, codigo_interno, preco_venda FROM products WHERE id = $1`, [productId])).rows[0];
  const codigo = String(item.codigo || prod.codigo_ifood || prod.codigo_interno).toUpperCase();
  const itemId = UUID.test(item.id) ? item.id : crypto.randomUUID();
  const prodIfood = UUID.test(item.produtoId || '') ? item.produtoId : crypto.randomUUID();
  // o mesmo item do iFood nao fica ligado a dois produtos
  await client.query(`DELETE FROM ifood_cardapio WHERE integracao_id = $1 AND item_id = $2 AND product_id <> $3`, [integ.id, itemId, productId]);
  await client.query(
    `INSERT INTO ifood_cardapio (integracao_id, product_id, item_id, produto_ifood_id, codigo, categoria_ifood_id, preco, status, enviado_em, erro)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), NULL)
     ON CONFLICT (integracao_id, product_id) DO UPDATE SET item_id = EXCLUDED.item_id, produto_ifood_id = EXCLUDED.produto_ifood_id, codigo = EXCLUDED.codigo,
       categoria_ifood_id = EXCLUDED.categoria_ifood_id, preco = EXCLUDED.preco, status = EXCLUDED.status, enviado_em = now(), erro = NULL`,
    [integ.id, productId, itemId, prodIfood, codigo, item.categoria_id, n2(item.preco), item.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE']
  );
  // a categoria do GiroStock passa a usar a mesma categoria do iFood nos envios
  if (categoriaGiroId && item.categoria_id) {
    await client.query(
      `INSERT INTO ifood_categorias (integracao_id, chave, categoria_ifood_id, nome) VALUES ($1, $2, $3, $4) ON CONFLICT (integracao_id, chave) DO NOTHING`,
      [integ.id, String(categoriaGiroId), item.categoria_id, item.categoria]
    );
  }
  const chaves = [item.codigo ? `ext:${item.codigo}` : null, `id:${item.id}`, chaveNome(item.nome)].filter(Boolean);
  for (const chave of chaves) {
    await client.query(
      `INSERT INTO integracao_itens (tenant_id, plataforma, chave, nome_externo, product_id) VALUES ($1, 'ifood', $2, $3, $4)
       ON CONFLICT (tenant_id, plataforma, chave) DO UPDATE SET product_id = EXCLUDED.product_id, nome_externo = EXCLUDED.nome_externo`,
      [integ.tenant_id, chave.slice(0, 200), item.nome, productId]
    );
  }
}

// escolhas: [{ item_id, acao: 'criar' | 'ligar' | 'ignorar', product_id? }]
async function importar(user, integ, tokenDa, escolhas) {
  if (!Array.isArray(escolhas) || escolhas.length === 0) throw new HttpError(400, 'escolha os itens para importar');
  if (escolhas.length > 1000) throw new HttpError(400, 'no máximo 1000 itens por vez');
  const token = await tokenDa(integ);
  const cats = await lerCardapio(token, integ);
  const porId = new Map(cats.flatMap((c) => c.itens).map((i) => [String(i.id), i]));
  const resultado = [];
  const cacheCat = new Map();
  // fotos antes da transacao (rede); falha na foto nao impede o produto
  const fotos = new Map();
  for (const e of escolhas) {
    const i = porId.get(String(e && e.item_id));
    if (e && e.acao === 'criar' && i && i.imagem && !fotos.has(i.id)) fotos.set(i.id, await api.baixarImagem(i.imagem));
  }
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const codigosUsados = new Set();
    for (const e of escolhas) {
      const i = porId.get(String(e && e.item_id));
      if (!i) { resultado.push({ item_id: e && e.item_id, ok: false, erro: 'item não está mais no cardápio do iFood' }); continue; }
      if (e.acao === 'ignorar') { resultado.push({ item_id: i.id, nome: i.nome, acao: 'ignorar', ok: true }); continue; }
      await client.query('SAVEPOINT item');
      try {
        if (i.codigo) {
          if (codigosUsados.has(i.codigo)) throw new HttpError(400, `código PDV ${i.codigo} repetido no iFood`);
          codigosUsados.add(i.codigo);
        }
        let productId;
        let categoriaGiro = null;
        if (e.acao === 'ligar') {
          if (!UUID.test(String(e.product_id || ''))) throw new HttpError(400, 'escolha o produto do GiroStock');
          const p = (await client.query(`SELECT id, categoria_id, codigo_ifood FROM products WHERE id = $1 AND tenant_id = $2 AND ativo`, [e.product_id, user.tenantId])).rows[0];
          if (!p) throw new HttpError(400, 'produto do GiroStock não encontrado');
          productId = p.id;
          categoriaGiro = p.categoria_id;
          // produto sem codigo do iFood: passa a usar o codigo PDV do item (se ninguem mais usa)
          if (i.codigo && !p.codigo_ifood) {
            const dup = (await client.query(`SELECT nome FROM products WHERE tenant_id = $1 AND id <> $2 AND (codigo_ifood = $3 OR (codigo_ifood IS NULL AND upper(codigo_interno) = $3)) LIMIT 1`, [user.tenantId, p.id, i.codigo])).rows[0];
            if (dup) throw new HttpError(409, `o código PDV ${i.codigo} já é usado por "${dup.nome}"`);
            await client.query(`UPDATE products SET codigo_ifood = $2 WHERE id = $1`, [p.id, i.codigo]);
          }
        } else if (e.acao === 'criar') {
          if (!(i.preco > 0.01)) throw new HttpError(400, 'item sem preço no iFood');
          if (i.codigo) {
            const dup = (await client.query(`SELECT nome FROM products WHERE tenant_id = $1 AND (codigo_ifood = $2 OR (codigo_ifood IS NULL AND upper(codigo_interno) = $2)) LIMIT 1`, [user.tenantId, i.codigo])).rows[0];
            if (dup) throw new HttpError(409, `já existe "${dup.nome}" com o código PDV ${i.codigo}: escolha "ligar"`);
          }
          categoriaGiro = await categoriaDoGiro(client, user.tenantId, i.categoria, cacheCat);
          const codigoInterno = await proximoCodigoInterno(client, user.tenantId);
          const barcode = await gerarCodigoBarrasInterno(client, user.tenantId);
          let imagemId = null;
          const foto = fotos.get(i.id);
          if (foto) {
            imagemId = (await client.query(`INSERT INTO lv_imagens (tenant_id, mime, dados, tamanho) VALUES ($1, $2, $3, $4) RETURNING id`, [user.tenantId, foto.mime, foto.dados, foto.dados.length])).rows[0].id;
          }
          const nome = String(i.nome).trim().slice(0, 200);
          productId = (await client.query(
            `INSERT INTO products (tenant_id, codigo_interno, nome, categoria_id, barcode, unidade, preco_custo, preco_venda, vende_ifood, codigo_ifood, descricao, imagem_id)
             VALUES ($1, $2, $3, $4, $5, 'UN', 0.01, $6, false, $7, $8, $9) RETURNING id`,
            [user.tenantId, codigoInterno, nome.length >= 3 ? nome : `${nome} (iFood)`, categoriaGiro, barcode, n2(i.preco), i.codigo || null, String(i.descricao || '').slice(0, 1000) || null, imagemId]
          )).rows[0].id;
          await logAudit(client, { tenantId: user.tenantId, usuarioId: user.id, acao: 'criar', recurso: 'products', recursoId: productId, detalhes: { origem: 'importar_cardapio_ifood', item_ifood: i.id } });
        } else {
          throw new HttpError(400, 'ação inválida');
        }
        await ligar(client, integ, i, productId, categoriaGiro);
        await client.query('RELEASE SAVEPOINT item');
        resultado.push({ item_id: i.id, nome: i.nome, acao: e.acao, ok: true, product_id: productId, foto: e.acao === 'criar' ? !!fotos.get(i.id) : undefined });
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT item');
        if (!(err instanceof HttpError)) throw err;
        resultado.push({ item_id: i.id, nome: i.nome, acao: e.acao, ok: false, erro: err.message });
      }
    }
    const ok = resultado.filter((r) => r.ok && r.acao !== 'ignorar');
    await logAudit(client, {
      tenantId: user.tenantId, usuarioId: user.id, acao: 'ifood_importar_cardapio', recurso: 'integracoes_delivery', recursoId: integ.id,
      detalhes: { criados: ok.filter((r) => r.acao === 'criar').length, ligados: ok.filter((r) => r.acao === 'ligar').length, erros: resultado.filter((r) => !r.ok).length },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return {
    criados: resultado.filter((r) => r.ok && r.acao === 'criar').length,
    ligados: resultado.filter((r) => r.ok && r.acao === 'ligar').length,
    ignorados: resultado.filter((r) => r.ok && r.acao === 'ignorar').length,
    erros: resultado.filter((r) => !r.ok).length,
    itens: resultado,
  };
}

// ---------------------------------------------------------------- adicionais (complementos)
// Os grupos de adicionais do iFood viram grupos de complementos do GiroStock: cada opcao vira um complemento com o
// mesmo preco e o codigo PDV do iFood (e o codigo que liga o adicional do pedido do iFood ao complemento: baixa o
// insumo/produto dele e permite pausar no iFood quando o insumo acaba). Opcao sem codigo PDV no iFood recebe um codigo
// do GiroStock (ADC-0001...), gravado tambem no iFood se a loja deixar marcado. Grupo usado em varios itens = um grupo
// so, ligado a todos os produtos do GiroStock ligados a esses itens.

// Le os adicionais de todos os itens do cardapio (um GET por item, de 5 em 5).
async function lerAdicionais(token, integ) {
  const cats = await lerCardapio(token, integ);
  const itens = cats.flatMap((c) => c.itens);
  const flats = new Map();
  let falhas = 0;
  for (let k = 0; k < itens.length; k += 5) {
    const lote = itens.slice(k, k + 5);
    const r = await Promise.all(lote.map((i) => api.itemCompleto(token, integ.merchant_id, i.id).catch(() => { falhas += 1; return null; })));
    lote.forEach((i, j) => { if (r[j]) flats.set(String(i.id), r[j]); });
  }
  const grupos = new Map();
  for (const i of itens) {
    for (const g of api.adicionaisDoItem(flats.get(String(i.id)))) {
      if (!grupos.has(g.id)) grupos.set(g.id, { ...g, itens: [] });
      grupos.get(g.id).itens.push({ item_id: String(i.id), nome: i.nome });
    }
  }
  return { itens, flats, grupos, falhas };
}

async function complementosDoGiro(tenantId) {
  return (await db().query(
    `SELECT c.id, c.nome, c.codigo, c.grupo_id, g.nome AS grupo_nome, c.ingredient_id, c.product_id FROM complementos c
     JOIN grupos_complementos g ON g.id = c.grupo_id WHERE c.tenant_id = $1`, [tenantId]
  )).rows;
}

async function itensLigados(integId) {
  return new Map((await db().query(
    `SELECT ic.item_id::text AS item_id, ic.product_id, p.nome FROM ifood_cardapio ic JOIN products p ON p.id = ic.product_id
     WHERE ic.integracao_id = $1 AND ic.enviado_em IS NOT NULL AND p.ativo`, [integId]
  )).rows.map((r) => [r.item_id, r]));
}

async function previaAdicionais(user, integ, tokenDa) {
  const token = await tokenDa(integ);
  const { grupos, falhas, itens } = await lerAdicionais(token, integ);
  const comps = await complementosDoGiro(integ.tenant_id);
  const porCodigo = new Map(comps.filter((c) => c.codigo).map((c) => [c.codigo.toUpperCase(), c]));
  const gruposGiro = (await db().query(`SELECT id, nome, minimo, maximo, ativo FROM grupos_complementos WHERE tenant_id = $1 ORDER BY nome`, [integ.tenant_id])).rows;
  const giroPorNome = new Map(gruposGiro.map((g) => [normal(g.nome), g]));
  const ligados = await itensLigados(integ.id);
  const lista = [...grupos.values()].map((g) => {
    const opcoes = g.opcoes.map((o) => {
      const ja = o.codigo ? porCodigo.get(o.codigo) : null;
      return { ...o, ja_ligado: ja ? { id: ja.id, nome: ja.nome, grupo: ja.grupo_nome, tem_baixa: !!(ja.ingredient_id || ja.product_id) } : null, pausado_no_ifood: o.status === 'UNAVAILABLE' };
    });
    const todasLigadas = opcoes.every((o) => o.ja_ligado);
    const mesmoNome = giroPorNome.get(normal(g.nome));
    const grupoDasLigadas = todasLigadas ? comps.find((c) => c.id === opcoes[0].ja_ligado.id).grupo_id : null;
    return {
      grupo_ifood_id: g.id, nome: g.nome, minimo: g.minimo, maximo: Math.max(g.maximo, g.minimo, 1), opcoes,
      itens: g.itens.map((i) => ({ ...i, produto: ligados.get(i.item_id) ? { id: ligados.get(i.item_id).product_id, nome: ligados.get(i.item_id).nome } : null })),
      situacao: todasLigadas ? 'ja_ligado' : mesmoNome ? 'parecido' : 'novo',
      sugestao: todasLigadas ? 'ignorar' : mesmoNome ? 'ligar' : 'criar',
      grupo_giro: todasLigadas ? { id: grupoDasLigadas, nome: (gruposGiro.find((x) => x.id === grupoDasLigadas) || {}).nome } : mesmoNome ? { id: mesmoNome.id, nome: mesmoNome.nome } : null,
    };
  });
  const lanchonete = !!(user.modulos && user.modulos.lanchonete);
  return {
    grupos: lista,
    itens_lidos: itens.length,
    itens_com_falha: falhas,
    itens_sem_produto: lista.flatMap((g) => g.itens).filter((i) => !i.produto).map((i) => i.nome).filter((v, k, a) => a.indexOf(v) === k),
    grupos_giro: gruposGiro.map((g) => ({ id: g.id, nome: g.nome })),
    lanchonete,
    insumos: lanchonete ? (await db().query(`SELECT id, nome, unidade FROM ingredients WHERE tenant_id = $1 AND ativo ORDER BY nome`, [integ.tenant_id])).rows : [],
    produtos: (await db().query(
      `SELECT p.id, p.nome FROM products p WHERE p.tenant_id = $1 AND p.ativo AND NOT EXISTS (SELECT 1 FROM combo_itens ci WHERE ci.combo_id = p.id) ORDER BY p.nome`, [integ.tenant_id]
    )).rows,
  };
}

async function proximoCodigoAdicional(client, tenantId) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('complementos:' || $1::text))`, [tenantId]);
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(substring(codigo FROM '^ADC-([0-9]+)$')::int), 0) + 1 AS proximo FROM complementos WHERE tenant_id = $1`, [tenantId]
  );
  return `ADC-${String(rows[0].proximo).padStart(4, '0')}`;
}

// Baixa escolhida para a opcao: insumo (com quantidade), produto (com quantidade) ou nada.
async function baixaDaOpcao(client, user, e) {
  if (e && e.ingredient_id) {
    if (!(user.modulos && user.modulos.lanchonete)) throw new HttpError(403, 'adicional que baixa insumo precisa do módulo Lanchonete e cozinha');
    if (!UUID.test(String(e.ingredient_id))) throw new HttpError(400, 'insumo inválido');
    const ins = (await client.query(`SELECT id, nome FROM ingredients WHERE id = $1 AND tenant_id = $2 AND ativo`, [e.ingredient_id, user.tenantId])).rows[0];
    if (!ins) throw new HttpError(400, 'insumo não encontrado');
    const q = Number(e.quantidade_insumo);
    if (!(q > 0) || q > 100000) throw new HttpError(400, `informe quanto de ${ins.nome} o adicional usa`);
    return { ingredientId: ins.id, qIns: Number(q.toFixed(3)), productId: null, qProd: null };
  }
  if (e && e.product_id) {
    if (!UUID.test(String(e.product_id))) throw new HttpError(400, 'produto inválido');
    const p = (await client.query(`SELECT id FROM products WHERE id = $1 AND tenant_id = $2 AND ativo`, [e.product_id, user.tenantId])).rows[0];
    if (!p) throw new HttpError(400, 'produto não encontrado');
    if ((await client.query(`SELECT 1 FROM combo_itens WHERE combo_id = $1 LIMIT 1`, [p.id])).rows.length) throw new HttpError(400, 'um combo não pode ser adicional');
    const q = Number(e.quantidade_produto || 1);
    if (!(q > 0) || q > 1000) throw new HttpError(400, 'quantidade do produto inválida');
    return { ingredientId: null, qIns: null, productId: p.id, qProd: Number(q.toFixed(3)) };
  }
  return { ingredientId: null, qIns: null, productId: null, qProd: null };
}

// corpo: { grupos: [{ grupo_ifood_id, acao: 'criar'|'ligar'|'ignorar', grupo_id?, opcoes: { [option_id]: { ignorar?, ingredient_id?, quantidade_insumo?, product_id?, quantidade_produto? } } }],
//          codigos_no_ifood: true|false }
async function importarAdicionais(user, integ, tokenDa, corpo) {
  const escolhas = Array.isArray(corpo && corpo.grupos) ? corpo.grupos : [];
  if (escolhas.length === 0) throw new HttpError(400, 'escolha os grupos de adicionais para importar');
  if (escolhas.length > 300) throw new HttpError(400, 'no máximo 300 grupos por vez');
  const gravarCodigos = corpo.codigos_no_ifood !== false;
  const token = await tokenDa(integ);
  const { grupos, flats } = await lerAdicionais(token, integ);
  const ligados = await itensLigados(integ.id);
  const resultado = [];
  const codigosParaIfood = new Map(); // option_id -> codigo (opcoes sem codigo PDV no iFood)
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    for (const e of escolhas) {
      const g = grupos.get(String(e && e.grupo_ifood_id));
      if (!g) { resultado.push({ grupo_ifood_id: e && e.grupo_ifood_id, ok: false, erro: 'grupo não está mais no cardápio do iFood' }); continue; }
      if (e.acao === 'ignorar') { resultado.push({ grupo_ifood_id: g.id, nome: g.nome, acao: 'ignorar', ok: true }); continue; }
      await client.query('SAVEPOINT grupo');
      try {
        let grupoId;
        if (e.acao === 'criar') {
          const dup = (await client.query(`SELECT id FROM grupos_complementos WHERE tenant_id = $1 AND lower(nome) = lower($2)`, [user.tenantId, g.nome])).rows[0];
          if (dup) throw new HttpError(409, `já existe o grupo "${g.nome}" no GiroStock: escolha "Juntar ao grupo"`);
          const maximo = Math.max(g.maximo, g.minimo, 1);
          grupoId = (await client.query(`INSERT INTO grupos_complementos (tenant_id, nome, minimo, maximo) VALUES ($1, $2, $3, $4) RETURNING id`, [user.tenantId, g.nome, g.minimo, maximo])).rows[0].id;
          await logAudit(client, { tenantId: user.tenantId, usuarioId: user.id, acao: 'criar_grupo_complementos', recurso: 'grupos_complementos', recursoId: grupoId, detalhes: { nome: g.nome, origem: 'importar_ifood' } });
        } else if (e.acao === 'ligar') {
          if (!UUID.test(String(e.grupo_id || ''))) throw new HttpError(400, 'escolha o grupo do GiroStock');
          const alvo = (await client.query(`SELECT id FROM grupos_complementos WHERE id = $1 AND tenant_id = $2`, [e.grupo_id, user.tenantId])).rows[0];
          if (!alvo) throw new HttpError(400, 'grupo do GiroStock não encontrado');
          grupoId = alvo.id;
        } else {
          throw new HttpError(400, 'ação inválida');
        }
        const doGrupo = (await client.query(`SELECT id, nome, codigo, ingredient_id, product_id FROM complementos WHERE grupo_id = $1`, [grupoId])).rows;
        const escOp = (e.opcoes && typeof e.opcoes === 'object') ? e.opcoes : {};
        let criadas = 0; let atualizadas = 0; const avisos = [];
        for (const [k, o] of g.opcoes.entries()) {
          const eo = escOp[o.id] || {};
          if (eo.ignorar) continue;
          const baixa = await baixaDaOpcao(client, user, eo);
          const temBaixa = !!(baixa.ingredientId || baixa.productId);
          const ativo = o.status !== 'UNAVAILABLE';
          // mesmo complemento: pelo codigo PDV ou, no grupo escolhido, pelo nome
          const deOutro = o.codigo ? (await client.query(`SELECT c.id, c.grupo_id, g.nome AS grupo FROM complementos c JOIN grupos_complementos g ON g.id = c.grupo_id WHERE c.tenant_id = $1 AND c.codigo = $2`, [user.tenantId, o.codigo])).rows[0] : null;
          const mesmo = (deOutro && deOutro.grupo_id === grupoId ? doGrupo.find((c) => c.id === deOutro.id) : null) || doGrupo.find((c) => normal(c.nome) === normal(o.nome) && (!o.codigo || !c.codigo || c.codigo === o.codigo));
          if (deOutro && deOutro.grupo_id !== grupoId) { avisos.push(`${o.nome}: o código ${o.codigo} já é de um adicional do grupo "${deOutro.grupo}"`); continue; }
          if (mesmo) {
            let codigo = mesmo.codigo || o.codigo;
            if (!codigo && gravarCodigos) codigo = await proximoCodigoAdicional(client, user.tenantId);
            if (codigo && !o.codigo) codigosParaIfood.set(o.id, codigo);
            await client.query(
              `UPDATE complementos SET codigo = COALESCE(codigo, $2), preco = $3,
                 ingredient_id = CASE WHEN $4 THEN $5::uuid ELSE ingredient_id END, quantidade_insumo = CASE WHEN $4 THEN $6::numeric ELSE quantidade_insumo END,
                 product_id = CASE WHEN $4 THEN $7::uuid ELSE product_id END, quantidade_produto = CASE WHEN $4 THEN $8::numeric ELSE quantidade_produto END
               WHERE id = $1`,
              [mesmo.id, codigo || null, o.preco, temBaixa, baixa.ingredientId, baixa.qIns, baixa.productId, baixa.qProd]
            );
            atualizadas += 1;
          } else {
            let codigo = o.codigo;
            if (!codigo && gravarCodigos) { codigo = await proximoCodigoAdicional(client, user.tenantId); codigosParaIfood.set(o.id, codigo); }
            await client.query(
              `INSERT INTO complementos (tenant_id, grupo_id, nome, preco, codigo, ingredient_id, quantidade_insumo, product_id, quantidade_produto, ordem, ativo)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
              [user.tenantId, grupoId, o.nome, o.preco, codigo || null, baixa.ingredientId, baixa.qIns, baixa.productId, baixa.qProd, k, ativo]
            );
            criadas += 1;
          }
        }
        // o grupo passa a ser oferecido nos produtos ligados aos itens do iFood que tem este grupo
        let produtos = 0;
        for (const it of g.itens) {
          const lig = ligados.get(it.item_id);
          if (!lig) continue;
          const ordem = (await client.query(`SELECT COALESCE(MAX(ordem), -1) + 1 AS o FROM produto_grupos WHERE product_id = $1`, [lig.product_id])).rows[0].o;
          const r = await client.query(
            `INSERT INTO produto_grupos (tenant_id, product_id, grupo_id, ordem) VALUES ($1, $2, $3, $4) ON CONFLICT (product_id, grupo_id) DO NOTHING`,
            [user.tenantId, lig.product_id, grupoId, ordem]
          );
          produtos += r.rowCount;
        }
        await client.query('RELEASE SAVEPOINT grupo');
        resultado.push({ grupo_ifood_id: g.id, nome: g.nome, acao: e.acao, ok: true, grupo_id: grupoId, criadas, atualizadas, produtos, avisos });
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT grupo');
        if (!(err instanceof HttpError)) throw err;
        resultado.push({ grupo_ifood_id: g.id, nome: g.nome, acao: e.acao, ok: false, erro: err.message });
      }
    }
    await logAudit(client, {
      tenantId: user.tenantId, usuarioId: user.id, acao: 'ifood_importar_adicionais', recurso: 'integracoes_delivery', recursoId: integ.id,
      detalhes: { grupos: resultado.filter((r) => r.ok && r.acao !== 'ignorar').length, erros: resultado.filter((r) => !r.ok).length, codigos_novos: codigosParaIfood.size },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Codigos novos vao para o iFood: o item e regravado como esta, so com o codigo PDV nas opcoes que nao tinham.
  const codigosFalharam = [];
  let itensAtualizados = 0;
  if (gravarCodigos && codigosParaIfood.size) {
    for (const [itemId, flat] of flats) {
      const opcoes = Array.isArray(flat.options) ? flat.options : [];
      if (!opcoes.some((o) => codigosParaIfood.has(String(o.id)) && !o.externalCode)) continue;
      const novo = JSON.parse(JSON.stringify(flat));
      const prodPorId = new Map((novo.products || []).map((x) => [x.id, x]));
      for (const o of novo.options) {
        const c = codigosParaIfood.get(String(o.id));
        if (!c || o.externalCode) continue;
        o.externalCode = c;
        const pr = prodPorId.get(o.productId);
        if (pr && !pr.externalCode) pr.externalCode = c;
      }
      try {
        await api.salvarItem(token, integ.merchant_id, novo);
        itensAtualizados += 1;
      } catch (err) {
        const nome = ((novo.products || []).find((x) => x.id === (novo.item && novo.item.productId)) || {}).name || itemId;
        codigosFalharam.push(`${nome}: ${String(err.message || err).slice(0, 120)}`);
      }
    }
  }
  const ok = resultado.filter((r) => r.ok && r.acao !== 'ignorar');
  return {
    grupos: ok.length,
    adicionais: ok.reduce((s, r) => s + r.criadas + r.atualizadas, 0),
    produtos_ligados: ok.reduce((s, r) => s + r.produtos, 0),
    erros: resultado.filter((r) => !r.ok).length,
    codigos_novos: codigosParaIfood.size,
    itens_ifood_atualizados: itensAtualizados,
    codigos_falharam: codigosFalharam,
    itens: resultado,
  };
}

module.exports = { previa, importar, previaAdicionais, importarAdicionais };
