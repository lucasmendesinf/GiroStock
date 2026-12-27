// Limite de tentativas ERRADAS nas rotas de entrada (login, 2FA, redefinir senha): segura quem tenta adivinhar senha
// ou codigo em massa. Conta por IP (muitas contas a partir do mesmo lugar) e por e-mail (uma conta atacada de varios
// lugares). So os erros contam: quem entra certo nunca e barrado por ter entrado muitas vezes.
// Na memoria do processo (zera ao reiniciar), igual ao admin da Calutec.
const JANELA_MS = 15 * 60 * 1000;
const MAX_POR_IP = 30;
const MAX_POR_EMAIL = 10;

const contas = new Map(); // chave -> { n, desde }

// Fora da producao, os testes simulam visitantes diferentes pelo cabecalho x-teste-ip (igual ao limitador da loja).
function ipDe(req) {
  return String((process.env.NODE_ENV !== 'production' && req.get('x-teste-ip')) || req.ip || '').replace(/^::ffff:/, '');
}

function ativa(chave, agora) {
  const c = contas.get(chave);
  if (!c) return null;
  if (agora - c.desde > JANELA_MS) { contas.delete(chave); return null; }
  return c;
}

// Minutos que faltam se a chave passou do limite; 0 se pode tentar.
function minutosBloqueado(chave, max, agora = Date.now()) {
  const c = ativa(chave, agora);
  return c && c.n >= max ? Math.max(1, Math.ceil((c.desde + JANELA_MS - agora) / 60000)) : 0;
}

function chaves(req, email) {
  const lista = [[`ip:${ipDe(req)}`, MAX_POR_IP]];
  const e = String(email || '').trim().toLowerCase();
  if (e) lista.push([`email:${e}`, MAX_POR_EMAIL]);
  return lista;
}

// Antes de conferir a senha/codigo: devolve os minutos de espera (ou 0).
function bloqueio(req, email) {
  const agora = Date.now();
  return chaves(req, email).reduce((m, [k, max]) => Math.max(m, minutosBloqueado(k, max, agora)), 0);
}

function registrarErro(req, email) {
  const agora = Date.now();
  for (const [k] of chaves(req, email)) {
    const c = ativa(k, agora) || { n: 0, desde: agora };
    c.n += 1;
    contas.set(k, c);
  }
  if (contas.size > 20000) for (const [k, c] of contas) if (agora - c.desde > JANELA_MS) contas.delete(k);
}

// Entrou certo: o e-mail volta a ter todas as tentativas (o IP nao, para nao zerar quem testa varias contas).
function registrarAcerto(email) {
  const e = String(email || '').trim().toLowerCase();
  if (e) contas.delete(`email:${e}`);
}

function responder429(res, minutos) {
  res.set('Retry-After', String(minutos * 60));
  return res.status(429).json({ erro: `Muitas tentativas. Tente novamente em ${minutos} min.`, minutos });
}

const zerar = () => contas.clear();

module.exports = { bloqueio, registrarErro, registrarAcerto, responder429, ipDe, zerar, MAX_POR_IP, MAX_POR_EMAIL };
