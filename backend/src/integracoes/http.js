// Requisicao HTTP(S) simples para as plataformas de delivery (sem dependencias; compativel com Node 14, sem fetch).
const http = require('http');
const https = require('https');
const { URL } = require('url');
const zlib = require('zlib');

// Resposta comprimida (o iFood comprime ate erros, mesmo sem pedirmos): sem abrir, a mensagem vira lixo na tela.
// O limite de saida evita que uma resposta minuscula expanda sem fim na memoria.
const ABRIR = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync };
function textoDe(bruto, codificacao) {
  const abrir = ABRIR[String(codificacao || '').trim().toLowerCase()];
  if (!abrir || bruto.length === 0) return bruto.toString('utf8');
  try { return abrir(bruto, { maxOutputLength: 20 * 1024 * 1024 }).toString('utf8'); } catch { return '(resposta ilegível da plataforma)'; }
}

class ErroPlataforma extends Error {
  constructor(status, mensagem, corpo) {
    super(mensagem);
    this.status = status; // codigo HTTP da plataforma (0 = sem resposta)
    this.corpo = corpo;
  }
}

// opcoes: { headers, json (corpo JSON), jsonTexto (corpo JSON ja montado), form (objeto -> x-www-form-urlencoded),
//          interpretar (texto -> objeto; padrao JSON.parse), timeoutMs,
//          arquivo: { campo, nome, tipo, conteudo (Buffer|texto) } -> multipart/form-data com um arquivo,
//          bruto: true -> corpo da resposta como Buffer (PDF, imagem) quando o status for 2xx }
// Devolve { status, corpo } (corpo ja interpretado como JSON quando possivel). Erro de rede -> ErroPlataforma(0).
function requisicao(metodo, endereco, opcoes = {}) {
  const url = new URL(endereco);
  const cliente = url.protocol === 'http:' ? http : https;
  const headers = { accept: 'application/json', 'accept-encoding': 'identity', ...(opcoes.headers || {}) };
  let corpo = null;
  if (opcoes.arquivo) {
    const a = opcoes.arquivo;
    const limite = `----girostock${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
    corpo = Buffer.concat([
      Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="${a.campo}"; filename="${a.nome}"\r\nContent-Type: ${a.tipo || 'application/octet-stream'}\r\n\r\n`),
      Buffer.isBuffer(a.conteudo) ? a.conteudo : Buffer.from(String(a.conteudo)),
      Buffer.from(`\r\n--${limite}--\r\n`),
    ]);
    headers['content-type'] = `multipart/form-data; boundary=${limite}`;
  } else if (opcoes.form) {
    corpo = new URLSearchParams(opcoes.form).toString();
    headers['content-type'] = 'application/x-www-form-urlencoded';
  } else if (opcoes.jsonTexto !== undefined) {
    corpo = opcoes.jsonTexto;
    headers['content-type'] = 'application/json';
  } else if (opcoes.json !== undefined) {
    corpo = JSON.stringify(opcoes.json);
    headers['content-type'] = 'application/json';
  }
  if (corpo !== null) headers['content-length'] = Buffer.byteLength(corpo);
  return new Promise((resolve, reject) => {
    const req = cliente.request(url, { method: metodo, headers, timeout: opcoes.timeoutMs || 15000 }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => {
        if (opcoes.bruto && res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ status: res.statusCode, corpo: Buffer.concat(partes), tipo: res.headers['content-type'] || '' });
          return;
        }
        const texto = textoDe(Buffer.concat(partes), res.headers['content-encoding']);
        let dados = texto;
        if (texto) { try { dados = (opcoes.interpretar || JSON.parse)(texto); } catch { /* texto puro */ } } else dados = null;
        resolve({ status: res.statusCode, corpo: dados });
      });
    });
    req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
    req.on('error', (err) => reject(new ErroPlataforma(0, `sem resposta da plataforma: ${err.message}`)));
    if (corpo !== null) req.write(corpo);
    req.end();
  });
}

module.exports = { requisicao, ErroPlataforma };
