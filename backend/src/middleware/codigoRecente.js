const pool = require('../db/pool');

// Acoes sensiveis do Master (baixar backup, exportar dados, senha/e-mail/2FA de usuario, credenciais de integracao):
// so com o codigo do app autenticador confirmado nos ultimos MINUTOS. Assim, um computador esquecido com o Master
// logado (a sessao vale horas) nao basta para levar os dados ou tomar uma conta.
// Sem confirmacao recente: 403 com `precisa_codigo`; a tela pede o codigo, confirma em /master/confirmar-codigo e repete.
const MINUTOS = 10;

async function exigirCodigoRecente(req, res, next) {
  const { rows } = await pool.producao.query(
    `SELECT codigo_confirmado_em > now() - make_interval(mins => $2) AS ok FROM users WHERE id = $1`,
    [req.user.id, MINUTOS]
  );
  if (rows[0] && rows[0].ok) return next();
  return res.status(403).json({ erro: 'Confirme com o código do seu app autenticador para continuar.', precisa_codigo: true });
}

async function marcarCodigoConfirmado(db, userId) {
  await db.query(`UPDATE users SET codigo_confirmado_em = now() WHERE id = $1`, [userId]);
}

module.exports = { exigirCodigoRecente, marcarCodigoConfirmado, MINUTOS };
