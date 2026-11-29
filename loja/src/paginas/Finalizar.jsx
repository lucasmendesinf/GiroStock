import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useLoja } from '../estado.jsx';
import FormEndereco from '../componentes/Endereco.jsx';
import { FolhaPino, StatusRaio } from '../componentes/EntregaRaio.jsx';
import CartaoMercadoPago from '../componentes/CartaoMercadoPago.jsx';
import { itensParaApi } from './Carrinho.jsx';
import { brl, parseValor } from '../util';

const NA_ENTREGA = { dinheiro: 'Dinheiro', pix: 'Pix', cartao: 'Cartão na maquininha', cartao_credito: 'Cartão de crédito', cartao_debito: 'Cartão de débito' };
const EXPLICA_ENTREGA = {
  dinheiro: 'Pague em dinheiro ao receber. Se precisar de troco, diga para quanto.',
  pix: 'Pague por Pix ao receber: mostramos o QR code na hora.',
  cartao: 'Pague na maquininha ao receber.',
  cartao_credito: 'Pague no crédito na maquininha ao receber.',
  cartao_debito: 'Pague no débito na maquininha ao receber.',
};

// Checkout: retirada ou entrega (endereco), forma de pagamento, observacao e resumo com os valores do servidor.
const soDigitosCpf = (v) => String(v || '').replace(/\D/g, '');
function cpfValido(v) {
  const d = soDigitosCpf(v);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  for (const n of [9, 10]) {
    const s = d.slice(0, n).split('').reduce((t, x, i) => t + Number(x) * (n + 1 - i), 0);
    if (((s * 10) % 11) % 10 !== Number(d[n])) return false;
  }
  return true;
}

