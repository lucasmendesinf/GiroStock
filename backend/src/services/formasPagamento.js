// Formas de pagamento da empresa (Configuracoes -> Formas de pagamento): nome, taxa (% + R$ fixo por venda), prazo, ativa.
// As 4 de sempre (Dinheiro, Pix, Credito, Debito) sao criadas sozinhas na primeira vez, ativas e com o comportamento de hoje
// (o codigo gravado na venda continua o mesmo; o Pix continua com ou sem integracao). Taxa inicial: a do Financeiro, se a
// empresa ja tinha preenchido; senao zero (nada muda ate a empresa preencher).
// A taxa de cada pagamento e calculada e GRAVADA na venda (sale_payments), entao mudar a taxa depois nao altera o passado.
const { HttpError } = require('../utils/http');
const { isUuid } = require('../utils/tenant');

const NATIVAS = [
  { tipo: 'dinheiro', nome: 'Dinheiro', ordem: 1 },
  { tipo: 'pix', nome: 'Pix', ordem: 2 },
  { tipo: 'cartao_credito', nome: 'Cartão de crédito', ordem: 3 },
  { tipo: 'cartao_debito', nome: 'Cartão de débito', ordem: 4 },
];
const TIPOS_NOVOS = ['voucher', 'outro'];
const NOME_TIPO = { dinheiro: 'Dinheiro', pix: 'Pix', cartao_credito: 'Cartão de crédito', cartao_debito: 'Cartão de débito', voucher: 'Voucher / ticket', outro: 'Outro' };
const COLUNAS = 'id, tipo, nome, taxa_pct, taxa_fixa, prazo_dias, ativo, ordem, sistema';

const publica = (r) => ({ ...r, taxa_pct: Number(r.taxa_pct), taxa_fixa: Number(r.taxa_fixa), tipo_nome: NOME_TIPO[r.tipo] || r.tipo });

// Cria as 4 formas de sempre (idempotente).
async function garantir(db, tenantId) {
  const tem = await db.query(`SELECT count(*)::int AS n FROM formas_pagamento WHERE tenant_id = $1 AND sistema`, [tenantId]);
  if (tem.rows[0].n >= NATIVAS.length) return;
  for (const f of NATIVAS) {
    await db.query(
      `INSERT INTO formas_pagamento (tenant_id, tipo, nome, taxa_pct, prazo_dias, ordem, sistema)
       SELECT $1, $2, $3, COALESCE(fr.taxa_pct, 0), COALESCE(fr.prazo_dias, 0), $4, true
       FROM (SELECT 1) x LEFT JOIN fin_formas_recebimento fr ON fr.tenant_id = $1 AND fr.forma = $2
       ON CONFLICT DO NOTHING`,
      [tenantId, f.tipo, f.nome, f.ordem]
    );
  }
}

async function listar(db, tenantId, { ativas = false } = {}) {
  await garantir(db, tenantId);
  const { rows } = await db.query(
    `SELECT ${COLUNAS}, EXISTS (SELECT 1 FROM sale_payments sp WHERE sp.forma_id = f.id) AS usada
     FROM formas_pagamento f WHERE tenant_id = $1 ${ativas ? 'AND ativo' : ''} ORDER BY ordem, nome`, [tenantId]
  );
  return rows.map(publica);
}

function validar(b, { nova }) {
  const out = {};
  if (b.nome !== undefined || nova) {
    const nome = String(b.nome || '').trim().replace(/\s+/g, ' ');
    if (nome.length < 1 || nome.length > 40) throw new HttpError(400, 'informe o nome da forma de pagamento (até 40 letras)');
    out.nome = nome;
  }
  if (b.taxa_pct !== undefined) {
    const t = Number(String(b.taxa_pct).replace(',', '.'));
    if (!(t >= 0 && t < 100)) throw new HttpError(400, 'a taxa em % deve ser de 0 a 99,99');
    out.taxa_pct = Math.round(t * 1000) / 1000;
  }
  if (b.taxa_fixa !== undefined) {
    const t = Number(String(b.taxa_fixa).replace(',', '.'));
    if (!(t >= 0 && t <= 1000)) throw new HttpError(400, 'a taxa fixa (R$ por venda) deve ser de 0 a 1.000');
    out.taxa_fixa = Math.round(t * 100) / 100;
  }
  if (b.prazo_dias !== undefined) {
    const p = Number(b.prazo_dias);
    if (!Number.isInteger(p) || p < 0 || p > 365) throw new HttpError(400, 'o prazo deve ser de 0 a 365 dias');
    out.prazo_dias = p;
  }
  if (b.ativo !== undefined) out.ativo = b.ativo === true;
  if (b.ordem !== undefined && Number.isInteger(Number(b.ordem))) out.ordem = Number(b.ordem);
  return out;
}

// As 4 de sempre: a taxa e o prazo tambem valem no Financeiro (um lugar so para a taxa).
async function sincronizarFinanceiro(db, tenantId, f) {
  if (!f.sistema || f.tipo === 'voucher' || f.tipo === 'outro') return;
  await db.query(
    `INSERT INTO fin_formas_recebimento (tenant_id, forma, prazo_dias, taxa_pct) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, forma) DO UPDATE SET prazo_dias = EXCLUDED.prazo_dias, taxa_pct = EXCLUDED.taxa_pct`,
    [tenantId, f.tipo, f.prazo_dias, f.taxa_pct]
  );
}

