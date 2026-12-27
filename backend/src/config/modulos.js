// Modulos (segmentos) que o Master libera por plano ou por empresa: o cliente so ve e usa o que contratou.
// Sempre incluido em qualquer plano: Inicio, Produtos & Estoque, Fornecedores, Lojas & PDVs, Usuarios e Relatorios.
//
// chave       -> guardada em planos.recursos / tenants.recursos ({"pdv": true, "pedidos": false, ...})
// padrao      -> valor quando o plano ainda nao tem a chave (pdv/lanchonete sempre existiram; o resto e opcional)
// requer      -> modulos que precisam estar ligados junto (ex.: Pedidos e finalizado no caixa do PDV)
// disponivel  -> false = ainda em desenvolvimento ("em breve"): ja pode ser liberado, passa a valer quando ficar pronto
// areas       -> areas de permissao desligadas para todos da empresa quando o modulo esta desligado
const MODULOS = [
  {
    chave: 'pdv', nome: 'Ponto de venda (PDV)', padrao: true, disponivel: true, requer: [],
    descricao: 'Caixa, venda no balcão com leitor de código de barras, formas de pagamento, sangria/suprimento e cupom.',
    areas: ['Vendas', 'SangriaSuprimento', 'Desconto', 'FecharCaixa', 'CancelarVendas'],
  },
  {
    chave: 'lanchonete', nome: 'Lanchonete e cozinha', padrao: true, disponivel: true, requer: ['pdv'],
    descricao: 'Lanches com ficha técnica, insumos com baixa automática e comanda da cozinha.',
    areas: [],
  },
  {
    chave: 'pedidos', nome: 'Pedidos', padrao: false, disponivel: true, requer: ['pdv'],
    descricao: 'Pedidos de mesa, retirada e entrega (balcão, telefone e WhatsApp), entregadores e acompanhamento.',
    areas: ['Pedidos'],
  },
  {
    chave: 'garcom', nome: 'Garçom e comandas', padrao: false, disponivel: true, requer: ['pedidos'],
    descricao: 'Perfil Garçom e app no celular: comandas de mesa e de pista com várias rodadas, fechamento no caixa e base para comissões.',
    areas: ['Garcom', 'ReceberNoApp', 'Comissoes'],
  },
  {
    chave: 'clientes', nome: 'Clientes', padrao: false, disponivel: true, requer: [],
    descricao: 'Base de clientes, segmentos e mensagens por WhatsApp.',
    areas: ['Clientes'],
  },
  {
    chave: 'delivery_apps', nome: 'iFood e 99Food', padrao: false, disponivel: true, requer: ['pedidos'],
    descricao: 'Pedidos do iFood e da 99Food entrando direto na tela de Pedidos (aceite, preparo, entrega e cancelamento sincronizados).',
    areas: [],
  },
  {
    chave: 'eventos', nome: 'Casa de shows e eventos', padrao: false, disponivel: true, requer: ['pdv'],
    descricao: 'Agenda de eventos, PDVs e estoque do evento, faturamento e perdas por evento.',
    areas: ['Eventos'],
  },
  {
    chave: 'whatsapp', nome: 'WhatsApp (API oficial)', padrao: false, disponivel: true, requer: [],
    descricao: 'Conecta o WhatsApp Business da empresa (API oficial da Meta; o número continua no celular) e avisa o cliente de cada etapa do pedido: recebido, em preparo, pronto, saiu para entrega e cancelado.',
    areas: [],
  },
  {
    chave: 'loja_virtual', nome: 'Loja virtual', padrao: false, disponivel: true, requer: [],
    descricao: 'Site de vendas da empresa ligado ao sistema por API: produtos com fotos e promoções, conta do cliente, carrinho, retirada e entrega por bairro, cupons e pagamento online (Mercado Pago). Loja online: pedidos com separação, envio e rastreio na própria loja virtual; cardápio digital: os pedidos caem na tela de Pedidos (precisa do módulo Pedidos).',
    areas: ['LojaVirtual'],
  },
  {
    chave: 'mercado_livre', nome: 'Mercado Livre', padrao: false, disponivel: true, requer: ['loja_virtual'],
    descricao: 'Publica os produtos da loja virtual no Mercado Livre (categoria, fotos, ficha técnica) com estoque e preço sincronizados; produtos de categorias proibidas ficam de fora.',
    areas: [],
  },
  {
    chave: 'nota_fiscal', nome: 'Nota fiscal (NFC-e e NF-e)', padrao: false, disponivel: true, requer: [],
    descricao: 'Nota emitida direto na SEFAZ, sem custo por nota: configuração fiscal por loja (certificado A1, CSC), ambiente de teste e perfis fiscais. No PDV: cupom fiscal (NFC-e). Na loja virtual e no Mercado Livre: NF-e de venda, emitida na etapa que a loja escolher para cada canal. Não precisa do PDV.',
    areas: [],
  },
  {
    chave: 'financeiro', nome: 'Financeiro', padrao: false, disponivel: true, requer: [],
    descricao: 'Contas a pagar e a receber (com parcelas e duplicatas da nota), fluxo de caixa com as vendas e o prazo de cada forma de pagamento, resultado do mês e indicadores.',
    areas: ['Financeiro'],
  },
];

const CHAVES = MODULOS.map((m) => m.chave);
const POR_CHAVE = Object.fromEntries(MODULOS.map((m) => [m.chave, m]));

// Desliga em cascata o que depende de um modulo desligado (ex.: sem PDV, sem Pedidos).
function aplicarDependencias(mods) {
  const r = { ...mods };
  let mudou = true;
  while (mudou) {
    mudou = false;
    for (const m of MODULOS) {
      if (r[m.chave] && m.requer.some((dep) => !r[dep])) { r[m.chave] = false; mudou = true; }
    }
  }
  return r;
}

// Mensagem do primeiro modulo ligado sem a dependencia (para recusar a gravacao com explicacao), ou null.
function conflitoDeDependencia(mods) {
  for (const m of MODULOS) {
    if (!mods[m.chave]) continue;
    const falta = m.requer.find((dep) => !mods[dep]);
    if (falta) return `o módulo "${m.nome}" precisa do módulo "${POR_CHAVE[falta].nome}" ligado`;
  }
  return null;
}

// Catalogo para as telas (sem as areas internas).
function catalogo() {
  return MODULOS.map(({ chave, nome, descricao, disponivel, requer }) => ({ chave, nome, descricao, disponivel, requer }));
}

module.exports = { MODULOS, CHAVES, POR_CHAVE, aplicarDependencias, conflitoDeDependencia, catalogo };
