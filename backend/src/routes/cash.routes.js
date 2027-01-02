const express = require('express');
const pool = require('../db/pool');
const { requireArea } = require('../middleware/permissions');
const { logAudit } = require('../utils/audit');
const { getOwned } = require('../utils/tenant');
const { assertLocationAccess } = require('../utils/access');
const { HttpError } = require('../utils/http');
const { configEfetiva } = require('../utils/cupom');
const autorizacao = require('../services/autorizacaoCancelamento');

const router = express.Router();

// Terminal da empresa e do local do usuario (usuario vinculado a um local so opera os caixas dele).
async function getTerminalDoUsuario(db, terminalId, user) {
  const terminal = await getOwned(db, 'terminals', terminalId, user.tenantId, { columns: 'id, location_id, ativo' });
  assertLocationAccess(user, terminal.location_id, 'operar o caixa deste terminal');
  return terminal;
}

// Sessao de caixa aberta da empresa, travada, conferindo o acesso ao local do terminal.
async function getSessaoAbertaDoUsuario(client, sessionId, user) {
  const { rows } = await client.query(
    `SELECT cs.id, t.location_id FROM cash_sessions cs
     JOIN cash_registers cr ON cr.id = cs.cash_register_id
     JOIN terminals t ON t.id = cr.terminal_id
     WHERE cs.id = $1 AND cs.tenant_id = $2 AND cs.fechado_em IS NULL
     FOR UPDATE OF cs`,
    [sessionId, user.tenantId]
  );
  if (rows.length === 0) throw new HttpError(404, 'sessão de caixa aberta não encontrada');
  assertLocationAccess(user, rows[0].location_id, 'operar o caixa deste terminal');
  return rows[0];
}

async function computeSaldoDisponivel(client, tenantId, sessionId) {
  const session = await client.query(
    `SELECT valor_inicial FROM cash_sessions WHERE id = $1 AND tenant_id = $2`,
    [sessionId, tenantId]
  );
  if (session.rows.length === 0) return null;

  const vendasDinheiro = await client.query(
    `SELECT COALESCE(SUM(vp.valor), 0) AS total FROM sales s JOIN v_sale_pagamentos vp ON vp.sale_id = s.id
     WHERE s.cash_session_id = $1 AND s.tenant_id = $2 AND vp.forma = 'dinheiro' AND vp.entra_no_caixa AND s.status = 'concluida'`,
    [sessionId, tenantId]
  );
  const movimentos = await client.query(
    `SELECT tipo, COALESCE(SUM(valor), 0) AS total FROM cash_movements
     WHERE cash_session_id = $1 AND tenant_id = $2 GROUP BY tipo`,
    [sessionId, tenantId]
  );
  let sangrias = 0;
  let suprimentos = 0;
  for (const row of movimentos.rows) {
    if (row.tipo === 'sangria') sangrias = Number(row.total);
    if (row.tipo === 'suprimento') suprimentos = Number(row.total);
  }

  const inicial = Number(session.rows[0].valor_inicial);
  const dinheiro = Number(vendasDinheiro.rows[0].total);
  return inicial + dinheiro + suprimentos - sangrias;
}

