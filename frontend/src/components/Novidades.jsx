import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext.jsx';
import { Modal } from './ui.jsx';
import { temModulo } from '../utils/permissions';

// Novidades da ultima atualizacao, so para quem tem permissao para usar o recurso (pode(user) da novidade e de cada item): a janela abre sozinha uma vez
// (o "ja li" fica no usuario, no servidor) e o botao do topo permite reler.
// Publicar uma novidade nova: acrescentar no INICIO da lista com um ID novo (maximo 40 caracteres).
// Quem nao leu as anteriores ve tambem as que perdeu (ate a ultima que leu), abaixo da mais nova.
const area = (user, a) => !!(user.areas && user.areas[a]);
const adminRelatorios = (user) => user.perfil === 'Administrador' && area(user, 'Relatorios');
const importaIfood = (user) => temModulo(user, 'delivery_apps') && area(user, 'Configuracoes');
const montaReceita = (user) => temModulo(user, 'lanchonete') && area(user, 'EditarProdutos');
// Loja online com NF-e: quem cuida dos pedidos do site (Loja virtual) e tem a Nota fiscal
const lojaComNota = (user) => temModulo(user, 'loja_virtual') && temModulo(user, 'nota_fiscal') && area(user, 'LojaVirtual');
const NOVIDADES = [
  {
    id: 'faturamento-lote-2026-12',
    titulo: 'Notas e etiquetas de todos os pedidos de uma vez',
    pode: lojaComNota,
    itens: [
      ['📦', 'Faturar e gerar etiquetas', 'Em Loja virtual › Pedidos do site, marque os pedidos (ou "Selecionar todos prontos para embalar") e clique em "Faturar e gerar etiquetas": as notas saem e vem um PDF só, com a etiqueta e o DANFE de cada caixa, na ordem dos pedidos.'],
      ['🏷️', 'Cada etiqueta no lugar certo', 'Venda do Mercado Livre com Mercado Envios: etiqueta do Mercado Livre. Loja própria e venda do Mercado Livre por sua conta: etiqueta do Melhor Envio, com o valor mostrado antes para você confirmar.', (user) => temModulo(user, 'mercado_livre')],
      ['🏷️', 'Etiqueta do Melhor Envio', 'A etiqueta de cada pedido é comprada no Melhor Envio, com o valor total mostrado antes para você confirmar.', (user) => !temModulo(user, 'mercado_livre')],
      ['🧾', 'Quando a nota sai, você escolhe', 'Em Loja virtual › Nota fiscal, cada canal tem a sua regra: faturar assim que a venda entrar, numa etapa do pedido ou só pelo botão. No Mercado Livre dá para faturar sozinho na entrada: a nota vai para lá e o pedido aparece como "Faturado".'],
      ['➡️', 'A etapa depois das etiquetas', 'Também em Loja virtual › Nota fiscal: escolha em que etapa o pedido fica depois de gerar as etiquetas (por exemplo, "Embalado"), do jeito da sua operação.'],
    ],
    destino: ['/loja-virtual/pedidos', null],
    botao: 'Ir para Pedidos do site',
  },
  {
    id: 'adicionais-ifood-2026-12',
    titulo: 'Adicionais do iFood no GiroStock',
    pode: importaIfood,
    itens: [
      ['➕', 'Traga os adicionais dos lanches', 'Em Lojas & PDVs › Cardápio no iFood › aba "Adicionais": os grupos (ex.: "Turbine seu lanche", "Ponto do hambúrguer") vêm com as opções, os preços e o mínimo/máximo de cada um.'],
      ['🥓', 'Cada adicional gasta do estoque', 'Escolha o insumo de cada adicional (ex.: Bacon extra = 30 g de bacon) — o GiroStock já sugere pelo nome. Quando o adicional sai num pedido do iFood, o insumo é baixado.', (user) => importaIfood(user) && montaReceita(user)],
      ['⏸️', 'Acabou o insumo, pausa o adicional', 'Se o bacon acabar, o "Bacon extra" é pausado sozinho no iFood e volta quando o bacon voltar ao estoque.'],
      ['🏷️', 'Código nos adicionais', 'Adicional sem código no iFood recebe um código do GiroStock (ADC-0001…), gravado também no iFood. Só o código muda; o resto do lanche fica igual.'],
    ],
    destino: ['/lojas', null],
    botao: 'Ir para Lojas & PDVs',
  },
  {
    id: 'cardapio-ifood-2026-12',
    titulo: 'Cardápio do iFood no GiroStock',
    pode: (user) => importaIfood(user) || montaReceita(user),
    itens: [
      ['📥', 'Traga o cardápio que já está no iFood', 'Em Lojas & PDVs › Cardápio no iFood › "Trazer do iFood": cada lanche vira um produto no GiroStock com nome, categoria, preço, descrição, foto e código, ou é ligado a um produto que você já tem.', importaIfood],
      ['🔗', 'Ligado ao mesmo item do iFood', 'Os pedidos entram sozinhos e você passa a cuidar de tudo pelo GiroStock: preço, foto e descrição atualizam o mesmo item no iFood, sem duplicar. Os adicionais continuam lá.', importaIfood],
      ['✨', 'Receita montada pela descrição', 'Ao controlar o lanche por insumos, clique em "Sugerir insumos": o GiroStock lê a descrição (ex.: "pão, 2 carnes de 150g, bacon") e sugere os insumos que você já tem. Você confere e informa os gramas.', montaReceita],
      ['⏸️', 'Acabou o insumo, pausa no iFood', 'Com a receita pronta, ligue "Vender no iFood": se acabar o bacon, todo lanche que leva bacon é pausado sozinho no iFood e volta quando o bacon voltar ao estoque.', (user) => importaIfood(user) && montaReceita(user)],
    ],
    destino: (user) => (importaIfood(user) ? ['/lojas', null] : ['/produtos', null]),
    botao: (user) => (importaIfood(user) ? 'Ir para Lojas & PDVs' : 'Ir para Produtos'),
  },
  {
    id: 'relatorio-horario-2026-12',
    titulo: 'Relatórios por horário',
    pode: adminRelatorios,
    itens: [
      ['🕒', 'Filtre os relatórios por horário', 'Em Relatórios, clique em "Com horário" e escolha das tantas às tantas horas, em qualquer data, inclusive dias passados.'],
      ['📅', 'Em cada dia ou contínuo', '"Em cada dia": só o horário escolhido de cada dia (ex.: vendas das 18:00 às 22:00 da semana). "Contínuo": de um dia e hora até outro dia e hora, tudo no meio.'],
      ['🌙', 'Passa da meia-noite', 'Faixas como 18:00 às 02:00 funcionam: a madrugada conta como a noite anterior.'],
      ['📊', 'Vale em todos os relatórios', 'Vendas, comparativos, indicadores, estoque, fechamentos de caixa e por funcionário. A planilha exportada leva o horário no nome.'],
    ],
    destino: ['/relatorios', { aba: 'vendas' }],
    botao: 'Ver os relatórios',
  },
  {
    id: 'fechamento-caixa-2026-12',
    titulo: 'Fechamento de caixa',
    pode: adminRelatorios,
    itens: [
      ['👤', 'Fechamento por funcionário', 'Veja quanto cada um vendeu por turno, em cada forma de pagamento, com entrada e saída. Fica em Relatórios, e dá para imprimir o cupom com as assinaturas.'],
      ['🔒', 'Você controla quem fecha o caixa', 'Marque "fechar o caixa" no usuário que pode fechar. Os outros precisam da sua senha no PDV, ou você fecha pelo relatório.'],
      ['💰', 'Sobra e falta na hora', 'Informe o valor contado e o sistema mostra a diferença do dinheiro.'],
    ],
    destino: ['/relatorios', { aba: 'funcionarios' }],
    botao: 'Ver o relatório',
  },
];
// O que esta novidade mostra para este usuario (so os itens que ele pode usar); nada: null.
function paraUsuario(n, user) {
  if (!n.pode(user)) return null;
  const itens = n.itens.filter((it) => !it[3] || it[3](user));
  if (itens.length === 0) return null;
  const destino = typeof n.destino === 'function' ? n.destino(user) : n.destino;
  return { ...n, itens, destino, botao: typeof n.botao === 'function' ? n.botao(user) : n.botao };
}

