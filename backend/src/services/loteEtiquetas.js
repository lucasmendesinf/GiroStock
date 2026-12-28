// "Faturar e gerar etiquetas" em lote (Loja virtual › Pedidos do site): para varios pedidos de uma vez,
//  1. emite a NF-e de venda de quem ainda nao tem (com a NF-e ligada na loja);
//  2. pega a etiqueta no lugar certo de cada pedido, sem o lojista sair do GiroStock:
//     - Mercado Livre com Mercado Envios (coleta, agencia, Flex): etiqueta do Mercado Livre (o XML da nota vai antes);
//     - loja propria (site) e Mercado Livre com envio por conta do vendedor: etiqueta do Melhor Envio (saldo da conta;
//       o valor e mostrado e confirmado antes);
//     - Full: o Mercado Livre envia (sem etiqueta);
//  3. junta tudo num PDF, na ordem dos pedidos: etiqueta e logo depois o DANFE de cada caixa;
//  4. leva o pedido para a etapa que a empresa escolheu para o canal (Loja virtual › Nota fiscal), se escolheu.
// Roda em segundo plano (a tela acompanha); pedido com problema fica de fora com o motivo, os outros seguem.
// Pode ser gerado de novo: nota e etiqueta ja feitas sao reaproveitadas (nada e pago duas vezes).
const { PDFDocument } = require('pdf-lib');
const pool = require('../db/pool');
const fiscal = require('./fiscal');
const frete = require('./frete');
const pedidosSite = require('./pedidosSite');
const faturamento = require('./faturamento');
const lv = require('./lojaVirtual');
const { logAudit } = require('../utils/audit');
const { HttpError } = require('../utils/http');

const MAX = 50;
const n2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const mlv = () => require('./mercadoLivreVendas');
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// De onde vem a etiqueta deste pedido.
function fonteDaEtiqueta(o) {
  if (o.origem === 'mercado_livre') {
    if (o.ml_logistica === 'fulfillment') return 'full';
    return mlv().usaMercadoEnvios(o) ? 'mercado_livre' : 'melhor_envio';
  }
  return o.frete_servico_id ? 'melhor_envio' : 'nenhuma';
}
const FONTE = { mercado_livre: 'Mercado Livre (Mercado Envios)', melhor_envio: 'Melhor Envio', full: 'Full: o Mercado Livre envia', nenhuma: 'Sem etiqueta (retirada ou entrega própria)' };
const temEtiquetaMe = (o) => !!o.me_envio_id && o.me_status !== 'canceled';

async function carregarPedidos(tenantId, ids) {
  if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'escolha os pedidos');
  const unicos = [...new Set(ids.map(String))];
  if (unicos.length > MAX) throw new HttpError(400, `no máximo ${MAX} pedidos por vez`);
  if (unicos.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) throw new HttpError(400, 'pedido inválido');
  const rows = (await pool.query(
    `SELECT o.*, COALESCE((SELECT SUM(oi.subtotal) FROM order_items oi WHERE oi.order_id = o.id), 0) AS subtotal
     FROM orders o WHERE o.tenant_id = $1 AND o.id = ANY($2::uuid[]) AND o.origem IN ('loja_virtual', 'mercado_livre') AND o.lv_fluxo = 'ecommerce'`,
    [tenantId, unicos]
  )).rows;
  const porId = new Map(rows.map((r) => [r.id, r]));
  if (porId.size !== unicos.length) throw new HttpError(404, 'pedido não encontrado');
  return unicos.map((id) => porId.get(id));
}

// O pedido pode entrar no lote? null = pode; senao o motivo.
function impedimento(o) {
  if (['cancelado', 'finalizado'].includes(o.status)) return o.status === 'cancelado' ? 'pedido cancelado' : 'pedido já entregue';
  if (o.status === 'saiu_entrega') return 'pedido já enviado';
  if (o.pagamento_online && o.pagamento_status !== 'aprovado') return 'aguardando o pagamento do cliente';
  if (o.tipo !== 'entrega') return 'retirada na loja: não tem etiqueta';
  if (o.origem === 'mercado_livre' && o.ml_logistica === 'fulfillment') return 'Full: o Mercado Livre envia (sem etiqueta)';
  return null;
}

