// Master > Dominios: os dominios proprios das lojas, criados no cPanel da conta do GiroStock pelo proprio Master.
// Fluxo: o Master digita o dominio e escolhe a loja -> o sistema cria o dominio adicional no cPanel (pasta do GiroStock),
// pede o cadeado (AutoSSL) e liga dominio + www a loja (lv_dominios). Depois: trocar de loja, desligar, remover.
// A lista junta o que esta no cPanel (dominios adicionais na pasta do GiroStock) com os dominios ligados as lojas.
const pool = require('../db/pool');
const totp = require('./totp');
const cpanel = require('../integracoes/cpanel');
const lojaVirtual = require('./lojaVirtual');
const dnsLoja = require('./dnsLoja');
const { HttpError } = require('../utils/http');

const db = () => pool.producao;
const semWww = (d) => d.replace(/^www\./, '');

// ---------- acesso ao cPanel ----------
async function acessoPublico() {
  const c = await cpanel.configuracao();
  if (!c) return { configurado: false, criptografia_disponivel: totp.disponivel() };
  return {
    configurado: !!(c.url && c.usuario && c.tokenSalvo), url: c.url, usuario: c.usuario, pasta: c.pasta, token_salvo: c.tokenSalvo,
    erro_criptografia: c.tokenSalvo && !c.token, conectado_em: c.conectado_em, dominio_principal: c.dominio_principal, criptografia_disponivel: totp.disponivel(),
  };
}

// Salva e ja confere: o token entra, a pasta existe na conta (algum dominio do GiroStock usa essa pasta).
async function salvarAcesso(b, usuarioId) {
  const atual = await cpanel.configuracao();
  if (!totp.disponivel()) throw new HttpError(503, 'configure TOTP_ENC_KEY no servidor antes de salvar o token (ele é guardado cifrado)');
  const url = cpanel.validarUrl(b.url !== undefined ? b.url : atual && atual.url);
  const usuario = String(b.usuario !== undefined ? b.usuario : (atual && atual.usuario) || '').trim();
  if (!/^[a-z0-9_.-]{2,32}$/i.test(usuario)) throw new HttpError(400, 'usuário do cPanel inválido');
  const token = String(b.token || '').trim() || (atual && atual.token) || '';
  if (token.length < 20 || token.length > 200) throw new HttpError(400, 'cole o token de API gerado no cPanel (Segurança › Gerenciar tokens de API)');
  const pasta = cpanel.pastaRelativa(b.pasta !== undefined ? b.pasta : atual && atual.pasta, usuario);
  if (!pasta || pasta.includes('..')) throw new HttpError(400, 'informe a pasta do GiroStock (raiz do documento), ex.: girostock/public');
  const cfg = { url, usuario, token, pasta };
  const d = await cpanel.dominios(cfg); // confere o acesso de verdade
  const usaPasta = [...d.adicionais, ...d.subdominios].some((x) => x.pasta === pasta);
  if (!usaPasta) throw new HttpError(422, `nenhum domínio da conta usa a pasta "${pasta}": confira a raiz do documento do GiroStock (cPanel › Domínios)`);
  await db().query(
    `INSERT INTO config_global (chave, valor, atualizado_por) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now(), atualizado_por = EXCLUDED.atualizado_por`,
    [cpanel.CHAVE, JSON.stringify({ url, usuario, pasta, token_cript: totp.cifrar(token), conectado_em: new Date().toISOString(), dominio_principal: d.principal }), usuarioId || null]
  );
  return acessoPublico();
}
async function removerAcesso() {
  await db().query('DELETE FROM config_global WHERE chave = $1', [cpanel.CHAVE]);
  return acessoPublico();
}

async function acessoOuErro() {
  const c = await cpanel.configuracao();
  if (!c || !c.tokenSalvo) throw new HttpError(409, 'cadastre o acesso ao cPanel primeiro (Master › Domínios › Acesso ao cPanel)');
  if (!c.token) throw new HttpError(500, 'não foi possível ler o token do cPanel (chave TOTP_ENC_KEY mudou?): cadastre o token de novo');
  return c;
}

// ---------- lista ----------
// Lojas que tem dominio, por dominio (sem www) -> { loja_id, empresa_id, empresa_nome, loja_nome, nomes: [...] }
async function ligacoes() {
  const { rows } = await db().query(
    `SELECT d.dominio, l.id AS loja_id, l.nome AS loja_nome, t.id AS empresa_id, t.nome AS empresa_nome
     FROM lv_dominios d JOIN lv_lojas l ON l.id = d.loja_id JOIN tenants t ON t.id = l.tenant_id`
  );
  const m = new Map();
  for (const r of rows) {
    const k = semWww(r.dominio);
    if (!m.has(k)) m.set(k, { loja_id: r.loja_id, loja_nome: r.loja_nome, empresa_id: r.empresa_id, empresa_nome: r.empresa_nome, nomes: [] });
    m.get(k).nomes.push(r.dominio);
  }
  return m;
}

