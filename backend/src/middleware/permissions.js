const { POR_CHAVE } = require('../config/modulos');

// Permissoes: cada perfil tem um padrao (MATRIX) e cada usuario pode ter ajustes
// individuais (users.permissoes) que liberam ou bloqueiam permissoes especificas.
const MATRIX = {
  'Administrador':        { Vendas: true,  Estoque: true,  Financeiro: true,  Relatorios: true,  Configuracoes: true,  CancelarVendas: true,  SangriaSuprimento: true,  Desconto: true,  FecharCaixa: true,  Pedidos: true, Clientes: true, Garcom: true, ReceberNoApp: true, Comissoes: true, LojaVirtual: true, Eventos: true, EditarProdutos: true, EditarFornecedores: true, EditarInsumos: true, ModoTeste: false, Master: false },
  'Gerente':              { Vendas: true,  Estoque: true,  Financeiro: false, Relatorios: true,  Configuracoes: false, CancelarVendas: true,  SangriaSuprimento: true,  Desconto: true,  FecharCaixa: false, Pedidos: true, Clientes: true, Garcom: true, ReceberNoApp: true, Comissoes: true, LojaVirtual: false, Eventos: true, EditarProdutos: false, EditarFornecedores: false, EditarInsumos: false, ModoTeste: false, Master: false },
  'Caixa/Operador':       { Vendas: true,  Estoque: false, Financeiro: false, Relatorios: false, Configuracoes: false, CancelarVendas: false, SangriaSuprimento: false, Desconto: false, FecharCaixa: false, Pedidos: true, Clientes: false, Garcom: false, ReceberNoApp: false, Comissoes: false, LojaVirtual: false, Eventos: false, EditarProdutos: false, EditarFornecedores: false, EditarInsumos: false, ModoTeste: false, Master: false },
  'Estoque':              { Vendas: false, Estoque: true,  Financeiro: false, Relatorios: false, Configuracoes: false, CancelarVendas: false, SangriaSuprimento: false, Desconto: false, FecharCaixa: false, Pedidos: false, Clientes: false, Garcom: false, ReceberNoApp: false, Comissoes: false, LojaVirtual: false, Eventos: false, EditarProdutos: false, EditarFornecedores: false, EditarInsumos: false, ModoTeste: false, Master: false },
  'Lanchonete/Cozinha':   { Vendas: true,  Estoque: true,  Financeiro: false, Relatorios: false, Configuracoes: false, CancelarVendas: false, SangriaSuprimento: false, Desconto: false, FecharCaixa: false, Pedidos: true, Clientes: false, Garcom: false, ReceberNoApp: false, Comissoes: false, LojaVirtual: false, Eventos: false, EditarProdutos: false, EditarFornecedores: false, EditarInsumos: false, ModoTeste: false, Master: false },
  'Financeiro':           { Vendas: false, Estoque: false, Financeiro: true,  Relatorios: true,  Configuracoes: false, CancelarVendas: false, SangriaSuprimento: false, Desconto: false, FecharCaixa: false, Pedidos: false, Clientes: false, Garcom: false, ReceberNoApp: false, Comissoes: false, LojaVirtual: false, Eventos: false, EditarProdutos: false, EditarFornecedores: false, EditarInsumos: false, ModoTeste: false, Master: false },
  // Garcom: so o app de comandas no celular (nenhuma outra area).
  'Garçom':               { Vendas: false, Estoque: false, Financeiro: false, Relatorios: false, Configuracoes: false, CancelarVendas: false, SangriaSuprimento: false, Desconto: false, FecharCaixa: false, Pedidos: false, Clientes: false, Garcom: true, ReceberNoApp: false, Comissoes: false,  LojaVirtual: false, Eventos: false, EditarProdutos: false, EditarFornecedores: false, EditarInsumos: false, ModoTeste: false, Master: false },
  // Dono da plataforma: nenhuma area de empresa; so o painel Master e o modo teste.
  'Master':               { Vendas: false, Estoque: false, Financeiro: false, Relatorios: false, Configuracoes: false, CancelarVendas: false, SangriaSuprimento: false, Desconto: false, FecharCaixa: false, Pedidos: false, Clientes: false, Garcom: false, ReceberNoApp: false, Comissoes: false, LojaVirtual: false, Eventos: false, EditarProdutos: false, EditarFornecedores: false, EditarInsumos: false, ModoTeste: true,  Master: true },
};

