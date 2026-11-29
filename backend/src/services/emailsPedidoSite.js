// E-mails da loja online (varejo / e-commerce) para o cliente, com o resumo do pedido:
//  - 'recebido': o pedido entrou (pagamento na entrega/retirada, ou Pix/cartao ainda aguardando o pagamento);
//  - 'aprovado': o pagamento pelo site foi aprovado (pedido confirmado).
// Os de "enviado" (com rastreio) e "pronto para retirada" ficam em pedidosSite.avisarCliente.
// Loja do tipo cardapio nao usa (o cliente acompanha o pedido na tela, ao vivo). Falha de e-mail nunca derruba o pedido.
const pool = require('../db/pool');
const email = require('./email');

const db = () => pool.producao;
const brl = (v) => `R$ ${Number(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fone = (t) => {
  const d = String(t || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return String(t || '');
};
const qtd = (q) => String(Number(q)).replace('.', ',');
const FORMA = { dinheiro: 'dinheiro', pix: 'Pix', cartao_credito: 'cartão de crédito', cartao_debito: 'cartão de débito', cartao: 'cartão' };

// Endereco da loja para o link "acompanhe o pedido": dominio proprio > subdominio > link no endereco do sistema.
async function linkDaLoja(loja) {
  const lv = require('./lojaVirtual'); // aqui (lojaVirtual tambem usa este modulo)
  const dominios = await lv.dominiosDaLoja(db(), loja.id);
  return lv.enderecosDaLoja(loja, dominios, process.env.URL_PUBLICA || '').link_principal || null;
}

async function dadosDoPedido(orderId) {
  const o = (await db().query(
    `SELECT o.id, o.tenant_id, o.numero, o.tipo, o.endereco, o.taxa_entrega, o.desconto, o.desconto_pix, o.forma_pagamento_prevista, o.troco_para,
            o.pagamento_online, o.pagamento_status, o.frete_servico_nome, o.frete_prazo_dias, o.lv_fluxo, o.status, a.email, a.nome AS conta_nome, o.cliente_nome
     FROM orders o LEFT JOIN lv_contas a ON a.id = o.lv_conta_id WHERE o.id = $1`,
    [orderId]
  )).rows[0];
  if (!o || o.lv_fluxo !== 'ecommerce' || !o.email) return null;
  const itens = (await db().query(
    `SELECT COALESCE(lp.nome_site, p.nome) AS nome, oi.quantidade, oi.subtotal FROM order_items oi JOIN products p ON p.id = oi.product_id
     LEFT JOIN lv_produtos lp ON lp.product_id = oi.product_id WHERE oi.order_id = $1 ORDER BY p.nome, oi.id`,
    [orderId]
  )).rows;
  const loja = (await db().query(`SELECT * FROM lv_lojas WHERE tenant_id = $1`, [o.tenant_id])).rows[0];
  if (!loja) return null;
  return { o, itens, loja };
}

// Texto e HTML do e-mail. tipo: 'recebido' | 'aprovado'.
function montar({ o, itens, loja }, tipo, link) {
  const subtotal = itens.reduce((s, i) => s + Number(i.subtotal), 0);
  const total = subtotal + Number(o.taxa_entrega || 0) - Number(o.desconto || 0);
  const primeiroNome = String(o.cliente_nome || o.conta_nome || '').trim().split(' ')[0] || 'cliente';
  const online = !!o.pagamento_online;
  const urlPedido = link ? `${link}/pedidos/${o.id}` : null;

  let assunto;
  let abertura;
  let proximo;
  if (tipo === 'aprovado') {
    assunto = `Pagamento aprovado: pedido nº ${o.numero} confirmado`;
    abertura = `Recebemos o pagamento do seu pedido nº ${o.numero}. Ele está confirmado!`;
    proximo = o.tipo === 'entrega'
      ? 'Agora vamos separar e embalar. Quando for enviado, você recebe outro e-mail com o código de rastreio.'
      : 'Agora vamos separar. Avisamos por e-mail quando estiver pronto para retirada.';
  } else if (online) {
    assunto = `Recebemos seu pedido nº ${o.numero}: aguardando o pagamento`;
    abertura = `Recebemos seu pedido nº ${o.numero}. Ele será confirmado assim que o pagamento (${FORMA[o.pagamento_online] || o.pagamento_online}) for aprovado.`;
    proximo = o.pagamento_online === 'pix'
      ? 'Se ainda não pagou, abra o pedido pelo link abaixo para ver o QR Code do Pix. Pix não pago no prazo cancela o pedido.'
      : 'Assim que o pagamento for aprovado, você recebe a confirmação por e-mail.';
  } else {
    assunto = `Recebemos seu pedido nº ${o.numero}`;
    const forma = FORMA[o.forma_pagamento_prevista] || o.forma_pagamento_prevista || '';
    abertura = `Recebemos seu pedido nº ${o.numero}.`;
    proximo = `O pagamento é na ${o.tipo === 'entrega' ? 'entrega' : 'retirada'}${forma ? ` (${forma}${o.troco_para ? `, troco para ${brl(o.troco_para)}` : ''})` : ''}. `
      + (o.tipo === 'entrega' ? 'Avisamos quando sair para entrega.' : 'Avisamos por e-mail quando estiver pronto para retirada.');
  }

  const entrega = o.tipo === 'entrega'
    ? `Entrega em: ${o.endereco}${o.frete_servico_nome ? `\nEnvio: ${o.frete_servico_nome}${o.frete_prazo_dias ? ` (até ${o.frete_prazo_dias} dias úteis após o pagamento)` : ''}` : ''}`
    : `Retirada na loja${loja.endereco ? `: ${loja.endereco}` : ''}`;
  const linhasTotais = [
    ['Produtos', brl(subtotal)],
    ...(Number(o.taxa_entrega) > 0 ? [[o.frete_servico_nome ? `Frete (${o.frete_servico_nome})` : 'Entrega', brl(o.taxa_entrega)]] : (o.tipo === 'entrega' ? [['Frete', 'grátis']] : [])),
    ...(Number(o.desconto) > 0 ? [['Desconto', `- ${brl(o.desconto)}`]] : []),
  ];

  const texto = [
    `Olá, ${primeiroNome}!`, '', abertura, '',
    'Resumo do pedido:',
    ...itens.map((i) => `  ${qtd(i.quantidade)}x ${i.nome} - ${brl(i.subtotal)}`),
    '',
    ...linhasTotais.map(([a, b]) => `${a}: ${b}`),
    `Total: ${brl(total)}`, '',
    entrega, '',
    proximo,
    ...(urlPedido ? ['', `Acompanhe seu pedido: ${urlPedido}`] : []),
    '', `Obrigado por comprar na ${loja.nome}!`,
    ...(loja.whatsapp ? [`Dúvidas? WhatsApp ${fone(loja.whatsapp)}`] : []),
  ].join('\n');

  const td = 'padding:6px 0;border-bottom:1px solid #eee';
  const html = `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#1d1d1f">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<div style="background:#fff;border-radius:12px;padding:24px">