async function listar() {
  const acesso = await acessoPublico();
  const lig = await ligacoes();
  let doServidor = [];
  let erroServidor = null;
  if (acesso.configurado) {
    try {
      const c = await acessoOuErro();
      const d = await cpanel.dominios(c);
      doServidor = d.adicionais.filter((x) => x.pasta === c.pasta).map((x) => x.dominio);
    } catch (err) { erroServidor = err.message; }
  }
  const todos = [...new Set([...doServidor, ...lig.keys()])].sort();
  const dominios = todos.map((dominio) => {
    const l = lig.get(dominio) || null;
    return {
      dominio, no_servidor: doServidor.includes(dominio),
      loja: l ? { loja_id: l.loja_id, loja_nome: l.loja_nome, empresa_id: l.empresa_id, empresa_nome: l.empresa_nome, nomes: l.nomes } : null,
    };
  });
  const empresas = (await db().query(
    `SELECT t.id, t.nome, l.nome AS loja_nome FROM tenants t LEFT JOIN lv_lojas l ON l.tenant_id = t.id ORDER BY t.nome`
  )).rows;
  return { acesso, erro_servidor: erroServidor, dominios, empresas };
}

// ---------- ligar a loja ----------
async function ligar(client, dominio, empresaId) {
  // tira de qualquer loja e, se tiver empresa, liga dominio + www nela (no maximo 5 dominios por loja)
  await client.query(`DELETE FROM lv_dominios WHERE dominio = $1 OR dominio = $2`, [dominio, `www.${dominio}`]);
  if (!empresaId) return null;
  const emp = (await client.query(`SELECT id FROM tenants WHERE id = $1`, [empresaId])).rows[0];
  if (!emp) throw new HttpError(404, 'empresa não encontrada');
  const loja = await lojaVirtual.lojaDaEmpresa(client, emp.id);
  const ja = Number((await client.query(`SELECT COUNT(*) AS n FROM lv_dominios WHERE loja_id = $1`, [loja.id])).rows[0].n);
  if (ja + 2 > 5) throw new HttpError(409, 'esta loja já tem domínios demais (no máximo 5 endereços): desligue algum antes');
  for (const d of [`www.${dominio}`, dominio]) await client.query(`INSERT INTO lv_dominios (dominio, loja_id, criado_em) VALUES ($1, $2, clock_timestamp())`, [d, loja.id]);
  return loja;
}

async function emTransacao(fn) {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    lojaVirtual.limparCacheHost();
  }
}

function normalizar(dominio) {
  const d = semWww(lojaVirtual.normalizarDominio(dominio));
  if (d.split('.').length < 2) throw new HttpError(400, 'domínio inválido (ex.: lojadocliente.com.br)');
  return d;
}

// Adiciona no cPanel (se ainda nao estiver), pede o cadeado e liga a loja (opcional).
async function adicionar({ dominio, empresa_id: empresaId }) {
  const d = normalizar(dominio);
  const c = await acessoOuErro();
  const atual = await cpanel.dominios(c);
  const existente = atual.adicionais.find((x) => x.dominio === d);
  if (existente && existente.pasta !== c.pasta) throw new HttpError(409, `${d} já existe nesta conta do cPanel, mas aponta para outra pasta (${existente.pasta}): ajuste no cPanel ou remova lá`);
  if (atual.principal === d || atual.subdominios.some((x) => x.dominio === d) || atual.estacionados.includes(d)) throw new HttpError(409, `${d} já está em uso nesta conta do cPanel de outro jeito (principal, subdomínio ou alias)`);
  if (!existente) await cpanel.adicionar(c, d);
  const cadeado = await cpanel.pedirCadeado(c);
  const loja = await emTransacao((client) => ligar(client, d, empresaId || null));
  return { dominio: d, criado_no_servidor: !existente, cadeado_pedido: cadeado, loja_id: loja ? loja.id : null };
}

async function trocarLoja(dominio, empresaId) {
  const d = normalizar(dominio);
  const loja = await emTransacao((client) => ligar(client, d, empresaId || null));
  return { dominio: d, loja_id: loja ? loja.id : null };
}

// Desliga da loja e remove do cPanel (so se for um dominio do GiroStock: na pasta do GiroStock).
async function removerDoServidor(dominio) {
  const d = normalizar(dominio);
  const c = await acessoOuErro();
  const atual = await cpanel.dominios(c);
  const existente = atual.adicionais.find((x) => x.dominio === d);
  if (existente && existente.pasta !== c.pasta) throw new HttpError(409, `${d} aponta para outra pasta no cPanel (${existente.pasta}): não é do GiroStock, remova pelo cPanel`);
  await emTransacao((client) => ligar(client, d, null));
  if (existente) await cpanel.remover(c, d, atual.principal);
  return { dominio: d, removido_do_servidor: !!existente };
}

// Verifica dominio e www: DNS, loja abrindo, cadeado.
async function verificar(dominio) {
  const d = normalizar(dominio);
  const l = (await ligacoes()).get(d);
  const conexao = process.env.LOJA_VERIFICAR_LOCAL === '1' ? { protocolo: 'http', host: '127.0.0.1', porta: Number(process.env.PORT) || 3000 } : undefined;
  return { dominio: d, alvo: dnsLoja.alvo(), resultados: await Promise.all([d, `www.${d}`].map((x) => dnsLoja.verificar(x, l ? l.loja_id : null, conexao))) };
}

async function pedirCadeado() {
  return { pedido: await cpanel.pedirCadeado(await acessoOuErro()) };
}

module.exports = { acessoPublico, salvarAcesso, removerAcesso, listar, adicionar, trocarLoja, removerDoServidor, verificar, pedirCadeado };