// Permissoes que podem ser ajustadas por usuario. 'Master' nao entra aqui:
// o perfil Master so existe por script e nao pode ser concedido por ajuste individual.
// 'ModoTeste' tambem nao: so o Master concede (painel Master > Usuarios).
const PERMISSOES = {
  Vendas: 'PDV: abrir o caixa e vender',
  SangriaSuprimento: 'PDV: fazer sangria e suprimento',
  Desconto: 'PDV: dar desconto na venda',
  FecharCaixa: 'PDV: fechar o caixa (sem isso, precisa da senha de um administrador)',
  Pedidos: 'Pedidos da lanchonete: gerar no PDV, acompanhar e finalizar',
  Clientes: 'Clientes: base de clientes, segmentos e mensagens',
  Garcom: 'Garçom: usar o app de comandas no celular',
  ReceberNoApp: 'Garçom: receber pagamentos no app (Pix, cartão e dinheiro)',
  Comissoes: 'Comissões: ver e gerir regras, extratos e acertos',
  Estoque: 'Produtos, fornecedores, insumos, entradas e transferências (criar e movimentar estoque)',
  EditarProdutos: 'Editar produtos e categorias: nome, descrição, preços, código de barras, fornecedores, ficha técnica, complementos, ativar/desativar',
  EditarFornecedores: 'Editar fornecedores e desativar',
  EditarInsumos: 'Editar insumos: nome, unidade, custo; ativar/desativar; balanço que altera o custo',
  Relatorios: 'Relatórios e histórico de vendas',
  Financeiro: 'Financeiro: contas a pagar e a receber, fluxo de caixa e resultado',
  LojaVirtual: 'Loja virtual: produtos no site, entrega, cupons, pagamentos online e clientes do site',
  Eventos: 'Eventos: agenda, abrir/encerrar o evento, estoque e relatórios do evento',
  Configuracoes: 'Usuários, lojas e PDVs',
  CancelarVendas: 'Cancelar vendas (estorna estoque e caixa)',
};

// Padrao do perfil + ajustes do usuario.
function areasEfetivas(perfil, overrides) {
  const base = { ...(MATRIX[perfil] || {}) };
  for (const [chave, valor] of Object.entries(overrides || {})) {
    if (chave !== 'Master' && chave in base && typeof valor === 'boolean') base[chave] = valor;
  }
  if (perfil === 'Administrador') base.FecharCaixa = true; // o Administrador sempre fecha o caixa
  return base;
}

// Valida os ajustes recebidos e guarda so o que difere do padrao do perfil.
// master: o painel Master tambem pode gravar 'ModoTeste'.
function normalizarOverrides(perfil, entrada, { master = false } = {}) {
  if (entrada === undefined) return undefined;
  if (entrada === null) return null;
  if (typeof entrada !== 'object' || Array.isArray(entrada)) return false;
  const padrao = MATRIX[perfil] || {};
  const resultado = {};
  for (const [chave, valor] of Object.entries(entrada)) {
    // Chaves do padrao do perfil que nao sao ajustaveis (ex.: Financeiro) sao ignoradas.
    if (chave === 'FecharCaixa' && perfil === 'Administrador') continue;
    if (!(chave in PERMISSOES) && !(master && chave === 'ModoTeste')) { if (chave in padrao && typeof valor === 'boolean') continue; return false; }
    if (typeof valor !== 'boolean') return false;
    if (padrao[chave] !== valor) resultado[chave] = valor;
  }
  return Object.keys(resultado).length > 0 ? resultado : null;
}

function requireArea(area) {
  return (req, res, next) => {
    const permitido = req.user && req.user.areas && req.user.areas[area];
    if (!permitido) {
      return res.status(403).json({ erro: `Seu usuário não tem acesso à área ${area}` });
    }
    next();
  };
}

// Modulo contratado pela empresa (plano/liberacao do Master). Vale para todos os usuarios dela, inclusive o Administrador.
function requireModulo(chave) {
  return (req, res, next) => {
    if (!req.user || !req.user.modulos || !req.user.modulos[chave]) {
      const nome = POR_CHAVE[chave] ? POR_CHAVE[chave].nome : chave;
      return res.status(403).json({ erro: `O módulo ${nome} não faz parte do plano da sua empresa`, modulo: chave });
    }
    next();
  };
}

module.exports = { requireArea, requireModulo, MATRIX, PERMISSOES, areasEfetivas, normalizarOverrides };
