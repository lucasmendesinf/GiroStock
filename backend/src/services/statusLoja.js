// Status da loja: abrir, pausar e fechar o recebimento de pedidos por canal (site, iFood, 99Food), por estabelecimento.
//
// - Registro em loja_pausas (tipo pausa | fechada | aberta, canais, inicio, fim, motivo). Fim no passado ou encerrado_em = acabou.
// - Site: a copia do que vale para o site fica em lv_lojas.pausas (a API publica le sem consulta extra); recebendoPedidos() aplica.
// - iFood: pausa/fechamento viram uma interrupcao na Merchant API (o iFood exige o fim; sem fim = 7 dias). Abrir antes = apaga.
//   A situacao mostrada vem do proprio iFood (GET status), que tambem avisa quando o iFood deixa a loja indisponivel.
// - 99Food: a API publica nao tem abrir/fechar loja. O GiroStock registra e avisa para pausar tambem no app da 99Food.
const { db } = require('../integracoes/comum');
const ifoodApi = require('../integracoes/ifood/api');
const lv = require('./lojaVirtual');
const { logAudit } = require('../utils/audit');
const { assertLocationAccess, canAccessLocation } = require('../utils/access');
const { HttpError } = require('../utils/http');

const CANAIS = ['site', 'ifood', '99food'];
const NOME = { site: 'Site', ifood: 'iFood', '99food': '99Food' };
const FUSO = 'America/Sao_Paulo';
const MAX_PAUSA_MIN = 7 * 24 * 60;
const IFOOD_SEM_FIM_MS = 7 * 24 * 3600e3;
const AVISO_99 = 'A 99Food não permite pausar a loja pela integração: pause também no app ou portal da 99Food.';

// ---------------------------------------------------------------- datas no fuso de Sao Paulo
function partesSP(d) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
}
// Instante de AAAA-MM-DD HH:MM em Sao Paulo (o Brasil nao tem horario de verao desde 2019, mas calcula o deslocamento do dia).
function instanteSP(data, hhmm = '00:00') {
  const chute = new Date(`${data}T${hhmm}:00Z`);
  const p = partesSP(chute);
  const comoSP = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return new Date(chute.getTime() + (chute.getTime() - comoSP));
}
const hojeSP = (d = new Date()) => { const p = partesSP(d); return `${p.year}-${p.month}-${p.day}`; };
function somarDias(data, n) {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// Proximo instante em que o horario do site abre (a partir de "agora"), ou null.
// Aberta agora: a proxima abertura depois que o turno atual fechar.
function proximaAbertura(horarios, agora = new Date(), profundidade = 0) {
  const sit = lv.situacaoHorario(horarios, lv.agoraSP(agora));
  if (sit.aberta) {
    const fim = fimDoExpediente(horarios, agora);
    return fim && profundidade < 7 ? proximaAbertura(horarios, new Date(fim.getTime() + 60e3), profundidade + 1) : null;
  }
  const p = sit.proxima_abertura;
  if (!p) return null;
  const hoje = lv.agoraSP(agora);
  const dias = (p.dia_semana - hoje.dia + 7) % 7;
  const data = somarDias(hoje.data, dias === 0 && p.dia !== 'hoje' ? 7 : dias);
  return instanteSP(data, p.hora);
}
// Instante em que o horario atual (turno aberto agora) fecha, ou null.
function fimDoExpediente(horarios, agora = new Date()) {
  const sit = lv.situacaoHorario(horarios, lv.agoraSP(agora));
  if (!sit.aberta || !sit.fecha_as) return null;
  let fim = instanteSP(hojeSP(agora), sit.fecha_as);
  if (fim <= agora) fim = instanteSP(somarDias(hojeSP(agora), 1), sit.fecha_as);
  return fim;
}

// ---------------------------------------------------------------- canais do estabelecimento
async function local(user, locationId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(locationId || ''))) throw new HttpError(400, 'escolha o estabelecimento');
  const { rows } = await db().query(`SELECT id, nome FROM locations WHERE id = $1 AND tenant_id = $2 AND ativo`, [locationId, user.tenantId]);
  if (rows.length === 0) throw new HttpError(404, 'estabelecimento não encontrado');
  assertLocationAccess(user, locationId, 'mudar o status desta loja');
  return rows[0];
}

