// PDV SEM INTERNET: copia da loja guardada no computador (IndexedDB) e fila de vendas feitas sem internet.
// - Com internet: o PDV guarda o catalogo da loja (precos, codigos, saldo), os codigos de pack, as formas de pagamento,
//   o cupom da loja, os terminais e o caixa aberto. A copia se atualiza sozinha.
// - Sem internet: a busca usa a copia; a venda vai para a fila (com a hora e o preco do momento) e o cupom sai igual.
// - Quando a internet volta: a fila e enviada sozinha, em ordem (POST /sales/offline). A mesma venda nunca entra duas vezes.
// Tudo e separado por empresa (tenant): outra empresa logada no mesmo computador nunca ve nem envia estas vendas.
import { api } from '../api/client';

const BANCO = 'girostock_pdv';
const VERSAO = 1;

function abrir() {
  return new Promise((ok, falha) => {
    if (typeof indexedDB === 'undefined') { falha(new Error('sem IndexedDB')); return; }
    const r = indexedDB.open(BANCO, VERSAO);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('dados')) db.createObjectStore('dados');
      if (!db.objectStoreNames.contains('fila')) db.createObjectStore('fila', { keyPath: 'id' });
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => falha(r.error);
  });
}
let conexao = null;
const banco = () => (conexao = conexao || abrir());
async function op(store, modo, fn) {
  const db = await banco();
  return new Promise((ok, falha) => {
    const tx = db.transaction(store, modo);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(req ? req.result : undefined);
    tx.onerror = () => falha(tx.error);
    tx.onabort = () => falha(tx.error);
  });
}
const ler = (chave) => op('dados', 'readonly', (s) => s.get(chave)).catch(() => undefined);
const gravar = (chave, valor) => op('dados', 'readwrite', (s) => s.put(valor, chave)).catch(() => {});

// Falha de REDE (servidor fora do ar / sem internet): o erro nao tem status HTTP.
export const ehFalhaDeRede = (err) => !!err && !err.status;

export const uuid = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16); }));

// ---------- copia da loja ----------
const chaveCat = (tenantId, terminalId) => `cat:${tenantId}:${terminalId}`;

export async function atualizarCopia(tenantId, terminalId) {
  const dados = await api.get(`/pdv/offline/dados?terminal_id=${terminalId}`);
  const produtos = [];
  for (let offset = 0; offset < 50000; offset += 1000) {
    const lote = await api.get(`/products/search?q=&catalogo=1&limit=1000&offset=${offset}&terminal_id=${terminalId}`);
    produtos.push(...lote);
    if (lote.length < 1000) break;
  }
  const copia = { gerado_em: new Date().toISOString(), dados, produtos };
  await gravar(chaveCat(tenantId, terminalId), copia);
  return copia;
}
export const lerCopia = (tenantId, terminalId) => ler(chaveCat(tenantId, terminalId));

// Terminais e caixa aberto (para abrir o PDV sem internet).
export const guardarTerminais = (tenantId, lista) => gravar(`terminais:${tenantId}`, lista);
export const lerTerminais = (tenantId) => ler(`terminais:${tenantId}`);
export const guardarCaixa = (tenantId, terminalId, sessao) => gravar(`caixa:${tenantId}:${terminalId}`, sessao);
export const lerCaixa = (tenantId, terminalId) => ler(`caixa:${tenantId}:${terminalId}`);