// Novidades ainda nao lidas (a mais nova primeiro). Nada lido: so a mais nova e a anterior.
function naoLidas(vista, user) {
  const i = NOVIDADES.findIndex((n) => n.id === vista);
  return NOVIDADES.slice(0, i < 0 ? 2 : i).map((n) => paraUsuario(n, user)).filter(Boolean);
}

export default function Novidades() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [aberta, setAberta] = useState(false);
  const [naoLida, setNaoLida] = useState(false);
  const real = !!user && !user.master && !user.suporte && !user.suporteTeste;
  // a mais nova que este usuario pode ver (e a que o botao do topo mostra para reler)
  const minha = real ? NOVIDADES.map((n) => paraUsuario(n, user)).find(Boolean) || null : null;
  const [lista, setLista] = useState([]);

  useEffect(() => {
    if (!minha) return undefined;
    let vivo = true;
    api.get('/novidades/vista').then((r) => {
      const novas = r.vista === NOVIDADES[0].id ? [] : naoLidas(r.vista, user);
      if (vivo && novas.length) { setLista(novas); setNaoLida(true); setAberta(true); }
    }).catch(() => {});
    return () => { vivo = false; };
  }, [minha ? minha.id : null]); // eslint-disable-line react-hooks/exhaustive-deps

  const fechar = useCallback(() => {
    setAberta(false);
    setNaoLida(false);
    setLista([]);
    api.post('/novidades/vista', { id: NOVIDADES[0].id }).catch(() => {}); // falhou: volta a abrir no proximo acesso
  }, []);

  if (!minha) return null;
  const mostrar = lista.length ? lista : [minha];
  const NOVIDADE = mostrar[0];
  return (
    <>
      <button type="button" className="novidades-botao" onClick={() => setAberta(true)} aria-label={naoLida ? 'Novidades (não lidas)' : 'Novidades'}>
        ✨ <span>Novidades</span>{naoLida && <i className="novidades-ponto" />}
      </button>
      {aberta && (
        <Modal titulo={NOVIDADE.titulo} subtitulo="Novidade: o que mudou nesta atualização" onClose={fechar}>
          {mostrar.map((n, k) => (
            <div key={n.id}>
              {k > 0 && <p className="novidades-anterior">Da atualização anterior: {n.titulo}</p>}
              {n.itens.map(([icone, titulo, texto]) => (
                <div className="novidades-item" key={titulo}>
                  <i aria-hidden="true">{icone}</i>
                  <div><b>{titulo}</b><span>{texto}</span></div>
                </div>
              ))}
            </div>
          ))}
          <div className="modal-actions">
            <button type="button" onClick={fechar}>Entendi</button>
            <button type="button" className="btn-primario" onClick={() => { fechar(); navigate(NOVIDADE.destino[0], NOVIDADE.destino[1] ? { state: NOVIDADE.destino[1] } : undefined); }}>{NOVIDADE.botao}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
