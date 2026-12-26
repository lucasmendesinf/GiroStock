const { HttpError } = require('./http');

const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
// Datas dos filtros sao dias no fuso do Brasil (a loja fecha o dia em horario local).
const FUSO = 'America/Sao_Paulo';

const HORA_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

// Horario do filtro (hora_inicio/hora_fim HH:MM e modo_hora 'faixa' | 'continuo'). Sem horas = dia inteiro.
function horarioDoFiltro(query) {
  const q = query || {};
  const hi = q.hora_inicio ? String(q.hora_inicio) : null;
  const hf = q.hora_fim ? String(q.hora_fim) : null;
  if (hi && !HORA_RE.test(hi)) throw new HttpError(400, 'hora_inicio deve estar no formato HH:MM');
  if (hf && !HORA_RE.test(hf)) throw new HttpError(400, 'hora_fim deve estar no formato HH:MM');
  if (!hi && !hf) return null;
  const modo = q.modo_hora === 'continuo' ? 'continuo' : 'faixa';
  if (modo === 'faixa' && hi && hf && hi === hf) throw new HttpError(400, 'faixa de horário: início e fim iguais');
  return { hi, hf, modo, vira: !!(hi && hf && hf <= hi) };
}

// Acrescenta ao WHERE o filtro de periodo (data_inicio/data_fim, inclusivos, AAAA-MM-DD) e, se pedido, o horario:
// - faixa (padrao): em cada dia do periodo, so o que aconteceu entre hora_inicio e hora_fim. Faixa que passa da
//   meia-noite (18:00 as 02:00) conta a madrugada como continuacao da noite: o periodo vai de data_inicio 18:00
//   ate o dia seguinte a data_fim 02:00.
// - continuo: de data_inicio hora_inicio ate data_fim hora_fim, tudo no meio.
// hora_fim e o limite (exclusivo): "ate 22:00" pega ate 21:59:59.
function filtroPeriodo(coluna, query, params) {
  let sql = '';
  const { data_inicio: inicio, data_fim: fim } = query || {};
  if (inicio && !DATA_RE.test(inicio)) throw new HttpError(400, 'data_inicio deve estar no formato AAAA-MM-DD');
  if (fim && !DATA_RE.test(fim)) throw new HttpError(400, 'data_fim deve estar no formato AAAA-MM-DD');
  const h = horarioDoFiltro(query);
  const instante = (dataParam, mais1, hora) => {
    params.push(hora || '00:00');
    return `((${dataParam}::date${mais1 ? ' + 1' : ''})::timestamp + $${params.length}::time) AT TIME ZONE '${FUSO}'`;
  };
  const pData = (d) => { params.push(d); return `$${params.length}`; };
  if (!h) {
    if (inicio) sql += ` AND ${coluna} >= (${pData(inicio)}::date::timestamp AT TIME ZONE '${FUSO}')`;
    if (fim) sql += ` AND ${coluna} < ((${pData(fim)}::date + 1)::timestamp AT TIME ZONE '${FUSO}')`;
    return sql;
  }
  if (h.modo === 'continuo') {
    if (inicio) sql += ` AND ${coluna} >= (${instante(pData(inicio), false, h.hi)})`;
    else if (h.hi) { params.push(h.hi); sql += ` AND (${coluna} AT TIME ZONE '${FUSO}')::time >= $${params.length}::time`; }
    // mesmo dia com o fim antes do inicio (hoje das 18:00 as 02:00): termina no dia seguinte
    if (fim) sql += h.hf ? ` AND ${coluna} < (${instante(pData(fim), !!(inicio && inicio === fim && h.vira), h.hf)})` : ` AND ${coluna} < ((${pData(fim)}::date + 1)::timestamp AT TIME ZONE '${FUSO}')`;
    else if (h.hf) { params.push(h.hf); sql += ` AND (${coluna} AT TIME ZONE '${FUSO}')::time < $${params.length}::time`; }
    return sql;
  }
  // faixa em cada dia
  if (inicio) sql += ` AND ${coluna} >= (${instante(pData(inicio), false, h.vira ? h.hi : null)})`;
  if (fim) sql += ` AND ${coluna} < (${instante(pData(fim), true, h.vira ? h.hf : null)})`;
  const hora = `(${coluna} AT TIME ZONE '${FUSO}')::time`;
  const conds = [];
  if (h.hi) { params.push(h.hi); conds.push(`${hora} >= $${params.length}::time`); }
  if (h.hf) { params.push(h.hf); conds.push(`${hora} < $${params.length}::time`); }
  sql += ` AND (${conds.join(h.vira ? ' OR ' : ' AND ')})`;
  return sql;
}

// limit/offset seguros (inteiros, com teto).
function paginacao(query, padrao = 50, maximo = 500) {
  let limit = parseInt((query && query.limit) || padrao, 10);
  let offset = parseInt((query && query.offset) || 0, 10);
  if (!Number.isInteger(limit) || limit < 1) limit = padrao;
  if (limit > maximo) limit = maximo;
  if (!Number.isInteger(offset) || offset < 0) offset = 0;
  return { limit, offset };
}

module.exports = { filtroPeriodo, horarioDoFiltro, paginacao, FUSO };