const normalizar = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Busca na copia, devolvendo o MESMO formato de /products/search (q, barcode, ids, limit, offset).
export function buscarNaCopia(copia, qs) {
  const p = new URLSearchParams(qs);
  const produtos = (copia && copia.produtos) || [];
  let lista;
  if (p.get('ids')) {
    const ids = new Set(p.get('ids').split(','));
    lista = produtos.filter((x) => ids.has(x.id));
  } else if (p.get('barcode')) {
    const ean = p.get('barcode');
    const pack = ((copia.dados && copia.dados.packs) || []).find((k) => k.ean === ean);
    if (pack) {
      const prod = produtos.find((x) => x.id === pack.product_id);
      lista = prod ? [{ ...prod, quantidade_pack: pack.quantidade_minima, faixa_pack_id: pack.faixa_id }] : [];
    } else lista = produtos.filter((x) => x.barcode === ean);
  } else {
    const termo = normalizar(p.get('q'));
    lista = produtos.filter((x) => !termo || normalizar(x.nome).includes(termo));
  }
  lista = lista.slice().sort((a, b) => ((Number(b.saldo ?? 1) > 0) - (Number(a.saldo ?? 1) > 0)) || a.nome.localeCompare(b.nome));
  const offset = Number(p.get('offset') || 0);
  const limit = Number(p.get('limit') || 30);
  return lista.slice(offset, offset + limit);
}

// Venda feita sem internet: baixa o saldo na copia (aviso de "acabando" continua certo ate a internet voltar).
export async function baixarNaCopia(tenantId, terminalId, itens) {
  const copia = await lerCopia(tenantId, terminalId);
  if (!copia) return;
  for (const i of itens) {
    const prod = copia.produtos.find((x) => x.id === i.product_id);
    if (prod && prod.saldo !== null && prod.saldo !== undefined && !prod.tem_ficha_tecnica) prod.saldo = Number(prod.saldo) - Number(i.quantidade);
  }
  await gravar(chaveCat(tenantId, terminalId), copia);
}

// ---------- fila de vendas ----------
export async function guardarNaFila(venda) {
  await op('fila', 'readwrite', (s) => s.put(venda));
  // numero local de controle (OFF-1, OFF-2...) por terminal
}
export async function proximoNumeroLocal(tenantId, terminalId) {
  const chave = `numoff:${tenantId}:${terminalId}`;
  const n = Number((await ler(chave)) || 0) + 1;
  await gravar(chave, n);
  return n;
}
export async function filaDa(tenantId) {
  const todas = (await op('fila', 'readonly', (s) => s.getAll()).catch(() => [])) || [];
  return todas.filter((v) => v.tenantId === tenantId).sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em)));
}
const tirarDaFila = (id) => op('fila', 'readwrite', (s) => s.delete(id));
const atualizarNaFila = (venda) => op('fila', 'readwrite', (s) => s.put(venda));

let enviando = false;
// Envia a fila em ordem. Para no primeiro erro de rede (a internet caiu de novo) e tenta de novo depois.
// Venda recusada pelo servidor (ex.: caixa fechado, forma desativada) fica na fila com o motivo, para a pessoa ver.
// aoProgresso({ feitas, total }). Devolve { enviadas, faltas: [{ numero_local, numero, faltas }], erros, rede }.
export async function enviarFila(tenantId, aoProgresso) {
  if (enviando) return { ocupado: true };
  enviando = true;
  const r = { enviadas: 0, faltas: [], erros: 0, rede: false };
  try {
    const fila = await filaDa(tenantId);
    let feitas = 0;
    for (const v of fila) {
      if (aoProgresso) aoProgresso({ feitas, total: fila.length });
      try {
        const resp = await api.post('/sales/offline', v.payload);
        await tirarDaFila(v.id);
        r.enviadas += 1;
        if (resp && resp.offline_faltas && resp.offline_faltas.length) r.faltas.push({ numero_local: v.numero_local, numero: resp.numero, faltas: resp.offline_faltas });
      } catch (err) {
        if (ehFalhaDeRede(err)) { r.rede = true; break; }
        if (err.status === 401) { r.rede = true; break; } // login expirou: envia depois de entrar de novo
        r.erros += 1;
        await atualizarNaFila({ ...v, erro: err.message, erro_em: new Date().toISOString() });
      }
      feitas += 1;
      if (aoProgresso) aoProgresso({ feitas, total: fila.length });
    }
  } finally {
    enviando = false;
  }
  return r;
}

// Tira da fila uma venda que o servidor recusou (a pessoa decidiu descartar, ex.: lancou de novo com internet).
export const descartarDaFila = (id) => tirarDaFila(id);