// Melhor Envio para venda do Mercado Livre sem Mercado Envios: escolhe o servico mais barato entre os da loja.
async function cotarParaMl(loja, o) {
  const dest = o.frete_destino || {};
  const itens = (await pool.query(`SELECT product_id, quantidade, preco_unitario FROM order_items WHERE order_id = $1`, [o.id])).rows;
  const produtos = await frete.produtosParaCotar(pool, loja, itens);
  let lista;
  try {
    lista = await frete.cotarNaTransportadora(loja, String(dest.cep || '').replace(/\D/g, ''), produtos);
  } catch (err) {
    throw new HttpError(502, `não foi possível cotar o frete no Melhor Envio: ${err.message}`);
  }
  const op = (lista || []).slice().sort((a, b) => a.preco - b.preco)[0];
  if (!op) throw new HttpError(422, 'nenhuma transportadora do Melhor Envio atende este CEP com os serviços escolhidos (Loja virtual › Entrega)');
  return { id: op.id, nome: op.transportadora ? `${op.transportadora} ${op.nome}` : op.nome, custo: n2(op.preco), prazo: op.prazo_dias || null, pacotes: op.pacotes || null };
}

function pendenciaMelhorEnvio(loja) {
  if (!loja.me_token_cript) return 'conecte a conta do Melhor Envio (Loja virtual › Entrega)';
  const faltam = frete.pendenciasEnvio({ ...loja, envio_ativo: true }).filter((p) => !/conecte/.test(p));
  return faltam.length ? faltam[0] : null;
}

// Previa: o que vai acontecer com cada pedido e quanto sai do saldo do Melhor Envio.
async function previa(user, ids) {
  const loja = await lv.lojaDaEmpresa(pool, user.tenantId);
  const pedidos = await carregarPedidos(user.tenantId, ids);
  const mlConectado = pedidos.some((o) => o.origem === 'mercado_livre') ? (await require('./mercadoLivre').situacaoConta(user.tenantId)).conectado : true;
  const out = [];
  for (const o of pedidos) {
    const fonte = fonteDaEtiqueta(o);
    const nota = await fiscal.notaDoPedidoAtual(pool, user.tenantId, o.id);
    const linha = {
      id: o.id, numero: o.numero, canal: o.origem === 'mercado_livre' ? 'mercado_livre' : 'site', cliente: o.cliente_nome,
      nota: nota && nota.situacao === 'autorizada' ? 'tem' : loja.nfe_envio ? 'emitir' : 'desligada',
      etiqueta: fonte, etiqueta_nome: FONTE[fonte], ja_tem_etiqueta: fonte === 'melhor_envio' ? temEtiquetaMe(o) : false,
      custo: 0, servico: null, problema: impedimento(o),
    };
    if (!linha.problema && fonte === 'melhor_envio' && !linha.ja_tem_etiqueta) {
      const pend = pendenciaMelhorEnvio(loja);
      if (pend) linha.problema = pend;
      else if (o.frete_servico_id) { linha.custo = n2(o.frete_custo); linha.servico = o.frete_servico_nome; }
      else {
        try { const c = await cotarParaMl(loja, o); linha.custo = c.custo; linha.servico = c.nome; } catch (err) { linha.problema = err.message; }
      }
    }
    if (!linha.problema && fonte === 'melhor_envio' && !loja.nfe_envio && !loja.envio_declaracao && !linha.ja_tem_etiqueta) {
      linha.problema = 'o Melhor Envio pede a NF-e ou a declaração de conteúdo: ligue uma das duas (Loja virtual › Nota fiscal ou Entrega)';
    }
    if (!linha.problema && fonte === 'mercado_livre' && !mlConectado) linha.problema = 'conecte a conta do Mercado Livre (Mercado Livre › Conta)';
    if (!linha.problema && fonte === 'mercado_livre' && !loja.nfe_envio && linha.nota !== 'tem') {
      linha.problema = 'o Mercado Livre só libera a etiqueta com a NF-e: ligue a NF-e (Loja virtual › Nota fiscal)';
    }
    out.push(linha);
  }
  const prontos = out.filter((l) => !l.problema);
  return { pedidos: out, total_melhor_envio: n2(prontos.reduce((t, l) => t + l.custo, 0)), prontos: prontos.length, com_problema: out.length - prontos.length };
}

