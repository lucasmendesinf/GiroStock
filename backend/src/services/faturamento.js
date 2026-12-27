// Faturamento por canal de venda: QUANDO a NF-e de venda (modelo 55) sai em cada canal.
//  - ao_entrar: assim que a venda entra paga (Mercado Livre: ao receber a venda; loja propria: ao aprovar o pagamento).
//  - em_separacao / embalado / enviado / entregue: quando o pedido chega nessa etapa.
//  - manual: so pelo botao "Emitir NF-e" do pedido.
// Vale so com a NF-e ligada na loja virtual (lv_lojas.nfe_envio) e para pedidos enviados (transportadora/marketplace).
// Canal novo (ex.: Shopee, Magalu, MadeiraMadeira): acrescentar em CANAIS com a origem dos pedidos e as etapas que fazem
// sentido para ele. Se a nota falhar, o motivo fica no pedido e o botao "Emitir NF-e" aparece (nada se perde).
const pool = require('../db/pool');
const { HttpError } = require('../utils/http');
const { logAudit } = require('../utils/audit');

const QUANDO = {
  ao_entrar: { nome: 'Assim que a venda entrar (paga)', status: null },
  em_separacao: { nome: 'Ao começar a separar', status: 'em_preparo' },
  embalado: { nome: 'Ao marcar como embalado', status: 'pronto' },
  enviado: { nome: 'Ao enviar', status: 'saiu_entrega' },
  entregue: { nome: 'Ao entregar (no final)', status: 'finalizado' },
  manual: { nome: 'Só pelo botão "Emitir NF-e"', status: null },
};

// Depois de gerar as etiquetas em lote: em que etapa o pedido fica (cada empresa escolhe, por canal).
const APOS_LOTE = {
  manter: 'Não mudar a etapa',
  em_separacao: 'Em separação',
  embalado: 'Embalado, aguardando envio',
  enviado: 'Enviado',
};

const CANAIS = [
  {
    chave: 'loja_virtual', nome: 'Loja própria (site)', modulo: 'loja_virtual', padrao: 'embalado',
    opcoes: ['ao_entrar', 'em_separacao', 'embalado', 'enviado', 'entregue', 'manual'],
    dica: 'Pedidos do site enviados por transportadora. Com a etiqueta do Melhor Envio pedindo a chave da nota, fature até "embalado".',
    aposLote: ['manter', 'em_separacao', 'embalado', 'enviado'], aposPadrao: 'manter',
    doPedido: (o) => o.origem === 'loja_virtual' && !!o.frete_servico_id,
  },
  {
    chave: 'mercado_livre', nome: 'Mercado Livre', modulo: 'mercado_livre', padrao: 'embalado',
    opcoes: ['ao_entrar', 'em_separacao', 'embalado', 'manual'],
    dica: 'A etiqueta do Mercado Envios só libera com a nota: o envio e a entrega vêm do Mercado Livre, por isso não dá para faturar depois deles.',
    // "Enviado" do Mercado Envios vem do Mercado Livre (quando a transportadora coleta/recebe o pacote)
    aposLote: ['manter', 'em_separacao', 'embalado'], aposPadrao: 'manter',
    doPedido: (o) => o.origem === 'mercado_livre',
  },
];
const POR_CHAVE = Object.fromEntries(CANAIS.map((c) => [c.chave, c]));
const canalDoPedido = (o) => CANAIS.find((c) => c.doPedido(o)) || null;

async function lerSalvas(tenantId, db) {
  return new Map((await db.query(`SELECT canal, quando, apos_lote FROM faturamento_canais WHERE tenant_id = $1`, [tenantId])).rows.map((r) => [r.canal, r]));
}
// { canal: quando }
async function regras(tenantId, db = pool) {
  const salvas = await lerSalvas(tenantId, db);
  return Object.fromEntries(CANAIS.map((c) => { const q = (salvas.get(c.chave) || {}).quando; return [c.chave, c.opcoes.includes(q) ? q : c.padrao]; }));
}
// { canal: apos_lote }
async function regrasAposLote(tenantId, db = pool) {
  const salvas = await lerSalvas(tenantId, db);
  return Object.fromEntries(CANAIS.map((c) => { const a = (salvas.get(c.chave) || {}).apos_lote; return [c.chave, c.aposLote.includes(a) ? a : c.aposPadrao]; }));
}