<h1 style="font-size:20px;margin:0 0 12px">${esc(assunto)}</h1>
<p style="margin:0 0 8px">Olá, ${esc(primeiroNome)}!</p>
<p style="margin:0 0 16px">${esc(abertura)}</p>
<table style="width:100%;border-collapse:collapse;font-size:14px">
${itens.map((i) => `<tr><td style="${td}">${esc(qtd(i.quantidade))}x ${esc(i.nome)}</td><td style="${td};text-align:right;white-space:nowrap">${esc(brl(i.subtotal))}</td></tr>`).join('\n')}
${linhasTotais.map(([a, b]) => `<tr><td style="padding:4px 0;color:#555">${esc(a)}</td><td style="padding:4px 0;text-align:right;color:#555">${esc(b)}</td></tr>`).join('\n')}
<tr><td style="padding:8px 0;font-weight:bold;font-size:16px">Total</td><td style="padding:8px 0;text-align:right;font-weight:bold;font-size:16px">${esc(brl(total))}</td></tr>
</table>
<p style="margin:16px 0 8px;font-size:14px;white-space:pre-line">${esc(entrega)}</p>
<p style="margin:0 0 16px;font-size:14px">${esc(proximo)}</p>
${urlPedido ? `<p style="margin:0 0 8px"><a href="${esc(urlPedido)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">Acompanhar pedido</a></p>` : ''}
</div>
<p style="text-align:center;color:#777;font-size:12px;margin:16px 0 0">Obrigado por comprar na ${esc(loja.nome)}!${loja.whatsapp ? ` · WhatsApp ${esc(fone(loja.whatsapp))}` : ''}</p>
</div></body></html>`;
  return { assunto, texto, html };
}

// Envia (sem esperar; erros so no log). tipo: 'recebido' | 'aprovado'.
function avisar(orderId, tipo) {
  if (!email.disponivel()) return;
  (async () => {
    const d = await dadosDoPedido(orderId);
    if (!d) return;
    if (tipo === 'recebido' && d.o.pagamento_status === 'aprovado') return; // cartao aprovado na hora: vai so o "aprovado"
    if (d.o.status === 'cancelado') return;
    const link = await linkDaLoja(d.loja).catch(() => null);
    const m = montar(d, tipo, link);
    await email.enviar({ para: d.o.email, assunto: m.assunto, texto: m.texto, html: m.html, nomeRemetente: d.loja.nome });
  })().catch((err) => console.error(`loja virtual: e-mail "${tipo}" do pedido`, err.message));
}

module.exports = { avisar, montar };