async function criar(db, tenantId, b) {
  await garantir(db, tenantId);
  const tipo = TIPOS_NOVOS.includes(b.tipo) ? b.tipo : null;
  if (!tipo) throw new HttpError(400, 'tipo inválido: escolha Voucher / ticket ou Outro');
  const v = validar(b, { nova: true });
  const ordem = v.ordem ?? Number((await db.query(`SELECT COALESCE(MAX(ordem), 0) + 1 AS o FROM formas_pagamento WHERE tenant_id = $1`, [tenantId])).rows[0].o);
  try {
    const { rows } = await db.query(
      `INSERT INTO formas_pagamento (tenant_id, tipo, nome, taxa_pct, taxa_fixa, prazo_dias, ativo, ordem)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUNAS}`,
      [tenantId, tipo, v.nome, v.taxa_pct || 0, v.taxa_fixa || 0, v.prazo_dias || 0, v.ativo !== false, ordem]
    );
    return publica(rows[0]);
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'já existe uma forma de pagamento com esse nome');
    throw err;
  }
}

async function editar(db, tenantId, id, b) {
  if (!isUuid(id)) throw new HttpError(404, 'forma de pagamento não encontrada');
  const atual = (await db.query(`SELECT ${COLUNAS} FROM formas_pagamento WHERE id = $1 AND tenant_id = $2`, [id, tenantId])).rows[0];
  if (!atual) throw new HttpError(404, 'forma de pagamento não encontrada');
  const v = validar(b, { nova: false });
  if (v.ativo === false && atual.tipo === 'dinheiro') {
    // sem dinheiro o caixa nao tem troco nem conferencia: mantem sempre ativa
    throw new HttpError(409, 'o Dinheiro não pode ser desativado (é ele que entra na gaveta do caixa)');
  }
  const campos = Object.keys(v);
  if (!campos.length) return publica(atual);
  try {
    const { rows } = await db.query(
      `UPDATE formas_pagamento SET ${campos.map((c, i) => `${c} = $${i + 3}`).join(', ')}, atualizado_em = now()
       WHERE id = $1 AND tenant_id = $2 RETURNING ${COLUNAS}`,
      [id, tenantId, ...campos.map((c) => v[c])]
    );
    await sincronizarFinanceiro(db, tenantId, rows[0]);
    return publica(rows[0]);
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'já existe uma forma de pagamento com esse nome');
    throw err;
  }
}

async function excluir(db, tenantId, id) {
  if (!isUuid(id)) throw new HttpError(404, 'forma de pagamento não encontrada');
  const f = (await db.query(`SELECT id, sistema FROM formas_pagamento WHERE id = $1 AND tenant_id = $2`, [id, tenantId])).rows[0];
  if (!f) throw new HttpError(404, 'forma de pagamento não encontrada');
  if (f.sistema) throw new HttpError(409, 'as formas de pagamento padrão não podem ser apagadas: desative se não usar');
  const usada = (await db.query(`SELECT 1 FROM sale_payments WHERE forma_id = $1 LIMIT 1`, [id])).rows.length > 0;
  if (usada) throw new HttpError(409, 'esta forma já tem vendas: desative em vez de apagar (o histórico continua nos relatórios)');
  await db.query(`DELETE FROM formas_pagamento WHERE id = $1`, [id]);
}

// Taxa de um pagamento, em centavos inteiros: valor x % + fixa, nunca maior que o valor.
function taxaDe(valor, pct, fixa) {
  const cent = Math.round(Number(valor) * 100);
  const t = Math.round(cent * Number(pct) / 100) + Math.round(Number(fixa) * 100);
  return Math.min(cent, t) / 100;
}

// Resolve a forma cadastrada de cada pagamento da venda e calcula a taxa.
// p: { forma, forma_id?, valor }. forma_id: a forma escolhida no PDV (precisa estar ativa). Sem forma_id: a forma padrao
// do mesmo tipo (pedidos, comandas, app do garcom). 'online' (pago na plataforma/site) nao tem forma cadastrada.
async function resolverPagamentos(db, tenantId, pagamentos) {
  await garantir(db, tenantId);
  const ids = [...new Set(pagamentos.map((p) => p.forma_id).filter(Boolean))];
  if (ids.some((id) => !isUuid(id))) throw new HttpError(400, 'forma de pagamento inválida');
  const porId = new Map(ids.length ? (await db.query(`SELECT ${COLUNAS} FROM formas_pagamento WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, ids])).rows.map((r) => [r.id, r]) : []);
  const padrao = new Map((await db.query(`SELECT ${COLUNAS} FROM formas_pagamento WHERE tenant_id = $1 AND sistema`, [tenantId])).rows.map((r) => [r.tipo, r]));
  return pagamentos.map((p) => {
    let f = null;
    if (p.forma_id) {
      f = porId.get(p.forma_id);
      if (!f) throw new HttpError(400, 'forma de pagamento não encontrada');
      if (!f.ativo) throw new HttpError(409, `a forma de pagamento "${f.nome}" está desativada`);
    } else if (p.forma === 'voucher' || p.forma === 'outro') {
      throw new HttpError(400, 'escolha qual voucher / forma de pagamento foi usada');
    } else {
      f = padrao.get(p.forma) || null;
    }
    const forma = f ? f.tipo : p.forma;
    const pct = f ? Number(f.taxa_pct) : 0;
    const fixa = f ? Number(f.taxa_fixa) : 0;
    return { ...p, forma, forma_id: f ? f.id : null, taxa_pct: pct, taxa_fixa: fixa, taxa_valor: f ? taxaDe(p.valor, pct, fixa) : 0 };
  });
}

module.exports = { NATIVAS, NOME_TIPO, garantir, listar, criar, editar, excluir, resolverPagamentos, taxaDe, sincronizarFinanceiro };