export default function Finalizar() {
  const { loja, conta, carrinho, esvaziar, carregarLoja, avisar } = useLoja();
  const [cpf, setCpf] = useState('');
  const navegar = useNavigate();
  const pag = loja.pagamentos;
  const [tipo, setTipo] = useState(() => {
    let t = null;
    try { t = sessionStorage.getItem('lv_tipo'); } catch { /* */ }
    if (t === 'retirada' && loja.retirada.aceita) return 'retirada';
    if (t === 'entrega' && loja.entrega.aceita) return 'entrega';
    return loja.entrega.aceita ? 'entrega' : 'retirada';
  });
  const [frete, setFrete] = useState(null); // 'local' | id do servico da transportadora
  const servicoAtual = tipo === 'entrega' && frete && frete !== 'local' ? frete : null;
  const [enderecos, setEnderecos] = useState(null);
  const [enderecoId, setEnderecoId] = useState(null);
  const [novoEndereco, setNovoEndereco] = useState(false);
  // Entrega por raio: pino marcado pelo cliente para o endereco escolhido (o servidor recalcula tudo e decide)
  const modoRaio = loja.entrega.modo === 'raio' && loja.entrega.local;
  const [pinoCliente, setPinoCliente] = useState(null);
  const [mapaAberto, setMapaAberto] = useState(false);
  const formas = [
    ...(pag.pix_online ? [['pix', pag.pix_desconto_pct > 0 ? `Pix (pague agora) · ${String(pag.pix_desconto_pct).replace('.', ',')}% de desconto` : 'Pix (pague agora)']] : []),
    ...(pag.cartao_online ? [['cartao', 'Cartão de crédito (pague agora)']] : []),
    ...(pag.na_entrega.length && !servicoAtual ? [['na_entrega', tipo === 'entrega' ? 'Pagar na entrega' : 'Pagar na retirada']] : []),
  ];
  const [metodo, setMetodo] = useState(formas[0] ? formas[0][0] : null);
  const [formaEntrega, setFormaEntrega] = useState(pag.na_entrega[0] || 'dinheiro');
  const [troco, setTroco] = useState('');
  const [obs, setObs] = useState('');
  const [maiorIdade, setMaiorIdade] = useState(false);
  const [previa, setPrevia] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState(null);
  const cupom = (() => { try { return sessionStorage.getItem('lv_cupom') || undefined; } catch { return undefined; } })();

  useEffect(() => {
    if (!conta) return;
    api.get('/conta/enderecos').then((l) => {
      setEnderecos(l);
      const padrao = l.find((e) => e.padrao) || l[0];
      if (padrao) setEnderecoId(padrao.id); else setNovoEndereco(true);
    }).catch(() => setEnderecos([]));
  }, [conta]);
  const servico = servicoAtual || undefined;
  useEffect(() => { if (metodo === 'na_entrega' && servicoAtual && formas[0]) setMetodo(formas[0][0]); }, [servicoAtual]); // eslint-disable-line react-hooks/exhaustive-deps
  const reqPrevia = useRef(0); // respostas fora de ordem (endereco carregando) nao podem sobrescrever a mais recente
  const atualizarPrevia = useCallback(() => {
    if (carrinho.length === 0) return;
    const meu = ++reqPrevia.current;
    const entrega = modoRaio && tipo === 'entrega' && pinoCliente ? { lat: pinoCliente.lat, lng: pinoCliente.lng, origem: 'pino' } : undefined;
    api.post('/carrinho', { itens: itensParaApi(carrinho), tipo, endereco_id: tipo === 'entrega' ? enderecoId || undefined : undefined, cupom, frete_servico: servico, pagamento: metodo, entrega })
      .then((r) => { if (meu === reqPrevia.current) setPrevia(r); }).catch((e) => { if (meu === reqPrevia.current) setErro(e.message); });
  }, [carrinho, tipo, enderecoId, cupom, servico, metodo, modoRaio, pinoCliente]);
  // Produto so de retirada no carrinho: a entrega sai das opcoes.
  const soRetirada = !!(previa && previa.so_retirada);
  useEffect(() => { if (soRetirada && tipo === 'entrega' && loja.retirada.aceita) setTipo('retirada'); }, [soRetirada, tipo, loja.retirada.aceita]);
  useEffect(() => { atualizarPrevia(); }, [atualizarPrevia]);
  useEffect(() => { setFrete(null); setPinoCliente(null); }, [enderecoId]);
  // Escolha do frete: mantem a do cliente se ainda vale; senao, a entrega da loja ou a transportadora mais barata.
  const envio = previa && previa.envio;
  useEffect(() => {
    if (!envio) return;
    const valeLocal = envio.local && envio.local.disponivel;
    const ops = envio.opcoes || [];
    const valeAtual = frete === 'local' ? valeLocal : ops.some((o) => o.id === frete);
    if (!valeAtual) {
      const novo = valeLocal ? 'local' : ops[0] ? ops[0].id : null;
      if (novo !== frete) setFrete(novo);
    }
  }, [envio, frete]);

  if (!conta) return <Navigate to="/entrar?depois=/finalizar" replace />;
  if (carrinho.length === 0) return <Navigate to="/carrinho" replace />;

  const semEndereco = tipo === 'entrega' && !enderecoId;
  const escolhendo = tipo === 'entrega' && !!loja.entrega.transportadora && envio && frete === null && ((envio.opcoes || []).length > 0 || (envio.local && envio.local.disponivel));
  const raio = modoRaio && tipo === 'entrega' && previa ? previa.raio : null;
  const avisos = previa ? previa.avisos.filter((a) => !(semEndereco && /bairro|endereço/.test(a)) && !(escolhendo && /escolha uma opção de frete/.test(a)) && !(raio && raio.status !== 'atende' && /área de entrega|confirme o local|marque o local/.test(a))) : [];
  const transp = loja.entrega.transportadora;
  const enderecoSel = enderecos && enderecos.find((e) => e.id === enderecoId);
  const trocoNum = metodo === 'na_entrega' && formaEntrega === 'dinheiro' && troco.trim() ? parseValor(troco) : null;
  const trocoInvalido = trocoNum !== null && previa && !(trocoNum >= previa.total);
  // NF-e de venda: o envio por transportadora pede o CPF (uma vez; depois fica na conta)
  const pedeCpf = !!(transp && transp.exige_cpf && servicoAtual && !(conta && conta.cpf));
  const cpfOk = !pedeCpf || cpfValido(cpf);
  const podePedir = previa && previa.pode_finalizar && !semEndereco && metodo && !enviando && !trocoInvalido && (!previa.maior_idade || maiorIdade) && cpfOk;

  async function pedir(cartao) {
    setErro(null);
    setEnviando(true);
    try {
      // quando: 'online' (Pix ou cartao pelo site) ou 'entrega' (paga ao receber, na entrega ou na retirada)
      const pagamento = metodo === 'na_entrega'
        ? { quando: 'entrega', forma: formaEntrega, troco_para: formaEntrega === 'dinheiro' && troco.trim() ? parseValor(troco) : undefined }
        : { quando: 'online', forma: metodo === 'pix' ? 'pix' : 'cartao_credito', cartao };
      const p = await api.post('/pedidos', { itens: itensParaApi(carrinho), tipo, endereco_id: tipo === 'entrega' ? enderecoId : undefined, entrega: modoRaio && tipo === 'entrega' && pinoCliente ? { lat: pinoCliente.lat, lng: pinoCliente.lng, origem: 'pino' } : undefined, frete_servico: servico, cupom, observacao: obs.trim() || undefined, pagamento, maior_idade: previa && previa.maior_idade ? maiorIdade : undefined, cpf: pedeCpf ? soDigitosCpf(cpf) : undefined });
      esvaziar();
      try { sessionStorage.removeItem('lv_cupom'); } catch { /* */ }
      navegar(`/pedidos/${p.id}`, { replace: true });
    } catch (err) {
      setErro(err.message);
      if (err.status === 409) carregarLoja().catch(() => {});
      avisar(err.message, 'erro');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <section className="bloco checkout">
      <h1>Finalizar pedido</h1>

      {soRetirada && <p className="painel aviso-retirada">🛍 Há produto no carrinho que é <b>só para retirada na loja</b>: este pedido não pode ser entregue.</p>}
      {loja.retirada.aceita && loja.entrega.aceita && !soRetirada && (
        <div className="opcoes-2" role="radiogroup" aria-label="Como receber">
          <button type="button" role="radio" aria-checked={tipo === 'entrega'} className={`opcao-grande ${tipo === 'entrega' ? 'on' : ''}`} onClick={() => setTipo('entrega')}>
            {transp ? <><b>📦 Receber em casa</b><small>frete calculado pelo CEP</small></> : <><b>🛵 Entrega</b><small>{loja.entrega.tempo_estimado_min ? `cerca de ${loja.entrega.tempo_estimado_min} min` : ''}</small></>}
          </button>
          <button type="button" role="radio" aria-checked={tipo === 'retirada'} className={`opcao-grande ${tipo === 'retirada' ? 'on' : ''}`} onClick={() => setTipo('retirada')}>
            <b>🛍 Retirar na loja</b><small>{loja.retirada.tempo_estimado_min ? `pronto em ~${loja.retirada.tempo_estimado_min} min` : ''}</small>
          </button>
        </div>
      )}

      {tipo === 'entrega' ? (
        <div className="painel">
          <h2>Endereço de entrega</h2>
          {enderecos === null ? <div className="carregando pequeno" /> : (
            <>
              {enderecos.map((e) => (
                <label key={e.id} className={`endereco-opcao ${enderecoId === e.id ? 'on' : ''}`}>
                  <input type="radio" name="endereco" checked={enderecoId === e.id} onChange={() => { setEnderecoId(e.id); setNovoEndereco(false); }} />
                  <span><b>{e.rotulo}</b><br />{e.logradouro}, {e.numero}{e.complemento ? ` - ${e.complemento}` : ''} – {e.bairro}{e.cidade ? `, ${e.cidade}` : ''}</span>
                </label>
              ))}
              {novoEndereco ? (
                <FormEndereco onSalvo={(e) => { setEnderecos([...(enderecos || []), e]); setEnderecoId(e.id); setNovoEndereco(false); }} onCancelar={enderecos.length ? () => setNovoEndereco(false) : null} />
              ) : <button type="button" className="link" onClick={() => setNovoEndereco(true)}>+ Novo endereço</button>}
            </>
          )}
          {raio && <StatusRaio r={raio} aoPino={() => setMapaAberto(true)} aoRetirada={() => setTipo('retirada')} retiradaAceita={loja.retirada.aceita} tempoBase={loja.entrega.tempo_estimado_min} />}
          {modoRaio && enderecoSel && !raio && previa && <button type="button" className="link" onClick={() => setMapaAberto(true)}>Ajustar o local no mapa</button>}
          {mapaAberto && <FolhaPino inicial={pinoCliente || (enderecoSel && enderecoSel.lat !== null && enderecoSel.lat !== undefined ? { lat: Number(enderecoSel.lat), lng: Number(enderecoSel.lng) } : null)} loja={loja.entrega.loja} raioKm={loja.entrega.raio_km} mapa={loja.entrega.mapa} aoFechar={() => setMapaAberto(false)} aoConfirmar={(lat, lng) => { setPinoCliente({ lat, lng }); setMapaAberto(false); }} />}
          {transp && enderecoSel && !enderecoSel.cep && <p className="erro-texto">Este endereço está sem CEP: cadastre um endereço com CEP para calcular o frete.</p>}
        </div>
      ) : null}

      {tipo === 'entrega' && transp && enderecoId && envio && ((envio.opcoes || []).length > 0 || envio.local) ? (
        <div className="painel">
          <h2>Frete</h2>
          {envio.local && (envio.local.disponivel ? (
            <label className={`endereco-opcao frete-opcao ${frete === 'local' ? 'on' : ''}`}>
              <input type="radio" name="frete" checked={frete === 'local'} onChange={() => setFrete('local')} />
              <span className="frete-nome"><b>Entrega da loja</b><small>{envio.local.bairro}{envio.local.tempo_estimado_min ? ` · cerca de ${envio.local.tempo_estimado_min} min` : ''}</small></span>
              <b className="frete-preco">{envio.local.taxa > 0 ? brl(envio.local.taxa) : 'Grátis'}</b>
            </label>
          ) : !(envio.opcoes || []).length && <p className="dica">{envio.local.motivo}</p>)}
          {(envio.opcoes || []).map((o) => (
            <label key={o.id} className={`endereco-opcao frete-opcao ${frete === o.id ? 'on' : ''}`}>
              <input type="radio" name="frete" checked={frete === o.id} onChange={() => setFrete(o.id)} />
              {o.logo && <img className="frete-logo" src={o.logo} alt="" loading="lazy" onError={(ev) => { ev.currentTarget.style.display = 'none'; }} />}
              <span className="frete-nome"><b>{o.nome}</b><small>{o.prazo_dias ? `chega em até ${o.prazo_dias} dia${o.prazo_dias > 1 ? 's' : ''} úteis` : 'prazo da transportadora'}</small></span>
              <b className={`frete-preco ${o.gratis ? 'ok-texto' : ''}`}>{o.gratis ? 'Grátis' : brl(o.preco)}</b>
            </label>
          ))}
          {transp && transp.gratis_acima && previa.subtotal < transp.gratis_acima && <p className="dica">Frete grátis a partir de {brl(transp.gratis_acima)} em produtos.</p>}
        </div>
      ) : tipo === 'entrega' ? null : (
        <div className="painel"><h2>Retirada</h2><p>{loja.contato.endereco || 'Retire o pedido na loja.'}</p></div>
      )}

      <div className="painel">
        <h2>Pagamento</h2>
        {formas.length === 0 && <p className="erro-texto">A loja ainda não configurou formas de pagamento.</p>}
        {formas.map(([k, nome]) => (
          <label key={k} className={`endereco-opcao ${metodo === k ? 'on' : ''}`}>
            <input type="radio" name="pagamento" checked={metodo === k} onChange={() => setMetodo(k)} />
            <span><b>{nome}</b>
              {k === 'pix' && <><br /><small>QR code na próxima tela; o pedido vai para a loja assim que o Pix é pago.</small></>}
              {k === 'cartao' && <><br /><small>Você informa o cartão com segurança na etapa seguinte; o pedido vai para a loja assim que o pagamento é aprovado.</small></>}
              {k === 'na_entrega' && <><br /><small>Escolha abaixo como vai pagar ao {tipo === 'entrega' ? 'receber' : 'retirar'}: o pedido já vai para a loja.</small></>}
            </span>
          </label>
        ))}
        {metodo === 'na_entrega' && (
          <div className="sub-opcoes">
            {pag.na_entrega.map((f) => (
              <label key={f} className="marcar cd-forma"><input type="radio" name="forma" checked={formaEntrega === f} onChange={() => setFormaEntrega(f)} /> <span>{NA_ENTREGA[f]}<small>{EXPLICA_ENTREGA[f]}</small></span></label>
            ))}
            {formaEntrega === 'dinheiro' && <label className="campo"><span>Troco para quanto? (opcional)</span><input value={troco} onChange={(e) => setTroco(e.target.value)} inputMode="decimal" placeholder="Ex.: 50,00" />{trocoInvalido && <small className="erro-texto">O valor precisa ser igual ou maior que o total ({brl(previa.total)}).</small>}</label>}
          </div>
        )}
      </div>

      {pedeCpf && (
        <label className="campo">
          <span>CPF (vai na nota fiscal do envio)</span>
          <input value={cpf} onChange={(e) => setCpf(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="000.000.000-00" />
          {cpf.trim() && !cpfOk && <small className="erro-texto">CPF inválido.</small>}
        </label>
      )}

      <label className="campo"><span>Observação para a loja (opcional)</span><textarea rows={2} value={obs} onChange={(e) => setObs(e.target.value)} maxLength={250} /></label>

      {previa && (
        <div className="resumo">
          <div><span>Produtos</span><span>{brl(previa.subtotal)}</span></div>
          {tipo === 'entrega' && <div><span>{previa.entrega.servico ? `Frete (${previa.entrega.servico.nome})` : `Entrega${previa.entrega.bairro ? ` (${previa.entrega.bairro})` : ''}`}</span><span>{semEndereco || escolhendo ? '—' : previa.taxa_entrega > 0 ? brl(previa.taxa_entrega) : 'Grátis'}</span></div>}
          {previa.desconto > 0 && <div className="ok-texto"><span>Desconto{previa.cupom && previa.cupom.valido ? ` (${previa.cupom.codigo})` : ''}</span><span>− {brl(previa.desconto)}</span></div>}
          {previa.pix && previa.pix.aplicado && <div className="ok-texto"><span>Desconto no Pix ({String(previa.pix.percentual).replace('.', ',')}%)</span><span>− {brl(previa.pix.desconto)}</span></div>}
          <div className="resumo-total"><span>Total</span><b>{brl(previa.total)}</b></div>
          {previa.pix && !previa.pix.aplicado && pag.pix_online && <div className="dica"><span>Pagando com Pix: {brl(previa.pix.total_pix)}</span></div>}
          {!semEndereco && (previa.entrega.servico
            ? previa.entrega.servico.prazo_dias && <div className="dica"><span>Previsão: até {previa.entrega.servico.prazo_dias} dias úteis após o pagamento</span></div>
            : previa.entrega.tempo_estimado_min && <div className="dica"><span>Previsão: cerca de {previa.entrega.tempo_estimado_min} min</span></div>)}
        </div>
      )}
      {previa && previa.maior_idade && (
        <label className="marcar declaracao-idade"><input type="checkbox" checked={maiorIdade} onChange={(e) => setMaiorIdade(e.target.checked)} /> Declaro que tenho 18 anos ou mais (há produto para maiores de 18 no pedido).</label>
      )}
      {avisos.map((a) => <p key={a} className="erro-texto">⚠ {a}</p>)}
      {erro && <p className="erro-texto">{erro}</p>}

      {metodo === 'cartao' && podePedir ? (
        <div className="painel">
          <h2>Dados do cartão</h2>
          <CartaoMercadoPago publicKey={pag.mercadopago_public_key} valor={previa.total} email={conta.email || `cliente.${conta.telefone}@girostock.calutec.com.br`} parcelasMax={pag.parcelas_max} onPagar={(c) => pedir(c)} />
        </div>
      ) : (
        <button type="button" className="botao largo" disabled={!podePedir} onClick={() => pedir()}>
          {enviando ? 'Enviando…' : loja.tipo === 'cardapio' ? (metodo === 'pix' ? 'Pagar e finalizar' : 'Finalizar pedido') : metodo === 'pix' ? 'Fazer pedido e pagar com Pix' : 'Fazer pedido'}
        </button>
      )}
      {loja.tipo !== 'cardapio' && <p className="dica centro">Você pode desistir da compra em até 7 dias após receber. Veja as <Link to="/politica/trocas">trocas e devoluções</Link> e a <Link to="/politica/privacidade">política de privacidade</Link>.</p>}
      <Link to="/carrinho" className="link centro">Voltar ao carrinho</Link>
    </section>
  );
}