// Canais ligados neste estabelecimento: site (loja virtual do estabelecimento), iFood e 99Food conectados.
async function canaisDo(user, locationId) {
  const tem = (k) => !user.modulos || !!user.modulos[k];
  const r = {};
  if (tem('loja_virtual')) {
    const site = (await db().query(`SELECT * FROM lv_lojas WHERE tenant_id = $1 AND location_id = $2`, [user.tenantId, locationId])).rows[0];
    if (site) r.site = site;
  }
  if (tem('delivery_apps')) {
    const integ = (await db().query(
      `SELECT * FROM integracoes_delivery WHERE tenant_id = $1 AND location_id = $2 AND plataforma IN ('ifood', '99food') AND status = 'conectado'`,
      [user.tenantId, locationId]
    )).rows;
    for (const i of integ) r[i.plataforma] = i;
  }
  return r;
}

// Registros que ainda valem (ativos agora ou programados), do estabelecimento.
async function registros(tenantId, locationId, client = db()) {
  return (await client.query(
    `SELECT p.*, u.nome AS criado_por_nome FROM loja_pausas p LEFT JOIN users u ON u.id = p.criado_por
     WHERE p.tenant_id = $1 AND p.location_id = $2 AND p.encerrado_em IS NULL AND (p.fim IS NULL OR p.fim > now())
     ORDER BY p.inicio`, [tenantId, locationId]
  )).rows;
}

// Copia para o site o que vale para ele (lv_lojas.pausas) - chamado a cada mudanca e quando a loja troca de estabelecimento.
async function atualizarSite(tenantId, client = db()) {
  const loja = (await client.query(`SELECT id, location_id FROM lv_lojas WHERE tenant_id = $1`, [tenantId])).rows[0];
  if (!loja) return;
  const lista = loja.location_id ? (await registros(tenantId, loja.location_id, client)).filter((p) => p.canais.includes('site')) : [];
  await client.query(`UPDATE lv_lojas SET pausas = $2 WHERE id = $1`, [loja.id, JSON.stringify(lista.map((p) => ({ id: p.id, tipo: p.tipo, inicio: p.inicio, fim: p.fim, motivo: p.motivo })))]);
}

// ---------------------------------------------------------------- iFood
const cacheIfood = new Map(); // integracao id -> { em, dados }
async function tokenIfood(integ) {
  return require('../integracoes/ifood/servico').tokenDa(integ);
}
async function situacaoNoIfood(integ, { forcar = false } = {}) {
  const c = cacheIfood.get(integ.id);
  if (!forcar && c && Date.now() - c.em < 20e3) return c.dados;
  let dados;
  try {
    const lista = await ifoodApi.statusDaLoja(await tokenIfood(integ), integ.merchant_id);
    const op = lista.find((x) => x.operation === 'DELIVERY') || lista[0] || null;
    const valid = op && Array.isArray(op.validations) ? op.validations.filter((v) => v.state && v.state !== 'OK') : [];
    dados = op ? {
      disponivel: !!op.available,
      estado: op.state || (op.available ? 'OK' : 'CLOSED'),
      mensagem: [op.message && op.message.title, op.message && op.message.subtitle].filter(Boolean).join(': ') || null,
      motivos: valid.map((v) => (v.message && (v.message.subtitle || v.message.title)) || v.code).filter(Boolean),
    } : { disponivel: null, estado: null, mensagem: null, motivos: [] };
  } catch (err) {
    dados = { disponivel: null, estado: null, mensagem: null, motivos: [], erro: `não foi possível consultar o iFood: ${err.message}` };
  }
  cacheIfood.set(integ.id, { em: Date.now(), dados });
  return dados;
}

