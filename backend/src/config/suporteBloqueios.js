// O que uma sessao de suporte (Master atuando como Administrador de uma empresa) pode ou nao fazer.
// UM arquivo, facil de revisar. Os caminhos sao comparados SEM o prefixo /api e sem query string.
// Regras, nesta ordem:
//  1. LIBERADAS: sempre passam (encerrar o proprio suporte).
//  2. BLOQUEADAS_SEMPRE: valem mesmo com "Permitir edicao" ligado.
//  3. Leitura (GET/HEAD/OPTIONS): passa.
//  4. Escrita sem "Permitir edicao": 403 (somente leitura).
//  5. Escrita com edicao: DELETE nunca; so os cadastros da lista EDICAO_PERMITIDA (produtos, categorias, fornecedores,
//     lojas, PDVs, insumos e estoque) e os TESTES DE INTEGRACAO (ver INTEGRACOES). Tudo o mais (vendas, caixa, pedidos,
//     clientes, usuarios, campanhas, contas de pagamento/frete...) fica bloqueado.
//  6. ACOES_SO_EM_TESTE: mexem em pedidos e no cardapio da plataforma; com edicao, so passam se a conexao do iFood
//     envolvida estiver no ambiente de TESTE (quem confere e o middleware, olhando o banco).
const LEITURA = ['GET', 'HEAD', 'OPTIONS'];

const LIBERADAS = [
  { metodo: 'POST', re: /^\/master\/suporte\/encerrar$/ },
  { metodo: 'POST', re: /^\/auth\/sair$/ }, // "Sair" encerra o proprio token no servidor
  // "Testar sem gravar": copia a empresa para o banco de teste (as gravacoes do teste nunca chegam a producao).
  { metodo: 'POST', re: /^\/master\/suporte\/testar$/ },
];

const BLOQUEADAS_SEMPRE = [
  { metodos: '*', re: /^\/master(\/|$)/, motivo: 'O painel Master não está disponível durante o suporte.' },
  { metodos: 'escrita', re: /^\/users(\/|$)/, motivo: 'Usuários, senhas, permissões e 2FA não podem ser alterados em sessão de suporte.' },
  { metodos: 'escrita', re: /^\/auth\/(change-password|alterar-email|modo-teste|2fa)(\/|$)/, motivo: 'Senha, 2FA e modo teste não podem ser alterados em sessão de suporte.' },
  { metodos: 'escrita', re: /^\/(sales|orders)\/[^/]+\/cancel$/, motivo: 'Cancelamentos (estornam estoque e caixa) não são permitidos em sessão de suporte.' },
];

const EDICAO_PERMITIDA = [
  /^\/(products|categories|suppliers|locations|terminals|ingredients)(\/|$)/,
  /^\/(stock-entries|stock-movements|purchase-notes)(\/|$)/,
];

// Testes de integracao: conectar/configurar/testar. Valem em qualquer ambiente.
const INTEGRACOES = [
  /^\/integracoes\/(ifood|99food)\/(conectar|conectar-teste)$/,
  /^\/integracoes\/[0-9a-f-]{36}(\/(concluir|loja|ambiente|sincronizar))?$/i, // inclui DELETE (desconectar)
  /^\/integracoes\/([0-9a-f-]{36}\/teste\/pedido|teste\/pedidos\/[^/]+\/cliente\/[^/]+|entregas\/pedidos\/[^/]+\/teste\/avancar)$/i, // simulados
  /^\/whatsapp\/(conectar|desconectar|teste|teste\/responder|modelos\/conferir|avisos|resposta)$/,
  /^\/fiscal\/lojas\/[^/]+\/testar$/,
  /^\/loja-virtual\/(envio|raio)\/simular$/,
];

// Cada regra diz de onde tirar a conexao do iFood que sera conferida.
const ID = '([0-9a-f-]{36})';
const ACOES_SO_EM_TESTE = [
  { tipo: 'conexao', re: new RegExp(`^/integracoes/${ID}/(cardapio|disponibilidade)/enviar$`, 'i') },
  { tipo: 'pedidoExterno', re: new RegExp(`^/integracoes/pedidos/${ID}/(vincular|aceitar|cancelar|disputa)$`, 'i') },
  { tipo: 'pedidoDaEntrega', re: new RegExp(`^/integracoes/entregas/pedidos/${ID}/(cotar|chamar|cancelar)$`, 'i') },
  { tipo: 'pedido', re: new RegExp(`^/orders/${ID}/status$`, 'i') },
];
function acaoSoEmTeste(caminho) {
  for (const r of ACOES_SO_EM_TESTE) { const m = r.re.exec(caminho); if (m) return { tipo: r.tipo, id: m[1] }; }
  return null;
}

function ehEscrita(metodo) { return !LEITURA.includes(metodo); }

// Devolve a mensagem de bloqueio (string) ou null se a requisicao pode seguir.
function verificar(metodo, caminho, edicao) {
  if (LIBERADAS.some((r) => r.metodo === metodo && r.re.test(caminho))) return null;
  for (const r of BLOQUEADAS_SEMPRE) {
    if ((r.metodos === '*' || (r.metodos === 'escrita' && ehEscrita(metodo))) && r.re.test(caminho)) return r.motivo;
  }
  if (!ehEscrita(metodo)) return null;
  if (!edicao) return 'Sessão de suporte somente leitura.';
  if (INTEGRACOES.some((re) => re.test(caminho))) return null;
  if (metodo === 'DELETE') return 'Exclusões não são permitidas em sessão de suporte.';
  if (!EDICAO_PERMITIDA.some((re) => re.test(caminho))) return 'Esta ação não é permitida em sessão de suporte.';
  return null;
}

module.exports = { verificar, acaoSoEmTeste, DURACAO_MIN: 30, LIBERADAS, BLOQUEADAS_SEMPRE, EDICAO_PERMITIDA, INTEGRACOES };