// Resumo de uma sessao de caixa para a conferencia do fechamento e o ticket impresso:
// vendas aprovadas/canceladas, total por forma de pagamento (para bater com a maquininha) e a conta do dinheiro.
async function resumoDoCaixa(db, tenantId, sessionId) {
  const { rows } = await db.query(
    `SELECT cs.id, cs.aberto_em, cs.fechado_em, cs.valor_inicial,
            cs.valor_esperado_fechamento, cs.valor_informado_fechamento, cs.diferenca,
            t.nome AS terminal_nome, l.id AS location_id, l.nome AS location_nome, l.cupom_config, te.nome AS empresa_nome,
            u.nome AS aberto_por,
            (SELECT uf.nome FROM audit_logs a JOIN users uf ON uf.id = a.usuario_id
              WHERE a.tenant_id = cs.tenant_id AND a.recurso = 'cash_sessions' AND a.recurso_id = cs.id AND a.acao = 'fechar_caixa'
              ORDER BY a.criado_em DESC LIMIT 1) AS fechado_por,
            (SELECT COUNT(*) FROM sales s WHERE s.cash_session_id = cs.id AND s.status = 'concluida')::int AS aprovadas,
            (SELECT COUNT(*) FROM sales s WHERE s.cash_session_id = cs.id AND s.status = 'cancelada')::int AS canceladas,
            (SELECT COALESCE(SUM(s.total), 0) FROM sales s WHERE s.cash_session_id = cs.id AND s.status = 'concluida') AS total_vendido,
            COALESCE(v.dinheiro, 0) AS dinheiro, COALESCE(v.dinheiro_garcom, 0) AS dinheiro_garcom,
            COALESCE(v.debito, 0) AS cartao_debito, COALESCE(v.credito, 0) AS cartao_credito,
            COALESCE(v.pix, 0) AS pix, COALESCE(v.voucher, 0) AS voucher, COALESCE(v.outras, 0) AS outras_formas,
            COALESCE(m.sangrias, 0) AS sangrias, COALESCE(m.suprimentos, 0) AS suprimentos
     FROM cash_sessions cs
     JOIN cash_registers cr ON cr.id = cs.cash_register_id
     JOIN terminals t ON t.id = cr.terminal_id
     JOIN locations l ON l.id = t.location_id
     JOIN tenants te ON te.id = cs.tenant_id
     JOIN users u ON u.id = cs.usuario_abertura_id
     LEFT JOIN LATERAL (
       SELECT SUM(vp.valor) FILTER (WHERE vp.forma = 'dinheiro') AS dinheiro,
              SUM(vp.valor) FILTER (WHERE vp.forma = 'dinheiro' AND NOT vp.entra_no_caixa) AS dinheiro_garcom,
              SUM(vp.valor) FILTER (WHERE vp.forma = 'cartao_debito') AS debito,
              SUM(vp.valor) FILTER (WHERE vp.forma = 'cartao_credito') AS credito,
              SUM(vp.valor) FILTER (WHERE vp.forma = 'pix') AS pix,
              SUM(vp.valor) FILTER (WHERE vp.forma = 'voucher') AS voucher,
              SUM(vp.valor) FILTER (WHERE vp.forma NOT IN ('dinheiro', 'cartao_debito', 'cartao_credito', 'pix', 'voucher')) AS outras
       FROM sales s JOIN v_sale_pagamentos vp ON vp.sale_id = s.id WHERE s.cash_session_id = cs.id AND s.status = 'concluida'
     ) v ON true
     LEFT JOIN LATERAL (
       SELECT SUM(valor) FILTER (WHERE tipo = 'sangria') AS sangrias,
              SUM(valor) FILTER (WHERE tipo = 'suprimento') AS suprimentos
       FROM cash_movements WHERE cash_session_id = cs.id
     ) m ON true
     WHERE cs.id = $1 AND cs.tenant_id = $2`,
    [sessionId, tenantId]
  );
  if (rows.length === 0) throw new HttpError(404, 'sessão de caixa não encontrada');
  const r = rows[0];
  const largura = configEfetiva(r.cupom_config).cliente.largura_mm;
  delete r.cupom_config;
  return { ...r, largura_mm: largura };
}

router.get('/cash-sessions/:id/resumo', async (req, res) => {
  const areas = (req.user && req.user.areas) || {};
  if (!areas.Vendas && !areas.Relatorios) return res.status(403).json({ erro: 'Seu usuário não tem acesso ao resumo do caixa' });
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ erro: 'sessão de caixa não encontrada' });
  const resumo = await resumoDoCaixa(pool, req.user.tenantId, req.params.id);
  assertLocationAccess(req.user, resumo.location_id, 'ver este caixa');
  res.json(resumo);
});

router.get('/cash-sessions/current', requireArea('Vendas'), async (req, res) => {
  const { terminal_id } = req.query;
  if (!terminal_id) return res.status(400).json({ erro: 'terminal_id é obrigatório' });
  await getTerminalDoUsuario(pool, terminal_id, req.user);

  const register = await pool.query(
    `SELECT id FROM cash_registers WHERE terminal_id = $1 AND tenant_id = $2`,
    [terminal_id, req.user.tenantId]
  );
  if (register.rows.length === 0) return res.status(404).json({ erro: 'caixa não configurado para este terminal' });

  const { rows } = await pool.query(
    `SELECT id, cash_register_id, valor_inicial, aberto_em
     FROM cash_sessions WHERE cash_register_id = $1 AND tenant_id = $2 AND fechado_em IS NULL`,
    [register.rows[0].id, req.user.tenantId]
  );
  res.json(rows[0] || null);
});