async function pausarNoIfood(integ, reg) {
  const fim = reg.fim ? new Date(reg.fim) : new Date(Math.max(Date.now(), new Date(reg.inicio).getTime()) + IFOOD_SEM_FIM_MS);
  try {
    const idInt = await ifoodApi.criarInterrupcao(await tokenIfood(integ), integ.merchant_id, {
      inicio: new Date(Math.max(Date.now(), new Date(reg.inicio).getTime())), fim, descricao: reg.motivo || (reg.tipo === 'fechada' ? 'Loja fechada' : 'Pausa'),
    });
    await db().query(`UPDATE loja_pausas SET ifood_interrupcao_id = $2, ifood_erro = NULL WHERE id = $1`, [reg.id, idInt]);
    cacheIfood.delete(integ.id);
    return null;
  } catch (err) {
    const msg = `o iFood não aceitou a pausa: ${err.message}`;
    await db().query(`UPDATE loja_pausas SET ifood_erro = $2 WHERE id = $1`, [reg.id, msg.slice(0, 300)]);
    return msg;
  }
}

async function despausarNoIfood(integ, reg) {
  if (!reg.ifood_interrupcao_id || !integ) return null;
  try {
    await ifoodApi.removerInterrupcao(await tokenIfood(integ), integ.merchant_id, reg.ifood_interrupcao_id);
    cacheIfood.delete(integ.id);
    return null;
  } catch (err) {
    return `não foi possível reabrir no iFood: ${err.message}. Reabra pelo Portal do Parceiro`;
  }
}

// ---------------------------------------------------------------- situacao
const ativo = (p, agora = new Date()) => new Date(p.inicio) <= agora && (!p.fim || new Date(p.fim) > agora);
function textoAte(fim) { return fim ? lv.quandoVolta(fim) : null; }

function publico(p) {
  return {
    id: p.id, tipo: p.tipo, canais: p.canais, motivo: p.motivo, inicio: p.inicio, fim: p.fim, ativa: ativo(p),
    criado_por: p.criado_por_nome || null, criado_em: p.criado_em, ifood_erro: p.ifood_erro || null,
  };
}

