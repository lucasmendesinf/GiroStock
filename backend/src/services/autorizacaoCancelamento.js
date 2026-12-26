// Autorizacao para cancelar venda: quem nao tem a permissao "Cancelar vendas" pede a um usuario da empresa que tenha
// (padrao: Administrador e Gerente; vale o ajuste por usuario) ou ao Master da plataforma (e-mail, senha e codigo do 2FA).
// A senha so libera AQUELE cancelamento: o operador nao ganha a permissao. 5 senhas erradas seguidas: 10 minutos bloqueado.
const bcrypt = require('bcryptjs');
const { areasEfetivas } = require('../middleware/permissions');
const { HttpError } = require('../utils/http');
const { isUuid } = require('../utils/tenant');

const MAX_FALHAS = 5;
const BLOQUEIO_MS = 10 * 60 * 1000;
const falhas = new Map(); // solicitanteId -> { n, ate }

const PERFIS_FORA = ['Master', 'Garçom'];

// Lojas em que o usuario atua (null = todas: administrador ou sem loja definida).
async function lojasDo(db, u) {
  if (u.perfil === 'Administrador') return null;
  const extras = (await db.query(`SELECT location_id FROM user_locations WHERE user_id = $1`, [u.id])).rows.map((r) => r.location_id);
  const ids = [u.location_id, ...extras].filter(Boolean);
  return ids.length ? ids : null;
}

// Quem pode autorizar o cancelamento de uma venda desta loja (para a lista da janela).
async function autorizadores(db, tenantId, locationId, excetoId) {
  const { rows } = await db.query(
    `SELECT id, nome, perfil, permissoes, location_id FROM users WHERE tenant_id = $1 AND ativo ORDER BY nome`, [tenantId]
  );
  const out = [];
  for (const u of rows) {
    if (u.id === excetoId || PERFIS_FORA.includes(u.perfil)) continue;
    if (!areasEfetivas(u.perfil, u.permissoes).CancelarVendas) continue;
    const lojas = await lojasDo(db, u);
    if (locationId && lojas && !lojas.includes(locationId)) continue;
    out.push({ id: u.id, nome: u.nome, perfil: u.perfil });
  }
  return out;
}

function conferirBloqueio(solicitanteId) {
  const f = falhas.get(solicitanteId);
  if (f && f.ate && f.ate > Date.now()) {
    const min = Math.ceil((f.ate - Date.now()) / 60000);
    throw new HttpError(429, `muitas senhas erradas: tente de novo em ${min} minuto${min === 1 ? '' : 's'}`);
  }
}
function registrarFalha(solicitanteId) {
  const f = falhas.get(solicitanteId) || { n: 0, ate: 0 };
  f.n += 1;
  if (f.n >= MAX_FALHAS) { f.ate = Date.now() + BLOQUEIO_MS; f.n = 0; }
  falhas.set(solicitanteId, f);
}
const negar = (solicitanteId, msg = 'senha incorreta ou usuário sem permissão para autorizar') => { registrarFalha(solicitanteId); return new HttpError(403, msg, { precisa_autorizacao: true }); };

// autorizacao: { usuario_id, senha } (alguem da empresa) ou { master: true, email, senha, codigo }.
// Devolve { id, nome, master } de quem autorizou, ou lanca 403/429.
async function verificar(db, { tenantId, solicitanteId, locationId, autorizacao, reautenticarTotp }) {
  conferirBloqueio(solicitanteId);
  const a = autorizacao || {};
  const senha = String(a.senha || '');
  if (!senha) throw new HttpError(400, 'informe a senha de quem autoriza', { precisa_autorizacao: true });
  if (a.master) {
    const email = String(a.email || '').trim().toLowerCase();
    const m = (await db.query(`SELECT id, nome, senha_hash, ativo, totp_ativo FROM users WHERE lower(email::text) = $1 AND perfil = 'Master'`, [email])).rows[0];
    if (!m || !m.ativo || !(await bcrypt.compare(senha, m.senha_hash))) throw negar(solicitanteId);
    if (!m.totp_ativo) throw negar(solicitanteId, 'o Master precisa ter a verificação em duas etapas ativa para autorizar');
    if (!String(a.codigo || '').trim()) throw new HttpError(400, 'informe o código do app autenticador do Master', { precisa_autorizacao: true });
    try { await reautenticarTotp(m.id, a.codigo); } catch (err) { registrarFalha(solicitanteId); throw new HttpError(err.status === 429 ? 429 : 403, err.message, { precisa_autorizacao: true }); }
    falhas.delete(solicitanteId);
    return { id: m.id, nome: m.nome, master: true };
  }
  if (!isUuid(a.usuario_id) || a.usuario_id === solicitanteId) throw new HttpError(400, 'escolha quem vai autorizar', { precisa_autorizacao: true });
  const u = (await db.query(`SELECT id, nome, perfil, permissoes, location_id, senha_hash, ativo, tenant_id FROM users WHERE id = $1`, [a.usuario_id])).rows[0];
  const pode = u && u.ativo && u.tenant_id === tenantId && !PERFIS_FORA.includes(u.perfil) && areasEfetivas(u.perfil, u.permissoes).CancelarVendas;
  if (!pode || !(await bcrypt.compare(senha, u.senha_hash))) throw negar(solicitanteId);
  const lojas = await lojasDo(db, u);
  if (locationId && lojas && !lojas.includes(locationId)) throw negar(solicitanteId, `${u.nome} não atua nesta loja e não pode autorizar`);
  falhas.delete(solicitanteId);
  return { id: u.id, nome: u.nome, master: false };
}

// ---- fechamento de caixa: so um Administrador da empresa (o proprio usuario logado ou um que digita a senha no PDV)
async function administradores(db, tenantId) {
  const { rows } = await db.query(
    `SELECT id, nome FROM users WHERE tenant_id = $1 AND ativo AND perfil = 'Administrador' ORDER BY nome`, [tenantId]
  );
  return rows;
}

// autorizacao: { usuario_id, senha }. Mesmo bloqueio por senhas erradas do cancelamento. Devolve { id, nome }.
async function verificarAdministrador(db, { tenantId, solicitanteId, autorizacao }) {
  conferirBloqueio(solicitanteId);
  const a = autorizacao || {};
  const senha = String(a.senha || '');
  if (!isUuid(a.usuario_id) || !senha) {
    throw new HttpError(403, 'somente um administrador da empresa fecha o caixa: informe o administrador e a senha dele', { precisa_autorizacao: true });
  }
  const u = (await db.query(`SELECT id, nome, perfil, senha_hash, ativo, tenant_id FROM users WHERE id = $1`, [a.usuario_id])).rows[0];
  const pode = u && u.ativo && u.tenant_id === tenantId && u.perfil === 'Administrador';
  if (!pode || !(await bcrypt.compare(senha, u.senha_hash))) throw negar(solicitanteId);
  falhas.delete(solicitanteId);
  return { id: u.id, nome: u.nome };
}

module.exports = { autorizadores, verificar, administradores, verificarAdministrador, MAX_FALHAS };