// Para a tela: canais que a empresa tem (pelos modulos), com a regra atual e as opcoes.
async function listar(user) {
  const r = await regras(user.tenantId);
  const ap = await regrasAposLote(user.tenantId);
  const nfe = !!((await pool.query(`SELECT nfe_envio FROM lv_lojas WHERE tenant_id = $1`, [user.tenantId])).rows[0] || {}).nfe_envio;
  return {
    nfe_ligada: nfe,
    canais: CANAIS.filter((c) => user.modulos && user.modulos[c.modulo]).map((c) => ({
      chave: c.chave, nome: c.nome, dica: c.dica, quando: r[c.chave], padrao: c.padrao,
      opcoes: c.opcoes.map((q) => ({ chave: q, nome: QUANDO[q].nome })),
      apos_lote: ap[c.chave], apos_padrao: c.aposPadrao, opcoes_apos: c.aposLote.map((a) => ({ chave: a, nome: APOS_LOTE[a] })),
    })),
  };
}

// b: { quando?, apos_lote? } (o que nao vier fica como esta)
async function salvar(user, canal, b = {}) {
  const c = POR_CHAVE[canal];
  if (!c || !(user.modulos && user.modulos[c.modulo])) throw new HttpError(404, 'canal de venda não encontrado');
  const quando = b.quando === undefined ? undefined : String(b.quando);
  const apos = b.apos_lote === undefined ? undefined : String(b.apos_lote);
  if (quando === undefined && apos === undefined) throw new HttpError(400, 'nada para salvar');
  if (quando !== undefined && !c.opcoes.includes(quando)) throw new HttpError(400, `para ${c.nome}, escolha uma destas: ${c.opcoes.map((q) => QUANDO[q].nome).join('; ')}`);
  if (apos !== undefined && !c.aposLote.includes(apos)) throw new HttpError(400, `para ${c.nome}, depois das etiquetas: ${c.aposLote.map((a) => APOS_LOTE[a]).join('; ')}`);
  await pool.query(
    `INSERT INTO faturamento_canais (tenant_id, canal, quando, apos_lote, atualizado_por) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, canal) DO UPDATE SET quando = COALESCE(EXCLUDED.quando, faturamento_canais.quando),
       apos_lote = COALESCE(EXCLUDED.apos_lote, faturamento_canais.apos_lote), atualizado_em = now(), atualizado_por = EXCLUDED.atualizado_por`,
    [user.tenantId, canal, quando === undefined ? null : quando, apos === undefined ? null : apos, user.id || null]
  );
  await logAudit(pool, { tenantId: user.tenantId, usuarioId: user.id, acao: 'faturamento_canal', recurso: 'faturamento_canais', recursoId: null, detalhes: { canal, ...(quando !== undefined ? { quando } : {}), ...(apos !== undefined ? { apos_lote: apos } : {}) } });
  return listar(user);
}

// Emite a NF-e do pedido se a regra do canal pede neste momento. evento: 'entrou' ou a etapa nova (status).
// Erro na emissao fica no pedido (registrarFalha). Devolve true se tentou emitir.
async function aoEvento(user, o, evento, registrarFalha) {
  const c = canalDoPedido(o);
  if (!c) return false;
  const nfe = ((await pool.query(`SELECT nfe_envio FROM lv_lojas WHERE tenant_id = $1`, [user.tenantId])).rows[0] || {}).nfe_envio;
  if (!nfe) return false;
  const quando = (await regras(user.tenantId))[c.chave];
  const agora = quando === 'ao_entrar' ? evento === 'entrou' : QUANDO[quando].status !== null && QUANDO[quando].status === evento;
  if (!agora) return false;
  const fiscal = require('./fiscal');
  try {
    await fiscal.emitirNFeDoPedido(user, o.id);
  } catch (err) {
    if (registrarFalha) await registrarFalha(err);
  }
  if (o.origem === 'mercado_livre') await require('./mercadoLivreVendas').enviarNota(user.tenantId, o.id).catch(() => {});
  return true;
}

module.exports = { QUANDO, APOS_LOTE, CANAIS, regras, regrasAposLote, listar, salvar, aoEvento, canalDoPedido };
