// Avisos de pedido novo (cartao lateral + som em qualquer tela): pedidos que chegaram sozinhos e ainda nao foram aceitos.
// - iFood, 99Food e cardapio digital da loja virtual -> tela Pedidos (area Pedidos);
// - loja online (lv_fluxo 'ecommerce') -> Loja virtual > Pedidos do site (area LojaVirtual).
// Pedido pago no site so avisa depois do pagamento aprovado. Consulta leve, feita a cada ~10 s pelo navegador.
const express = require('express');
const pool = require('../db/pool');
const { filtroLocais } = require('../utils/access');
const { HttpError } = require('../utils/http');

const router = express.Router();

router.get('/avisos/pedidos', async (req, res) => {
  const a = req.user.areas || {};
  const verPedidos = !!a.Pedidos;
  const verSite = !!a.LojaVirtual;
  if (!verPedidos && !verSite) return res.json({ pedidos: [] });
  const params = [req.user.tenantId];
  let where = `o.tenant_id = $1 AND o.status = 'novo' AND o.criado_em > now() - interval '12 hours'
    AND (o.origem <> 'loja_virtual' OR o.pagamento_online IS NULL OR o.pagamento_status = 'aprovado')`;
  const tipos = [];
  if (verPedidos) tipos.push(`(o.lv_fluxo IS DISTINCT FROM 'ecommerce' AND o.origem IN ('ifood', '99food', 'loja_virtual'))`);
  if (verSite) tipos.push(`o.lv_fluxo = 'ecommerce'`);
  where += ` AND (${tipos.join(' OR ')})`;
  const locais = filtroLocais(req.user, null);
  if (locais) {
    params.push(locais);
    where += ` AND o.location_id = ANY($${params.length}::uuid[])`;
  }
  const { rows } = await pool.query(
    `SELECT o.id, o.numero, o.origem, o.codigo_externo, o.cliente_nome, o.tipo, o.criado_em, l.nome AS location_nome,
            (o.lv_fluxo IS NOT DISTINCT FROM 'ecommerce') AS do_site,
            EXISTS (SELECT 1 FROM pedidos_externos pe WHERE pe.order_id = o.id AND pe.confirmado) AS aceito,
            COALESCE(SUM(oi.subtotal), 0) + o.taxa_entrega - o.desconto AS total, COALESCE(SUM(oi.quantidade), 0) AS itens
     FROM orders o JOIN locations l ON l.id = o.location_id LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE ${where} GROUP BY o.id, l.nome ORDER BY o.criado_em LIMIT 30`,
    params
  );
  const lista = rows.map((r) => ({ ...r, total: Number(r.total), itens: Number(r.itens) }));
  // iFood/99Food com item sem vinculo (ou erro ao importar): ainda NAO virou pedido e a plataforma cancela se ninguem aceitar.
  // Entra no aviso (com som) como pendencia, para vincular na hora.
  if (verPedidos) {
    const pp = [req.user.tenantId];
    let filtro = '';
    if (locais) { pp.push(locais); filtro = ` AND pe.location_id = ANY($2::uuid[])`; }
    const pend = await pool.query(
      `SELECT pe.id, pe.location_id, pe.plataforma, pe.codigo_externo, pe.situacao, pe.payload, pe.criado_em, l.nome AS location_nome
       FROM pedidos_externos pe JOIN locations l ON l.id = pe.location_id
       WHERE pe.tenant_id = $1 AND pe.situacao IN ('aguardando_vinculo', 'erro') AND COALESCE(pe.status_externo, '') <> 'CANCELLED'
         AND pe.criado_em > now() - interval '12 hours'${filtro}
       ORDER BY pe.criado_em LIMIT 30`, pp
    );
    const comum = require('../integracoes/comum');
    for (const r of pend.rows) {
      let dados = { itens: [], cliente_nome: '', tipo: '' };
      try { dados = comum.plataforma(r.plataforma).mapear(r.payload); } catch { /* payload estranho: aviso sem detalhes */ }
      lista.push({
        id: `pend-${r.id}`, pendencia_id: r.id, location_id: r.location_id, pendencia: r.situacao === 'erro' ? 'erro' : 'vinculo', origem: r.plataforma, numero: null,
        codigo_externo: r.codigo_externo, cliente_nome: dados.cliente_nome || '', tipo: dados.tipo || '', criado_em: r.criado_em, location_nome: r.location_nome,
        do_site: false, aceito: false, total: Number(dados.itens.reduce((t, i) => t + i.preco_unitario * i.quantidade, 0).toFixed(2)),
        itens: dados.itens.reduce((t, i) => t + Number(i.quantidade), 0),
      });
    }
    lista.sort((a, b) => new Date(a.criado_em) - new Date(b.criado_em));
  }
  res.json({ pedidos: lista });
});

// ---- Novidades do sistema: qual o administrador ja leu (o conteudo fica no front) ----
// Novidades: cada usuario guarda a ultima que leu (a tela decide o que ele pode ver). Suporte e Master nao.
function soAdministrador(req) {
  if (req.user.master || req.user.suporte || req.user.suporteTeste || !req.user.tenantId) throw new HttpError(403, 'só os usuários da empresa');
}
router.get('/novidades/vista', async (req, res) => {
  soAdministrador(req);
  const { rows } = await pool.query(`SELECT novidade_vista FROM users WHERE id = $1 AND tenant_id = $2`, [req.user.id, req.user.tenantId]);
  res.json({ vista: rows[0] ? rows[0].novidade_vista : null });
});
router.post('/novidades/vista', async (req, res) => {
  soAdministrador(req);
  const id = String((req.body || {}).id || '').trim();
  if (!id || id.length > 40) throw new HttpError(400, 'novidade inválida');
  await pool.query(`UPDATE users SET novidade_vista = $3 WHERE id = $1 AND tenant_id = $2`, [req.user.id, req.user.tenantId, id]);
  res.status(204).end();
});

module.exports = router;