// ---------- geracao ----------
async function iniciar(user, ids, valorConfirmado) {
  const p = await previa(user, ids);
  if (!p.prontos) throw new HttpError(409, 'nenhum dos pedidos escolhidos pode gerar etiqueta agora');
  if (p.total_melhor_envio > 0 && !(Number(valorConfirmado) + 0.009 >= p.total_melhor_envio)) {
    throw new HttpError(409, `confirme o valor das etiquetas do Melhor Envio: R$ ${p.total_melhor_envio.toFixed(2).replace('.', ',')}`);
  }
  // um lote por vez por empresa (evita comprar a mesma etiqueta em dois lotes ao mesmo tempo)
  await pool.query(`UPDATE lotes_etiquetas SET situacao = 'interrompido' WHERE tenant_id = $1 AND situacao = 'processando' AND criado_em < now() - interval '15 minutes'`, [user.tenantId]);
  if ((await pool.query(`SELECT 1 FROM lotes_etiquetas WHERE tenant_id = $1 AND situacao = 'processando'`, [user.tenantId])).rows.length) {
    throw new HttpError(409, 'já tem um lote sendo gerado: aguarde ele terminar');
  }
  await pool.query(`DELETE FROM lotes_etiquetas WHERE tenant_id = $1 AND criado_em < now() - interval '7 days'`, [user.tenantId]);
  const ordem = p.pedidos.map((l) => l.id);
  const { rows } = await pool.query(
    `INSERT INTO lotes_etiquetas (tenant_id, criado_por, pedidos, resultado) VALUES ($1, $2, $3::uuid[], $4) RETURNING id`,
    [user.tenantId, user.id || null, ordem, JSON.stringify(p.pedidos.map((l) => ({ id: l.id, numero: l.numero, canal: l.canal, situacao: l.problema ? 'problema' : 'aguardando', problema: l.problema || null })))]
  );
  const id = rows[0].id;
  await logAudit(pool, { tenantId: user.tenantId, usuarioId: user.id, acao: 'lote_etiquetas', recurso: 'lotes_etiquetas', recursoId: id, detalhes: { pedidos: ordem.length, prontos: p.prontos, total_melhor_envio: p.total_melhor_envio } });
  processar(user, id, p).catch(async (err) => {
    console.error('lote de etiquetas:', err.message);
    await pool.query(`UPDATE lotes_etiquetas SET situacao = 'interrompido', concluido_em = now() WHERE id = $1`, [id]).catch(() => {});
  });
  return situacao(user.tenantId, id);
}

async function baixarPdfMelhorEnvio(loja, envioId) {
  const cfg = frete.cfgMe(loja);
  let url;
  try { url = await frete.me.linkEtiqueta(cfg, envioId); } catch (err) { throw new HttpError(502, `etiqueta do Melhor Envio: ${err.message}`); }
  const pdf = await frete.me.pdfEtiqueta(cfg, url).catch(() => null);
  return pdf ? { pdf } : { link: url };
}

async function anexar(doc, pdf) {
  const src = await PDFDocument.load(pdf, { ignoreEncryption: true });
  const paginas = await doc.copyPages(src, src.getPageIndices());
  paginas.forEach((pg) => doc.addPage(pg));
  return paginas.length;
}