async function situacao(user, locationId, { atualizar = false } = {}) {
  const loc = await local(user, locationId);
  const canais = await canaisDo(user, locationId);
  const regs = await registros(user.tenantId, locationId);
  const agora = new Date();
  const ativosDo = (canal) => regs.filter((p) => p.canais.includes(canal) && ativo(p, agora));
  const parada = (canal) => ativosDo(canal).filter((p) => p.tipo !== 'aberta').sort((a, b) => (b.fim ? new Date(b.fim) : Infinity) - (a.fim ? new Date(a.fim) : Infinity))[0] || null;
  const lista = [];

  if (canais.site) {
    const site = canais.site;
    const rec = lv.recebendoPedidos(site, agora);
    const hor = lv.situacaoHorario(site.horarios, lv.agoraSP(agora));
    const pa = parada('site');
    let estado = 'aberta';
    if (!site.publicada) estado = 'fora_do_ar';
    else if (site.pausada) estado = 'pausada';
    else if (pa) estado = pa.tipo === 'pausa' ? 'pausada' : 'fechada';
    else if (!rec.ok) estado = 'fechada_horario';
    lista.push({
      canal: 'site', nome: NOME.site, estado, recebendo: rec.ok, texto: rec.ok ? (rec.horario.fora_do_horario ? 'Aberta fora do horário' : 'Aberta') : rec.motivo,
      ate: pa ? pa.fim : null, ate_texto: pa ? textoAte(pa.fim) : null, motivo: pa ? pa.motivo : '',
      pausa_manual: !!site.pausada, fora_do_horario: !!rec.horario.fora_do_horario,
      horario: { sempre_aberta: hor.sempre_aberta, aberta: hor.aberta, fecha_as: hor.fecha_as, proxima_abertura: hor.proxima_abertura },
    });
  }
  if (canais.ifood) {
    const no = await situacaoNoIfood(canais.ifood, { forcar: atualizar });
    const pa = parada('ifood');
    let estado = pa ? (pa.tipo === 'pausa' ? 'pausada' : 'fechada') : 'aberta';
    if (!pa && no.disponivel === false) estado = no.estado === 'ERROR' ? 'indisponivel' : 'fechada_horario';
    lista.push({
      canal: 'ifood', nome: NOME.ifood, estado, recebendo: no.disponivel === null ? !pa : no.disponivel,
      texto: pa ? (pa.fim ? `${pa.tipo === 'pausa' ? 'Pausada' : 'Fechada'} até ${textoAte(pa.fim)}` : (pa.tipo === 'pausa' ? 'Pausada' : 'Fechada')) : (no.mensagem || (no.disponivel === false ? 'Fechada no iFood' : 'Aberta')),
      ate: pa ? pa.fim : null, ate_texto: pa ? textoAte(pa.fim) : null, motivo: pa ? pa.motivo : '',
      no_ifood: no, erro: (pa && pa.ifood_erro) || no.erro || null,
    });
  }
  if (canais['99food']) {
    const pa = parada('99food');
    lista.push({
      canal: '99food', nome: NOME['99food'], estado: pa ? (pa.tipo === 'pausa' ? 'pausada' : 'fechada') : 'sem_controle',
      recebendo: null, texto: pa ? `${pa.tipo === 'pausa' ? 'Pausada' : 'Fechada'} no GiroStock${pa.fim ? ` até ${textoAte(pa.fim)}` : ''}` : 'Controle pelo app da 99Food',
      ate: pa ? pa.fim : null, ate_texto: pa ? textoAte(pa.fim) : null, motivo: pa ? pa.motivo : '', aviso: AVISO_99,
    });
  }
  const site = canais.site;
  return {
    location_id: loc.id, location_nome: loc.nome, canais: lista,
    registros: regs.map(publico),
    fim_do_expediente: site ? fimDoExpediente(site.horarios, agora) : null,
    proxima_abertura: site ? proximaAbertura(site.horarios, agora) : null,
  };
}

// Resumo para a faixa do sistema: estabelecimentos com algum canal parado agora.
async function avisos(user) {
  const { rows } = await db().query(
    `SELECT p.location_id, l.nome AS location_nome, p.tipo, p.canais, p.fim, p.motivo FROM loja_pausas p JOIN locations l ON l.id = p.location_id
     WHERE p.tenant_id = $1 AND p.encerrado_em IS NULL AND p.tipo <> 'aberta' AND p.inicio <= now() AND (p.fim IS NULL OR p.fim > now())
     ORDER BY p.fim NULLS LAST`, [user.tenantId]
  );
  return rows.filter((r) => canAccessLocation(user, r.location_id)).map((r) => ({
    location_id: r.location_id, location_nome: r.location_nome, tipo: r.tipo, canais: r.canais, fim: r.fim, ate_texto: textoAte(r.fim), motivo: r.motivo,
  }));
}

// ---------------------------------------------------------------- acoes
function validarCanais(pedidos, disponiveis) {
  const lista = [...new Set(Array.isArray(pedidos) ? pedidos : [])];
  if (lista.length === 0) throw new HttpError(400, 'escolha ao menos um canal');
  for (const c of lista) {
    if (!CANAIS.includes(c)) throw new HttpError(400, `canal inválido: ${c}`);
    if (!disponiveis[c]) throw new HttpError(400, `${NOME[c]} não está ligado neste estabelecimento`);
  }
  return CANAIS.filter((c) => lista.includes(c));
}

