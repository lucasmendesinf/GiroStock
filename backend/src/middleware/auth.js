const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../db/pool');
const { areasEfetivas, MATRIX } = require('./permissions');
const modoTeste = require('../services/modoTeste');
const { marcarAcesso } = require('../services/monitoramento');
const config = require('../services/config');
const suporte = require('../services/suporte');
const suporteTeste = require('../services/suporteTeste');
const contextoSuporte = require('../utils/contextoSuporte');
const { verificar: verificarSuporte, acaoSoEmTeste } = require('../config/suporteBloqueios');
const { dadosDaEmpresa, efetivos, aplicarRecursos } = require('../utils/limites');

// Suporte: a acao envolve uma conexao de delivery em ambiente de TESTE desta empresa?
const SQL_EM_TESTE = {
  conexao: `SELECT 1 FROM integracoes_delivery i WHERE i.id = $1 AND i.tenant_id = $2`,
  pedidoExterno: `SELECT 1 FROM pedidos_externos pe JOIN integracoes_delivery i ON i.id = pe.integracao_id WHERE pe.id = $1 AND pe.tenant_id = $2`,
  pedido: `SELECT 1 FROM pedidos_externos pe JOIN integracoes_delivery i ON i.id = pe.integracao_id WHERE pe.order_id = $1 AND pe.tenant_id = $2`,
  pedidoDaEntrega: `SELECT 1 FROM orders o JOIN integracoes_delivery i ON i.location_id = o.location_id AND i.tenant_id = o.tenant_id WHERE o.id = $1 AND o.tenant_id = $2 AND i.plataforma = 'ifood'`,
};
async function iFoodEmTeste(db, tenantId, { tipo, id }) {
  const { rows } = await db.query(`${SQL_EM_TESTE[tipo]} AND i.ambiente = 'teste'`, [id, tenantId]);
  return rows.length > 0;
}

const hashDoToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

