// Envio de e-mail (por enquanto: codigo de recuperacao de senha das contas da loja virtual).
// SMTP pelo .env (no cPanel: o servidor de e-mail da propria hospedagem). Sem SMTP:
//  - producao: indisponivel (a rota responde que a recuperacao por e-mail nao esta configurada);
//  - desenvolvimento/testes: o e-mail e gravado em backend/tmp/emails/*.json (os testes leem o codigo de la).
const fs = require('fs');
const path = require('path');

let transporte = null;
const configurado = () => !!process.env.SMTP_HOST;
const disponivel = () => configurado() || process.env.NODE_ENV !== 'production';
const dirArquivo = () => path.join(__dirname, '..', '..', 'tmp', 'emails');

function obterTransporte() {
  if (!transporte) {
    const nodemailer = require('nodemailer'); // carregado so quando ha SMTP
    const porta = Number(process.env.SMTP_PORT) || 465;
    transporte = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: porta,
      secure: porta === 465,
      auth: process.env.SMTP_USUARIO ? { user: process.env.SMTP_USUARIO, pass: process.env.SMTP_SENHA || '' } : undefined,
    }, {
      // defesa extra: um destinatario por mensagem e nada de ler arquivo/URL a partir do conteudo
      maxRecipients: 1, disableFileAccess: true, disableUrlAccess: true,
    });
  }
  return transporte;
}

// Endereco simples (usuario@dominio), sem nome, comentario, aspas, <>, virgula ou ponto e virgula: o nodemailer
// nunca precisa interpretar uma lista ou um endereco "criativo" vindo do cliente da loja.
const EMAIL_SIMPLES = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
function enderecoSeguro(v) {
  const e = String(v || '').trim();
  if (e.length > 254 || !EMAIL_SIMPLES.test(e)) throw new Error('endereço de e-mail inválido');
  return e;
}
// Nome do remetente (nome da loja): so texto, sem quebra de linha nem caracteres de endereco.
const nomeSeguro = (v) => String(v || '').replace(/[\r\n"<>,;:()\\@]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

// { para, assunto, texto, html, nomeRemetente }
async function enviar(m) {
  m = { ...m, para: enderecoSeguro(m.para), assunto: String(m.assunto || '').replace(/[\r\n]+/g, ' ').slice(0, 200), nomeRemetente: m.nomeRemetente ? nomeSeguro(m.nomeRemetente) : '' };
  if (configurado()) {
    // SMTP_REMETENTE pode estar como "Nome <email>": o endereco vai separado do nome (o nodemailer 11 exige)
    const bruto = String(process.env.SMTP_REMETENTE || process.env.SMTP_USUARIO || '').trim();
    const remetente = (bruto.match(/<([^<>\s]+)>\s*$/) || [])[1] || bruto;
    await obterTransporte().sendMail({
      from: m.nomeRemetente ? { name: m.nomeRemetente, address: remetente } : remetente,
      to: m.para, subject: m.assunto, text: m.texto, html: m.html,
    });
    return;
  }
  if (process.env.NODE_ENV === 'production') throw new Error('e-mail não configurado (SMTP_HOST)');
  fs.mkdirSync(dirArquivo(), { recursive: true });
  fs.writeFileSync(path.join(dirArquivo(), `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`), JSON.stringify({ ...m, em: new Date().toISOString() }, null, 2));
}

module.exports = { enviar, disponivel, configurado, dirArquivo, enderecoSeguro };
