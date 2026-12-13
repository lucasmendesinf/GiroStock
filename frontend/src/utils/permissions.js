// Areas do sistema por tela. O backend envia em user.areas o que o perfil acessa
// (mesma matriz de backend/src/middleware/permissions.js).
export const TELAS = [
  { path: '/master', label: 'Master', area: 'Master' },
  { path: '/inicio', label: 'Início', area: null, paraPerfis: ['Administrador', 'Gerente', 'Financeiro', 'Estoque', 'Lanchonete/Cozinha'] },
  { path: '/pdv', label: 'PDV', area: 'Vendas' },
  { path: '/pedidos', label: 'Pedidos', area: 'Pedidos', requer: 'usaPedidos' },
  { path: '/comandas', label: 'Comandas', area: 'Vendas', modulo: 'garcom' },
  { path: '/garcom', label: 'Garçom', area: 'Garcom', modulo: 'garcom' },
  { path: '/comissoes', label: 'Comissões', area: 'Comissoes', modulo: 'garcom' },
  { path: '/eventos', label: 'Eventos', area: 'Eventos', modulo: 'eventos' },
  { path: '/whatsapp', label: 'WhatsApp', area: 'Configuracoes', modulo: 'whatsapp', exigeModulo: true },
  { path: '/nota-fiscal', label: 'Nota fiscal', area: null, algumaArea: ['Configuracoes', 'Estoque', 'CancelarVendas'], modulo: 'nota_fiscal', exigeModulo: true },
  { path: '/clientes', label: 'Clientes', area: 'Clientes' },
  { path: '/produtos', label: 'Produtos & Estoque', area: 'Estoque' },
  { path: '/fornecedores', label: 'Fornecedores', area: 'Estoque' },
  { path: '/lojas', label: 'Lojas & PDVs', area: 'Configuracoes' },
  { path: '/formas-pagamento', label: 'Formas de pagamento', area: 'Configuracoes' },
  { path: '/usuarios', label: 'Usuários', area: 'Configuracoes' },
  { path: '/relatorios', label: 'Relatórios', area: 'Relatorios' },
  { path: '/financeiro', label: 'Financeiro', area: 'Financeiro' },
  { path: '/loja-virtual', label: 'Loja virtual', area: 'LojaVirtual' },
  { path: '/mercado-livre', label: 'Mercado Livre', area: 'LojaVirtual', modulo: 'mercado_livre', exigeModulo: true },
];

// Modulo contratado pela empresa (PDV, Lanchonete, Pedidos...). Sessao antiga sem `modulos` = tudo liberado (o servidor confere de novo).
export function temModulo(user, chave) {
  return !!user && (!user.modulos || user.modulos[chave] !== false);
}

export function podeAcessar(user, area) {
  if (!user) return false;
  if (!area) return true;
  return !!(user.areas && user.areas[area]);
}

// algumaArea: a tela aparece para quem tem qualquer uma delas. exigeModulo: modulo que vem desligado (precisa estar marcado na empresa).
export function podeAlgumaArea(user, areas) {
  return !areas || areas.some((a) => podeAcessar(user, a));
}
export function telasDoUsuario(user) {
  // Com o admin da Calutec configurado (user.adminUrl), o painel Master nao aparece aqui: ele mora no admin.
  return TELAS.filter((t) => !(t.area === 'Master' && user.adminUrl) && podeAcessar(user, t.area) && podeAlgumaArea(user, t.algumaArea) && (!t.requer || user[t.requer])
    && (!t.modulo || (t.exigeModulo ? !!(user.modulos && user.modulos[t.modulo]) : temModulo(user, t.modulo))) && (!t.paraPerfis || t.paraPerfis.includes(user.perfil)));
}

// Tela inicial apos o login: caixa vai direto ao PDV, estoque aos produtos, etc.
export function rotaInicial(user) {
  if (!user) return '/login';
  if (user.perfil === 'Garçom' && podeAcessar(user, 'Garcom')) return '/garcom';
  if (user.perfil === 'Caixa/Operador' && podeAcessar(user, 'Vendas')) return '/pdv';
  const telas = telasDoUsuario(user);
  return telas.length > 0 ? telas[0].path : '/inicio';
}