// Valida o token e recarrega o usuario do banco a cada requisicao: assim um usuario
// desativado perde o acesso na hora, e mudancas de perfil/local valem sem novo login.
// O usuario e SEMPRE lido da PRODUCAO (fonte de verdade de login, ativo/inativo e permissoes), mesmo em modo teste;
// so depois o banco de negocio da requisicao e escolhido (token com `modo: 'teste'` -> banco de teste).
async function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ erro: 'Token de autenticação ausente' });
  }
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ erro: 'Token inválido ou expirado' });
  }
  // Token de 2FA pendente/configurar (emitido so depois da senha) NAO abre nenhuma rota de negocio.
  if (payload.mfa) {
    return res.status(401).json({ erro: 'Verificação em duas etapas pendente' });
  }

  const prod = pool.producao;
  const { rows } = await prod.query(
    `SELECT id, tenant_id, perfil, location_id, ativo, permissoes, sessoes_validas_desde,
            EXISTS(SELECT 1 FROM sessoes_encerradas WHERE token_hash = $2) AS encerrada
       FROM users WHERE id = $1`,
    [payload.sub, hashDoToken(token)]
  );
  const user = rows[0];
  if (!user || !user.ativo || user.tenant_id !== payload.tenantId) {
    return res.status(401).json({ erro: 'Usuário inativo ou inexistente' });
  }
  // "Sair": este token foi encerrado no servidor.
  if (user.encerrada) return res.status(401).json({ erro: 'Sessão encerrada: entre novamente' });
  marcarAcesso(user.id); // ultimo acesso (no maximo 1x/min por usuario; nao bloqueia)
  // Encerrar sessoes: tokens emitidos antes de sessoes_validas_desde deixam de valer (comparacao em segundos inteiros).
  if (user.sessoes_validas_desde && payload.iat < Math.floor(new Date(user.sessoes_validas_desde).getTime() / 1000)) {
    return res.status(401).json({ erro: 'Sessão encerrada: entre novamente' });
  }
  // Empresa suspensa: cai na hora, tambem para sessoes ja abertas (o Master nunca e bloqueado).
  const master = user.perfil === 'Master';
  const empresa = master ? null : await dadosDaEmpresa(prod, user.tenant_id);
  if (empresa && empresa.status === 'suspensa') {
    return res.status(403).json({ erro: 'empresa suspensa', empresaSuspensa: true, motivo: empresa.suspenso_motivo || null });
  }
  // Modo manutencao: so o Master passa (e /auth/me, para o front descobrir o estado e a mensagem).
  if (!master && !req.originalUrl.startsWith('/api/auth/me')) {
    const manut = await config.obter('manutencao');
    if (manut.ativo) return res.status(503).json({ erro: manut.mensagem || 'Sistema em manutenção. Tente novamente em instantes.', manutencao: true });
  }
  const extras = await prod.query(`SELECT location_id FROM user_locations WHERE user_id = $1`, [user.id]);
  const locationIds = [user.location_id, ...extras.rows.map((r) => r.location_id)].filter(Boolean);
  // Modulos da empresa (PDV, Lanchonete, Pedidos, Clientes...) valem para todos os usuarios dela, num ponto so.
  const modulosProd = empresa ? efetivos(empresa).recursos : null;
  const areasProd = aplicarRecursos(areasEfetivas(user.perfil, user.permissoes), modulosProd);
  req.user = {
    id: user.id,
    tenantId: user.tenant_id,
    perfil: user.perfil,
    locationId: user.location_id,
    locationIds,
    areas: areasProd,
    areasProd,
    modulos: modulosProd,
    master: user.perfil === 'Master',
    modoTeste: false,
  };

  // ---- Sessao de suporte: o Master age como Administrador da empresa acessada (so por tempo curto, a cada requisicao conferido no banco) ----
  if (payload.suporte) {
    if (!master || payload.modo) return res.status(401).json({ erro: 'Sessão de suporte inválida' });
    let ativa;
    try { ativa = await suporte.validarSessao(prod, payload.suporte.sessaoId, user, dadosDaEmpresa); } catch (err) { return res.status(err.status || 401).json({ erro: err.message, suporteEncerrado: true }); }
    const { sessao, empresa: emp } = ativa;
    const modulosEmp = efetivos(emp).recursos;
    const caminho = req.originalUrl.split('?')[0].replace(/^\/api/, '');
    let bloqueio = verificarSuporte(req.method, caminho, sessao.edicao);
    const acao = bloqueio && sessao.edicao && req.method === 'POST' ? acaoSoEmTeste(caminho) : null;
    if (acao) {
      bloqueio = (await iFoodEmTeste(prod, sessao.tenant_id, acao)) ? null
        : 'No suporte, esta ação só é permitida com o iFood da loja no ambiente de Teste.';
    }
    if (bloqueio) return res.status(403).json({ erro: bloqueio, suporte: true });
    req.user = {
      ...req.user,
      tenantId: sessao.tenant_id,
      perfil: 'Administrador',
      locationId: null,
      locationIds: [],
      areas: aplicarRecursos({ ...MATRIX.Administrador, ModoTeste: false, Master: false }, modulosEmp),
      modulos: modulosEmp,
      master: true,
      suporte: { sessaoId: sessao.id, edicao: sessao.edicao, expiraEm: sessao.expira_em, empresaNome: emp.nome, empresaId: sessao.tenant_id },
    };
    return contextoSuporte.executar({ sessaoId: sessao.id, masterId: user.id }, () => next());
  }

  if (payload.modo !== 'teste') return next();

  // ---- "Testar sem gravar" do suporte: vale enquanto o teste e a sessao de suporte estiverem abertos (conferido no banco) ----
  let testeSuporte = null;
  if (payload.suporteTeste) {
    if (!master) return res.status(401).json({ erro: 'Teste do suporte inválido' });
    try {
      testeSuporte = await suporteTeste.validar(payload.suporteTeste, user, dadosDaEmpresa);
    } catch (err) {
      return res.status(err.status || 401).json({ erro: err.message, suporteTesteEncerrado: true, suporteAtivo: !!err.suporteAtivo });
    }
    if (payload.empresaTeste !== testeSuporte.teste.tenant_id) return res.status(401).json({ erro: 'Teste do suporte inválido' });
    const bloqueioTeste = suporteTeste.bloqueio(req.method, req.originalUrl.split('?')[0].replace(/^\/api/, ''));
    if (bloqueioTeste) return res.status(403).json({ erro: bloqueioTeste });
  } else if (!areasProd.ModoTeste) {
    // ---- Modo teste: a permissao e revalidada a cada requisicao (retirada = volta para producao) ----
    return res.status(403).json({ erro: 'Seu usuário não tem mais acesso ao modo teste', modoTesteRevogado: true });
  }
  if (!pool.testeConfigurado()) {
    return res.status(409).json({ erro: 'modo teste não configurado', modoTesteRevogado: true });
  }
  if (modoTeste.estaCopiando()) {
    return res.status(503).json({ erro: 'cópia da produção em andamento: aguarde alguns instantes' });
  }
  req.user.modoTeste = true;
  if (req.user.master) {
    // Master nao tem dados de empresa: testa "como Administrador" da empresa escolhida (so no banco de teste).
    if (!payload.empresaTeste) {
      return res.status(403).json({ erro: 'escolha a empresa a testar', modoTesteRevogado: true });
    }
    req.user.empresaTeste = payload.empresaTeste;
    req.user.tenantId = payload.empresaTeste;
    req.user.perfil = 'Administrador';
    req.user.locationId = null;
    req.user.locationIds = [];
    // Simula a empresa escolhida: os modulos dela (PDV, Pedidos, Clientes...) tambem valem.
    const empTeste = await dadosDaEmpresa(prod, payload.empresaTeste);
    req.user.modulos = empTeste ? efetivos(empTeste).recursos : null;
    req.user.areas = aplicarRecursos({ ...MATRIX.Administrador, ModoTeste: true, Master: true }, req.user.modulos);
    if (testeSuporte) {
      // Teste do suporte: Administrador da empresa (edicao completa, mas so no banco de teste), sem painel Master.
      req.user.areas = aplicarRecursos({ ...MATRIX.Administrador, ModoTeste: false, Master: false }, req.user.modulos);
      req.user.suporteTeste = {
        id: testeSuporte.teste.id, sessaoId: testeSuporte.sessao.id, empresaNome: testeSuporte.empresa.nome,
        expiraEm: testeSuporte.sessao.expira_em, criadoEm: testeSuporte.teste.criado_em, edicaoSuporte: testeSuporte.sessao.edicao,
      };
    }
  }
  return pool.executarEmTeste(() => next());
}

// Rotas de ativacao do 2FA: aceitam o token completo OU o token_mfa de "configurar" (Master/exigido ainda sem 2FA).
async function authOuMfaConfigurar(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ erro: 'Token de autenticação ausente' });
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ erro: 'Token inválido ou expirado' });
  }
  if (!payload.mfa) return authRequired(req, res, next);
  if (payload.mfa !== 'configurar') return res.status(401).json({ erro: 'Token de verificação não vale para esta rota' });
  const { rows } = await pool.producao.query(`SELECT id, tenant_id, perfil, ativo FROM users WHERE id = $1`, [payload.sub]);
  const user = rows[0];
  if (!user || !user.ativo || user.tenant_id !== payload.tenantId) return res.status(401).json({ erro: 'Usuário inativo ou inexistente' });
  req.user = { id: user.id, tenantId: user.tenant_id, perfil: user.perfil, master: user.perfil === 'Master', areas: {} };
  req.mfaConfigurar = true;
  return next();
}

module.exports = { authRequired, authOuMfaConfigurar, hashDoToken };