// Pausar ou fechar. corpo: { location_id, canais, tipo: 'pausa'|'fechada', minutos | ate (ISO) | ate_fim_do_expediente | dia (AAAA-MM-DD), motivo }
async function parar(user, corpo = {}) {
  const tipo = corpo.tipo === 'fechada' ? 'fechada' : 'pausa';
  await local(user, corpo.location_id);
  const disp = await canaisDo(user, corpo.location_id);
  const canais = validarCanais(corpo.canais, disp);
  const motivo = String(corpo.motivo || '').trim().slice(0, 100);
  const agora = new Date();
  let inicio = agora;
  let fim = null;
  if (corpo.dia) {
    // fechar um dia inteiro (feriado): de 00:00 ate 00:00 do dia seguinte
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(corpo.dia)) || Number.isNaN(new Date(`${corpo.dia}T12:00:00Z`).getTime())) throw new HttpError(400, 'dia inválido (use AAAA-MM-DD)');
    const hoje = hojeSP(agora);
    if (corpo.dia < hoje) throw new HttpError(400, 'escolha hoje ou um dia futuro');
    if (corpo.dia > somarDias(hoje, 366)) throw new HttpError(400, 'escolha um dia dentro de um ano');
    inicio = corpo.dia === hoje ? agora : instanteSP(corpo.dia);
    fim = instanteSP(somarDias(corpo.dia, 1));
  } else if (corpo.minutos !== undefined && corpo.minutos !== null) {
    const min = Number(corpo.minutos);
    if (!Number.isInteger(min) || min < 5 || min > MAX_PAUSA_MIN) throw new HttpError(400, 'tempo da pausa inválido (de 5 minutos a 7 dias)');
    fim = new Date(agora.getTime() + min * 60e3);
  } else if (corpo.ate) {
    fim = new Date(corpo.ate);
    if (Number.isNaN(fim.getTime()) || fim <= agora) throw new HttpError(400, 'escolha um horário no futuro');
    if (fim - agora > MAX_PAUSA_MIN * 60e3) throw new HttpError(400, 'a pausa pode durar no máximo 7 dias');
  } else if (corpo.ate_fim_do_expediente) {
    fim = disp.site ? fimDoExpediente(disp.site.horarios, agora) : null;
    if (!fim) throw new HttpError(400, 'a loja não está no horário de funcionamento agora (ou não tem horário cadastrado no site)');
  } else if (tipo === 'fechada') {
    // fechar agora: ate o proximo turno do horario do site; sem horario, ate alguem abrir
    fim = disp.site ? proximaAbertura(disp.site.horarios, agora) : null;
  } else {
    throw new HttpError(400, 'escolha por quanto tempo pausar');
  }

  const reg = (await db().query(
    `INSERT INTO loja_pausas (tenant_id, location_id, tipo, canais, motivo, inicio, fim, criado_por) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [user.tenantId, corpo.location_id, tipo, canais, motivo, inicio, fim, user.id]
  )).rows[0];
  const avisosAcao = [];
  if (canais.includes('site')) await atualizarSite(user.tenantId);
  if (canais.includes('ifood')) { const e = await pausarNoIfood(disp.ifood, reg); if (e) avisosAcao.push(e); }
  if (canais.includes('99food')) avisosAcao.push(AVISO_99);
  await logAudit(db(), {
    tenantId: user.tenantId, usuarioId: user.id, acao: tipo === 'pausa' ? 'loja_pausar' : 'loja_fechar', recurso: 'loja_pausas', recursoId: reg.id,
    detalhes: { canais, inicio, fim, motivo, dia: corpo.dia || null },
  });
  return { registro: publico(reg), avisos: avisosAcao };
}

// Tira canais de um registro (se nao sobrar nenhum, encerra). Desfaz no iFood quando o iFood sai.
async function tirarCanais(user, reg, canais, disp) {
  const resto = reg.canais.filter((c) => !canais.includes(c));
  const avisosAcao = [];
  if (canais.includes('ifood') && reg.canais.includes('ifood')) {
    const e = await despausarNoIfood(disp.ifood, reg);
    if (e) avisosAcao.push(e);
  }
  if (resto.length === 0) await db().query(`UPDATE loja_pausas SET encerrado_em = now(), encerrado_por = $2 WHERE id = $1`, [reg.id, user.id]);
  else await db().query(`UPDATE loja_pausas SET canais = $2 WHERE id = $1`, [reg.id, resto]);
  return avisosAcao;
}

// Abrir agora: encerra as pausas/fechamentos que valem agora nos canais escolhidos.
// Site fechado pelo horario: { fora_do_horario_ate: 'HH:MM' | ISO } abre o site ate essa hora.
async function abrir(user, corpo = {}) {
  await local(user, corpo.location_id);
  const disp = await canaisDo(user, corpo.location_id);
  const canais = validarCanais(corpo.canais, disp);
  const agora = new Date();
  const regs = (await registros(user.tenantId, corpo.location_id)).filter((p) => p.tipo !== 'aberta' && ativo(p, agora) && p.canais.some((c) => canais.includes(c)));
  const avisosAcao = [];
  for (const r of regs) avisosAcao.push(...(await tirarCanais(user, r, canais, disp)));
  let aberta = null;
  if (corpo.fora_do_horario_ate && canais.includes('site')) {
    let ate = /^\d{2}:\d{2}$/.test(String(corpo.fora_do_horario_ate)) ? instanteSP(hojeSP(agora), corpo.fora_do_horario_ate) : new Date(corpo.fora_do_horario_ate);
    if (Number.isNaN(ate.getTime())) throw new HttpError(400, 'horário inválido');
    if (ate <= agora && /^\d{2}:\d{2}$/.test(String(corpo.fora_do_horario_ate))) ate = instanteSP(somarDias(hojeSP(agora), 1), corpo.fora_do_horario_ate);
    if (ate <= agora || ate - agora > 24 * 3600e3) throw new HttpError(400, 'abrir fora do horário: escolha um horário nas próximas 24 horas');
    aberta = (await db().query(
      `INSERT INTO loja_pausas (tenant_id, location_id, tipo, canais, motivo, inicio, fim, criado_por) VALUES ($1, $2, 'aberta', '{site}', $3, now(), $4, $5) RETURNING *`,
      [user.tenantId, corpo.location_id, String(corpo.motivo || '').slice(0, 100), ate, user.id]
    )).rows[0];
  }
  if (canais.includes('site')) await atualizarSite(user.tenantId);
  if (canais.includes('99food') && regs.some((r) => r.canais.includes('99food'))) avisosAcao.push('Abra também no app da 99Food, se você pausou por lá.');
  await logAudit(db(), {
    tenantId: user.tenantId, usuarioId: user.id, acao: 'loja_abrir', recurso: 'loja_pausas', recursoId: aberta ? aberta.id : (regs[0] ? regs[0].id : null),
    detalhes: { canais, encerrados: regs.map((r) => r.id), fora_do_horario_ate: aberta ? aberta.fim : null },
  });
  return { encerrados: regs.length, aberta: aberta ? publico(aberta) : null, avisos: avisosAcao };
}

// Cancelar um registro (ativo ou programado, ex.: o feriado marcado), em todos os canais dele.
async function cancelar(user, id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) throw new HttpError(404, 'registro não encontrado');
  const reg = (await db().query(`SELECT * FROM loja_pausas WHERE id = $1 AND tenant_id = $2 AND encerrado_em IS NULL`, [id, user.tenantId])).rows[0];
  if (!reg) throw new HttpError(404, 'registro não encontrado (já acabou?)');
  await local(user, reg.location_id);
  const disp = await canaisDo(user, reg.location_id);
  const avisosAcao = await tirarCanais(user, reg, reg.canais, disp);
  if (reg.canais.includes('site')) await atualizarSite(user.tenantId);
  await logAudit(db(), { tenantId: user.tenantId, usuarioId: user.id, acao: 'loja_pausa_cancelar', recurso: 'loja_pausas', recursoId: reg.id, detalhes: { tipo: reg.tipo, canais: reg.canais } });
  return { ok: true, avisos: avisosAcao };
}

module.exports = { situacao, avisos, parar, abrir, cancelar, atualizarSite, instanteSP, proximaAbertura, fimDoExpediente, CANAIS };