// Leva o pedido ate a etapa escolhida para o canal (so para frente; nunca volta).
async function aplicarEtapa(user, o, alvo) {
  const status = { em_separacao: 'em_preparo', embalado: 'pronto', enviado: 'saiu_entrega' }[alvo];
  if (!status) return null;
  const ordem = ['novo', 'em_preparo', 'pronto', 'saiu_entrega'];
  let atual = (await pool.query(`SELECT status FROM orders WHERE id = $1`, [o.id])).rows[0].status;
  while (ordem.indexOf(atual) >= 0 && ordem.indexOf(atual) < ordem.indexOf(status)) {
    const para = ordem[ordem.indexOf(atual) + 1];
    await pedidosSite.avancar(pool, user, o.id, { para });
    atual = para;
  }
  return atual;
}

async function processar(user, loteId, p) {
  const loja = await lv.lojaDaEmpresa(pool, user.tenantId);
  const aposLote = await faturamento.regrasAposLote(user.tenantId);
  const doc = await PDFDocument.create();
  const resultado = (await pool.query(`SELECT resultado FROM lotes_etiquetas WHERE id = $1`, [loteId])).rows[0].resultado;
  let paginas = 0;
  const salvar = () => pool.query(`UPDATE lotes_etiquetas SET resultado = $2, paginas = $3 WHERE id = $1`, [loteId, JSON.stringify(resultado), paginas]);
  for (const linha of p.pedidos) {
    const r = resultado.find((x) => x.id === linha.id);
    if (linha.problema) continue;
    r.situacao = 'gerando'; await salvar();
    try {
      let o = await pedidosSite.carregar(pool, user.tenantId, linha.id);
      if (impedimento(o)) throw new HttpError(409, impedimento(o));
      const partes = [];
      // 1. NF-e
      let nota = await fiscal.notaDoPedidoAtual(pool, user.tenantId, o.id);
      if (loja.nfe_envio && (!nota || nota.situacao !== 'autorizada')) {
        try {
          nota = await fiscal.emitirNFeDoPedido(user, o.id);
        } catch (err) {
          await pedidosSite.registrarFalhaNFe(pool, user, o, err);
          throw new HttpError(422, `NF-e não saiu: ${err.message}`);
        }
        if (!nota || nota.situacao !== 'autorizada') throw new HttpError(422, `NF-e não autorizada: ${(nota && nota.motivo) || 'tente de novo'}`);
      }
      // 2. etiqueta
      if (linha.etiqueta === 'mercado_livre') {
        await mlv().enviarNota(user.tenantId, o.id);
        let pdf = null; let erro = null;
        for (let i = 0; i < 4 && !pdf; i++) {
          try { pdf = await mlv().etiqueta(user.tenantId, o.id); } catch (err) { erro = err; if (!/NF-e|nota/i.test(err.message)) break; await esperar(1500 * (i + 1)); }
        }
        if (!pdf) {
          const msg = erro ? erro.message : 'não saiu';
          throw new HttpError(422, `etiqueta do Mercado Livre: ${msg}${/nota|NF-e|processando/i.test(msg) ? ' (tente de novo em alguns minutos)' : ''}`);
        }
        partes.push(pdf);
      } else if (linha.etiqueta === 'melhor_envio') {
        o = await pedidosSite.carregar(pool, user.tenantId, o.id);
        if (!temEtiquetaMe(o)) {
          if (!o.frete_servico_id) {
            // venda do Mercado Livre por conta do vendedor: servico mais barato da loja
            const c = await cotarParaMl(loja, o);
            await pool.query(
              `UPDATE orders SET frete_servico_id = $2, frete_servico_nome = $3, frete_custo = $4, frete_prazo_dias = $5, frete_volumes = COALESCE($6, frete_volumes) WHERE id = $1`,
              [o.id, c.id, c.nome, c.custo, c.prazo, c.pacotes ? JSON.stringify(c.pacotes) : null]
            );
            o = await pedidosSite.carregar(pool, user.tenantId, o.id);
          }
          const chave = nota && nota.situacao === 'autorizada' ? nota.chave : null;
          const comprada = await frete.comprarEtiqueta(pool, loja, o, { nfe: chave });
          await pool.query(
            `UPDATE orders SET me_envio_id = $2, me_status = $3, me_etiqueta_em = now(), rastreio_codigo = COALESCE($4, rastreio_codigo), rastreio_manual = false, transportadora = COALESCE(transportadora, $5), atualizado_em = now() WHERE id = $1`,
            [o.id, comprada.id, comprada.status || 'released', comprada.codigo || null, o.frete_servico_nome || null]
          );
          await logAudit(pool, { tenantId: user.tenantId, usuarioId: user.id, acao: 'pedido_site_etiqueta', recurso: 'orders', recursoId: o.id, detalhes: { numero: o.numero, me_envio_id: comprada.id, servico: o.frete_servico_nome, lote: loteId } });
          o = await pedidosSite.carregar(pool, user.tenantId, o.id);
        }
        const et = await baixarPdfMelhorEnvio(loja, o.me_envio_id);
        if (et.pdf) partes.push(et.pdf); else r.link_etiqueta = et.link;
      }
      // 3. DANFE logo depois da etiqueta
      if (nota && nota.situacao === 'autorizada') partes.push((await fiscal.danfePdf(user.tenantId, nota.id)).pdf);
      for (const pdf of partes) paginas += await anexar(doc, pdf);
      // 4. etapa escolhida para o canal
      const canal = faturamento.canalDoPedido(o);
      const alvo = canal ? aposLote[canal.chave] : 'manter';
      try { r.etapa = await aplicarEtapa(user, o, alvo); } catch (err) { r.aviso = `etiqueta pronta, mas não mudou a etapa: ${err.message}`; }
      r.situacao = 'pronto';
      r.nota = nota && nota.situacao === 'autorizada' ? nota.numero : null;
      r.etiqueta = linha.etiqueta;
    } catch (err) {
      r.situacao = 'problema';
      r.problema = String(err.message).slice(0, 300);
    }
    await salvar();
  }
  const pdf = paginas ? Buffer.from(await doc.save()) : null;
  await pool.query(`UPDATE lotes_etiquetas SET situacao = 'pronto', resultado = $2, paginas = $3, pdf = $4, concluido_em = now() WHERE id = $1`, [loteId, JSON.stringify(resultado), paginas, pdf]);
}

