import { brl, dataHora } from '../utils/format.js';

// Linhas por forma de pagamento, na mesma ordem do relatorio consolidado da maquininha.
function formas(r) {
  const lista = [
    ['Débito', r.cartao_debito],
    ['Crédito', r.cartao_credito],
    ['Voucher', r.voucher],
    ['PIX', r.pix],
    ['Dinheiro', r.dinheiro],
  ];
  if (Number(r.outras_formas) > 0) lista.push(['Outras', r.outras_formas]);
  return lista;
}

function textoDiferenca(dif) {
  if (dif === 0) return 'conferido';
  return dif > 0 ? 'sobra' : 'falta';
}

// Conferencia mostrada na tela "Caixa fechado".
export function ResumoCaixa({ resumo: r }) {
  const dif = Number(r.diferenca);
  return (
    <>
      <ul className="lista-simples">
        <li><span>Valor esperado em dinheiro</span><strong>{brl(r.valor_esperado_fechamento)}</strong></li>
        <li><span>Valor contado</span><strong>{brl(r.valor_informado_fechamento)}</strong></li>
        <li><span>Diferença</span><strong style={{ color: dif === 0 ? 'var(--ok)' : 'var(--err)' }}>{dif > 0 ? '+' : ''}{brl(dif)} ({textoDiferenca(dif)})</strong></li>
      </ul>
      <h3 className="fech-titulo">Vendas por forma de pagamento</h3>
      <p className="form-hint">Confira com o relatório da maquininha.</p>
      <ul className="lista-simples">
        <li><span>Aprovadas</span><strong>{r.aprovadas}</strong></li>
        <li><span>Canceladas</span><strong>{r.canceladas}</strong></li>
        {formas(r).map(([nome, valor]) => <li key={nome}><span>{nome}</span><strong>{brl(valor)}</strong></li>)}
        <li className="fech-total"><span>Valor total</span><strong>{brl(r.total_vendido)}</strong></li>
      </ul>
      <ul className="lista-simples fech-dinheiro">
        <li><span>Troco inicial</span><strong>{brl(r.valor_inicial)}</strong></li>
        <li><span>Suprimentos</span><strong>+{brl(r.suprimentos)}</strong></li>
        <li><span>Sangrias</span><strong>−{brl(r.sangrias)}</strong></li>
        {Number(r.dinheiro_garcom) > 0 && <li><span>Dinheiro com o garçom (fora do caixa)</span><strong>{brl(r.dinheiro_garcom)}</strong></li>}
      </ul>
    </>
  );
}

function Linha({ a, b, forte }) {
  return <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: forte ? 700 : 400 }}><span>{a}</span><span>{b}</span></div>;
}

// Ticket do fechamento (area de impressao: so aparece no print).
export function TicketCaixa({ resumo: r }) {
  const dif = Number(r.diferenca);
  const largura = r.largura_mm === 58 ? 58 : 80;
  return (
    <div className="cupom-print" aria-hidden="true">
      <style>{`@media print { @page { size: ${largura}mm auto; margin: 0; } }`}</style>
      <div className="cupom-doc" style={{ width: `${largura - 6}mm` }}>
        <div className="cupom-centro cupom-total">FECHAMENTO DE CAIXA</div>
        <div className="cupom-centro">{r.empresa_nome}</div>
        <div className="cupom-centro">{r.location_nome} · {r.terminal_nome}</div>
        <div className="cupom-linha" />
        <Linha a="Abertura" b={dataHora(r.aberto_em)} />
        <Linha a="Fechamento" b={r.fechado_em ? dataHora(r.fechado_em) : 'aberto'} />
        <Linha a="Aberto por" b={r.aberto_por} />
        {r.fechado_por && <Linha a="Fechado por" b={r.fechado_por} />}
        <div className="cupom-linha" />
        <div className="cupom-centro cupom-total">RELATÓRIO CONSOLIDADO</div>
        <Linha a="Aprovadas" b={r.aprovadas} />
        <Linha a="Canceladas" b={r.canceladas} />
        <div className="cupom-linha" />
        {formas(r).map(([nome, valor]) => <Linha key={nome} a={nome} b={brl(valor)} />)}
        <div className="cupom-linha" />
        <div className="cupom-total"><Linha a="VALOR TOTAL" b={brl(r.total_vendido)} forte /></div>
        <div className="cupom-linha" />
        <div className="cupom-centro">CONFERÊNCIA DO DINHEIRO</div>
        <Linha a="Troco inicial" b={brl(r.valor_inicial)} />
        <Linha a="Vendas em dinheiro" b={brl(Number(r.dinheiro) - Number(r.dinheiro_garcom))} />
        <Linha a="Suprimentos" b={`+${brl(r.suprimentos)}`} />
        <Linha a="Sangrias" b={`-${brl(r.sangrias)}`} />
        {Number(r.dinheiro_garcom) > 0 && <Linha a="Com o garçom" b={brl(r.dinheiro_garcom)} />}
        <Linha a="Esperado" b={brl(r.valor_esperado_fechamento)} forte />
        <Linha a="Contado" b={brl(r.valor_informado_fechamento)} forte />
        <Linha a="Diferença" b={`${dif > 0 ? '+' : ''}${brl(dif)} (${textoDiferenca(dif)})`} forte />
        <div className="cupom-linha" />
        <div className="cupom-centro cupom-pequeno">Impresso em {dataHora(new Date().toISOString())}</div>
        <br />
        <div className="cupom-centro">______________________________</div>
        <div className="cupom-centro cupom-pequeno">Assinatura do operador</div>
      </div>
    </div>
  );
}

// Cupom do fechamento de UM funcionario (soma dos turnos escolhidos), com as duas assinaturas.
export function TicketFuncionario({ dados: d }) {
  const largura = d.largura_mm === 58 ? 58 : 80;
  return (
    <div className="cupom-print" aria-hidden="true">
      <style>{`@media print { @page { size: ${largura}mm auto; margin: 0; } }`}</style>
      <div className="cupom-doc" style={{ width: `${largura - 6}mm` }}>
        <div className="cupom-centro cupom-total">FECHAMENTO DO FUNCIONÁRIO</div>
        <div className="cupom-centro">{d.empresa_nome}</div>
        <div className="cupom-centro">{d.operador_nome}</div>
        <div className="cupom-linha" />
        <Linha a="Início" b={dataHora(d.inicio)} />
        <Linha a="Saída" b={d.saida ? dataHora(d.saida) : 'em aberto'} />
        <div className="cupom-linha" />
        <Linha a="Aprovadas" b={d.vendas} />
        <Linha a="Canceladas" b={d.canceladas} />
        <div className="cupom-linha" />
        {d.formas.map(([nome, valor]) => <Linha key={nome} a={nome} b={brl(valor)} />)}
        <div className="cupom-linha" />
        <div className="cupom-total"><Linha a="VALOR TOTAL" b={brl(d.total)} forte /></div>
        <div className="cupom-linha" />
        <div className="cupom-centro cupom-pequeno">Impresso em {dataHora(new Date().toISOString())}</div>
        <br />
        <div className="cupom-centro">______________________________</div>
        <div className="cupom-centro cupom-pequeno">Funcionário</div>
        <br />
        <div className="cupom-centro">______________________________</div>
        <div className="cupom-centro cupom-pequeno">Responsável</div>
      </div>
    </div>
  );
}

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Renderiza o ticket (pelo setter do estado da tela) e abre a janela de impressao.
export async function imprimirFechamento(setTicket, resumo) {
  setTicket(resumo);
  await esperar(150);
  window.print();
}