router.post('/cash-sessions', requireArea('Vendas'), async (req, res) => {
  const { terminal_id, valor_inicial } = req.body || {};
  const valor = Number(valor_inicial);
  if (!terminal_id || !(valor >= 0)) {
    return res.status(400).json({ erro: 'terminal_id e valor_inicial (>=0) são obrigatórios' });
  }

  const terminal = await getTerminalDoUsuario(pool, terminal_id, req.user);
  if (!terminal.ativo) throw new HttpError(400, 'terminal inativo');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const register = await client.query(
      `SELECT id FROM cash_registers WHERE terminal_id = $1 AND tenant_id = $2`,
      [terminal_id, req.user.tenantId]
    );
    if (register.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ erro: 'caixa não configurado para este terminal' });
    }

    const existing = await client.query(
      `SELECT id FROM cash_sessions WHERE cash_register_id = $1 AND tenant_id = $2 AND fechado_em IS NULL`,
      [register.rows[0].id, req.user.tenantId]
    );
    if (existing.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ erro: 'já existe uma sessão de caixa aberta para este terminal' });
    }

    // Novo turno: se nao ha nenhum outro caixa aberto nesta loja, o numero do pedido recomeca do 1.
    const outros = await client.query(
      `SELECT 1 FROM cash_sessions cs JOIN cash_registers cr ON cr.id = cs.cash_register_id JOIN terminals t ON t.id = cr.terminal_id
       WHERE t.location_id = $1 AND cs.tenant_id = $2 AND cs.fechado_em IS NULL LIMIT 1`,
      [terminal.location_id, req.user.tenantId]
    );
    if (outros.rows.length === 0) {
      await client.query(
        `INSERT INTO location_order_counters (location_id, tenant_id, ultimo) VALUES ($1, $2, 0)
         ON CONFLICT (location_id) DO UPDATE SET ultimo = 0`,
        [terminal.location_id, req.user.tenantId]
      );
    }

    const { rows } = await client.query(
      `INSERT INTO cash_sessions (tenant_id, cash_register_id, usuario_abertura_id, valor_inicial)
       VALUES ($1, $2, $3, $4)
       RETURNING id, cash_register_id, valor_inicial, aberto_em`,
      [req.user.tenantId, register.rows[0].id, req.user.id, valor]
    );

    await logAudit(client, {
      tenantId: req.user.tenantId,
      usuarioId: req.user.id,
      acao: 'abrir_caixa',
      recurso: 'cash_sessions',
      recursoId: rows[0].id,
      detalhes: { valor_inicial: valor },
    });

    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

router.post('/cash-sessions/:id/movements', requireArea('Vendas'), requireArea('SangriaSuprimento'), async (req, res) => {
  const { tipo, valor, motivo } = req.body || {};
  const val = Number(valor);
  if (!['sangria', 'suprimento'].includes(tipo) || !(val > 0) || !motivo) {
    return res.status(400).json({ erro: 'tipo (sangria/suprimento), valor (>0) e motivo são obrigatórios' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await getSessaoAbertaDoUsuario(client, req.params.id, req.user);

    if (tipo === 'sangria') {
      const saldoDisponivel = await computeSaldoDisponivel(client, req.user.tenantId, req.params.id);
      if (saldoDisponivel < val) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          erro: `sangria maior que o saldo disponível em caixa (disponível: ${saldoDisponivel.toFixed(2)})`,
        });
      }
    }

    const { rows } = await client.query(
      `INSERT INTO cash_movements (tenant_id, cash_session_id, tipo, valor, motivo, usuario_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, tipo, valor, motivo, criado_em`,
      [req.user.tenantId, req.params.id, tipo, val, motivo, req.user.id]
    );

    await logAudit(client, {
      tenantId: req.user.tenantId,
      usuarioId: req.user.id,
      acao: tipo,
      recurso: 'cash_movements',
      recursoId: rows[0].id,
      detalhes: { valor: val },
    });

    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// Administradores que podem autorizar o fechamento no PDV de quem esta vendendo.
router.get('/cash-sessions/:id/autorizadores', requireArea('Vendas'), async (req, res) => {
  res.json(await autorizacao.administradores(pool, req.user.tenantId));
});

// Fechar o caixa: quem tem a permissao; os outros precisam da senha de um administrador no proprio PDV.
router.post('/cash-sessions/:id/close', requireArea('Vendas'), async (req, res) => {
  const { valor_informado } = req.body || {};
  const informado = Number(valor_informado);
  if (!(informado >= 0)) return res.status(400).json({ erro: 'valor_informado (>=0) é obrigatório' });

  const autorizador = req.user.areas.FecharCaixa ? null : await autorizacao.verificarAdministrador(pool, {
    tenantId: req.user.tenantId, solicitanteId: req.user.id, autorizacao: (req.body || {}).autorizacao,
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await getSessaoAbertaDoUsuario(client, req.params.id, req.user);

    const esperado = await computeSaldoDisponivel(client, req.user.tenantId, req.params.id);
    const diferenca = informado - esperado;

    const { rows } = await client.query(
      `UPDATE cash_sessions
       SET fechado_em = now(), valor_informado_fechamento = $1, valor_esperado_fechamento = $2, diferenca = $3
       WHERE id = $4
       RETURNING id, fechado_em, valor_esperado_fechamento, valor_informado_fechamento, diferenca`,
      [informado, esperado, diferenca, req.params.id]
    );

    await logAudit(client, {
      tenantId: req.user.tenantId,
      usuarioId: autorizador ? autorizador.id : req.user.id,
      acao: 'fechar_caixa',
      recurso: 'cash_sessions',
      recursoId: req.params.id,
      detalhes: { esperado, informado, diferenca, ...(autorizador ? { no_pdv_de: req.user.id } : {}) },
    });

    await client.query('COMMIT');
    const resumo = await resumoDoCaixa(pool, req.user.tenantId, req.params.id);
    res.json({ ...rows[0], resumo });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

module.exports = router;
