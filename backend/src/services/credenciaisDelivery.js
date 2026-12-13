// Credenciais dos apps de delivery (da Calutec, iguais para todas as empresas), por plataforma e ambiente.
// Cadastradas no painel (Master > Configuracoes), guardadas na tabela config_global com o segredo cifrado
// (AES-256-GCM, mesma chave do 2FA: TOTP_ENC_KEY). Sem cadastro no painel, vale a variavel de ambiente.
// O segredo nunca volta para a tela nem vai para o log.
const pool = require('../db/pool');
const totp = require('./totp');
const { HttpError } = require('../utils/http');

const CHAVE = 'delivery_credenciais';
const SLOTS = {
  ifood_producao: { plataforma: 'ifood', ambiente: 'producao', env: ['IFOOD_CLIENT_ID', 'IFOOD_CLIENT_SECRET'] },
  ifood_teste: { plataforma: 'ifood', ambiente: 'teste', env: ['IFOOD_TESTE_CLIENT_ID', 'IFOOD_TESTE_CLIENT_SECRET'] },
  '99food_producao': { plataforma: '99food', ambiente: 'producao', env: ['FOOD99_APP_ID', 'FOOD99_APP_SECRET'] },
  '99food_teste': { plataforma: '99food', ambiente: 'teste', env: ['FOOD99_TESTE_APP_ID', 'FOOD99_TESTE_APP_SECRET'] },
  // Mercado Livre: um app so (os testes usam os "usuarios de teste" do proprio Mercado Livre, na mesma API)
  mercadolivre_producao: { plataforma: 'mercadolivre', ambiente: 'producao', env: ['ML_CLIENT_ID', 'ML_CLIENT_SECRET'] },
};

// O GiroStock e o admin sao processos separados: quem so le enxerga a mudanca em ate 5 s.
const TTL_MS = 5000;
let cache = {}; // slot -> { id, segredo, centralizado } | { id, erro: true }
// App centralizado (conecta sem autorizacao da loja) so no teste do iFood: em producao ele daria a uma empresa acesso
// as lojas das outras.
const PODE_CENTRALIZADO = 'ifood_teste';
let lidoEm = 0;

async function atualizar(forcar = false) {
  if (!forcar && Date.now() - lidoEm < TTL_MS) return;
  let valor = {};
  try {
    const { rows } = await pool.producao.query('SELECT valor FROM config_global WHERE chave = $1', [CHAVE]);
    valor = (rows[0] && rows[0].valor) || {};
  } catch (err) { return; /* banco fora ou ainda sem a tabela: mantem o que ja tinha */ }
  const novo = {};
  for (const slot of Object.keys(SLOTS)) {
    const v = valor[slot];
    if (!v || !v.id || !v.segredo_cript) continue;
    try { novo[slot] = { id: v.id, segredo: totp.decifrar(v.segredo_cript), centralizado: slot === PODE_CENTRALIZADO && v.centralizado === true }; } catch { novo[slot] = { id: v.id, erro: true }; }
  }
  cache = novo;
  lidoEm = Date.now();
}

const slotDe = (plataforma, ambiente) => `${plataforma}_${ambiente === 'teste' ? 'teste' : 'producao'}`;

// Leitura sincrona (do cache; chame atualizar() antes). { id, segredo, centralizado?, origem: 'painel' | 'servidor' | null }
function obter(plataforma, ambiente) {
  const slot = slotDe(plataforma, ambiente);
  const p = cache[slot];
  // Cadastro no painel que nao abre (chave trocada): nao cai escondido na variavel de ambiente.
  if (p) return p.erro ? { id: '', segredo: '', origem: null } : { id: p.id, segredo: p.segredo, centralizado: p.centralizado, origem: 'painel' };
  const [envId, envSegredo] = SLOTS[slot].env;
  const id = process.env[envId] || '';
  const segredo = process.env[envSegredo] || '';
  return id && segredo ? { id, segredo, origem: 'servidor' } : { id: '', segredo: '', origem: null };
}

// Para a tela: nunca inclui o segredo.
async function resumo() {
  await atualizar(true);
  const slots = Object.entries(SLOTS).map(([slot, d]) => {
    const c = obter(d.plataforma, d.ambiente);
    const p = cache[slot];
    return { slot, plataforma: d.plataforma, ambiente: d.ambiente, configurado: !!c.origem, origem: c.origem, client_id: p ? p.id : c.id, erro_criptografia: !!(p && p.erro), pode_centralizado: slot === PODE_CENTRALIZADO, centralizado: !!c.centralizado };
  });
  return { slots, criptografia_disponivel: totp.disponivel() };
}

async function salvar(slot, { client_id: id, client_secret: segredo, centralizado }, usuarioId) {
  if (!Object.prototype.hasOwnProperty.call(SLOTS, slot)) throw new HttpError(404, 'credencial desconhecida');
  if (centralizado && slot !== PODE_CENTRALIZADO) throw new HttpError(400, 'o app centralizado só é aceito no iFood de teste');
  const novoId = String(id || '').trim();
  const novoSegredo = String(segredo || '').trim();
  if (!/^[A-Za-z0-9._-]{3,200}$/.test(novoId)) throw new HttpError(400, 'Client ID inválido: copie exatamente como está no portal (sem espaços)');
  if (!totp.disponivel()) throw new HttpError(503, 'configure TOTP_ENC_KEY no servidor antes de salvar credenciais com criptografia');
  await atualizar(true);
  const atual = cache[slot];
  // segredo em branco: mantem o salvo, mas so se o Client ID for o mesmo (segredo e do app)
  const usar = novoSegredo || (atual && !atual.erro && atual.id === novoId ? atual.segredo : '');
  if (!usar) throw new HttpError(400, 'informe o Client Secret');
  if (usar.length > 1000 || /\s/.test(usar)) throw new HttpError(400, 'Client Secret inválido: copie exatamente como está no portal (sem espaços)');
  await pool.producao.query(
    `INSERT INTO config_global (chave, valor, atualizado_por) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (chave) DO UPDATE SET valor = config_global.valor || EXCLUDED.valor, atualizado_em = now(), atualizado_por = EXCLUDED.atualizado_por`,
    [CHAVE, JSON.stringify({ [slot]: { id: novoId, segredo_cript: totp.cifrar(usar), centralizado: !!centralizado } }), usuarioId || null]
  );
  return resumo();
}

async function remover(slot, usuarioId) {
  if (!Object.prototype.hasOwnProperty.call(SLOTS, slot)) throw new HttpError(404, 'credencial desconhecida');
  await pool.producao.query('UPDATE config_global SET valor = valor - $2::text, atualizado_em = now(), atualizado_por = $3 WHERE chave = $1', [CHAVE, slot, usuarioId || null]);
  return resumo();
}

module.exports = { SLOTS, atualizar, obter, resumo, salvar, remover };