async function situacao(tenantId, id) {
  const l = (await pool.query(`SELECT id, situacao, resultado, paginas, criado_em, concluido_em, pdf IS NOT NULL AS tem_pdf FROM lotes_etiquetas WHERE id = $1 AND tenant_id = $2`, [id, tenantId])).rows[0];
  if (!l) throw new HttpError(404, 'lote não encontrado');
  const res = l.resultado || [];
  return {
    id: l.id, situacao: l.situacao, paginas: l.paginas, tem_pdf: l.tem_pdf, criado_em: l.criado_em, concluido_em: l.concluido_em,
    pedidos: res, prontos: res.filter((x) => x.situacao === 'pronto').length, com_problema: res.filter((x) => x.situacao === 'problema').length,
    faltam: res.filter((x) => ['aguardando', 'gerando'].includes(x.situacao)).length,
  };
}

async function pdfDoLote(tenantId, id) {
  const l = (await pool.query(`SELECT pdf, criado_em FROM lotes_etiquetas WHERE id = $1 AND tenant_id = $2`, [id, tenantId])).rows[0];
  if (!l) throw new HttpError(404, 'lote não encontrado');
  if (!l.pdf) throw new HttpError(409, 'este lote não tem PDF (nenhum pedido ficou pronto)');
  return l.pdf;
}

module.exports = { previa, iniciar, situacao, pdfDoLote, fonteDaEtiqueta, MAX };
