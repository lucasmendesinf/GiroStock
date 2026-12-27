// Importar o cardapio que ja esta montado no iFood para o GiroStock. Para cada item do iFood a loja escolhe:
// criar o produto no GiroStock (nome, categoria, preco, descricao, foto e codigo PDV), ligar a um produto que ja existe
// ou ignorar. O item fica LIGADO: os pedidos entram sozinhos e "Enviar cardapio" / precos / disponibilidade passam a
// atualizar o MESMO item no iFood (sem criar outro).
// Os produtos criados entram com "Vender no iFood" desligado: sem ficha tecnica ou estoque, o GiroStock pausaria o
// lanche no iFood por falta de estoque. A loja liga quando o produto estiver pronto (ficha ou estoque).
// O custo entra provisorio (R$ 0,01: o cadastro exige custo > 0): a loja preenche o custo ou a ficha tecnica.
// Complementos (adicionais) ficam para uma segunda etapa.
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

module.exports = { previa, importar };
