// Informacoes obrigatorias da loja online (Decreto 7.962/2013 - "Lei do e-commerce"; CDC art. 49; LGPD):
//  - nome empresarial, CNPJ (ou CPF) e endereco visiveis no site;
//  - politica de trocas e devolucoes (direito de arrependimento de 7 dias) e politica de privacidade.
// O lojista pode escrever os dados e os textos (Loja virtual > Geral). Em branco: os dados vem da nota fiscal do
// estabelecimento (ou do cadastro da empresa) e as politicas usam um texto padrao, montado com os dados da loja.
const pool = require('../db/pool');

const db = () => pool.producao;
const digitos = (v) => String(v || '').replace(/\D/g, '');

function fmtDocumento(d) {
  const x = digitos(d);
  if (x.length === 14) return x.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (x.length === 11) return x.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return x || null;
}

// Dados da empresa para o rodape: o que o lojista escreveu > nota fiscal do estabelecimento > cadastro da empresa.
async function empresaDaLoja(loja, dbc = db()) {
  const fiscal = loja.location_id
    ? (await dbc.query(`SELECT razao_social, cnpj, logradouro, numero, complemento, bairro, municipio, uf, cep FROM fiscal_lojas WHERE location_id = $1 AND tenant_id = $2`, [loja.location_id, loja.tenant_id])).rows[0]
    : null;
  const t = (await dbc.query(`SELECT nome, documento FROM tenants WHERE id = $1`, [loja.tenant_id])).rows[0] || {};
  const docTenant = [11, 14].includes(digitos(t.documento).length) ? digitos(t.documento) : null;
  const razao = loja.razao_social || (fiscal && fiscal.razao_social) || null;
  const doc = loja.cnpj || (fiscal && fiscal.cnpj) || docTenant;
  const endFiscal = fiscal && fiscal.logradouro
    ? `${fiscal.logradouro}, ${fiscal.numero}${fiscal.complemento ? ` - ${fiscal.complemento}` : ''} - ${fiscal.bairro} - ${fiscal.municipio}/${fiscal.uf}${fiscal.cep ? ` - CEP ${String(fiscal.cep).replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : ''}`
    : null;
  return {
    razao_social: razao || (doc ? t.nome || null : null),
    documento: fmtDocumento(doc),
    tipo_documento: doc && digitos(doc).length === 11 ? 'CPF' : 'CNPJ',
    endereco: loja.endereco || endFiscal || null,
    completo: !!(razao || t.nome) && !!doc,
  };
}

const contatoTexto = (loja) => [
  loja.whatsapp ? `WhatsApp ${loja.whatsapp}` : null, loja.telefone ? `telefone ${loja.telefone}` : null, loja.email ? `e-mail ${loja.email}` : null,
].filter(Boolean).join(', ') || 'os nossos canais de atendimento informados no site';

function trocasPadrao(loja, emp) {
  const nome = loja.nome || emp.razao_social || 'a loja';
  return [
    `Na ${nome}, queremos que você fique satisfeito com a sua compra. Estas são as regras de troca e devolução das compras feitas por este site.`,
    '',
    'Direito de arrependimento (7 dias)',
    'Você pode desistir da compra em até 7 (sete) dias corridos a partir do recebimento do produto, sem precisar dizer o motivo (art. 49 do Código de Defesa do Consumidor). O valor pago, incluindo o frete, é devolvido integralmente.',
    '',
    'Produto com defeito',
    'Se o produto chegar com defeito ou diferente do que foi comprado, avise em até 30 dias (produtos não duráveis) ou 90 dias (produtos duráveis) a partir do recebimento. Trocamos o produto, devolvemos o valor ou abatemos o preço, como preferir, conforme o Código de Defesa do Consumidor.',
    '',
    'Troca por outro motivo (tamanho, cor, modelo)',
    'Aceitamos a troca em até 7 dias do recebimento, com o produto sem uso, com etiquetas e na embalagem original, sujeita à disponibilidade em estoque.',
    '',
    'Alimentos e produtos perecíveis',
    'Confira o pedido na entrega ou na retirada. Se houver qualquer problema, fale com a gente no mesmo dia para resolvermos.',
    '',
    'Como pedir a troca ou a devolução',
    `Fale com a gente por ${contatoTexto(loja)}, informando o número do pedido. Vamos combinar a forma de devolução do produto (sem custo para você nos casos de arrependimento e de defeito).`,
    '',
    'Reembolso',
    'O valor é devolvido pelo mesmo meio de pagamento: Pix é devolvido na conta de origem; no cartão de crédito, o estorno aparece na fatura conforme o prazo do banco emissor.',
  ].join('\n');
}

function privacidadePadrao(loja, emp) {
  const nome = loja.nome || emp.razao_social || 'a loja';
  const quem = emp.razao_social ? `${emp.razao_social}${emp.documento ? ` (${emp.tipo_documento} ${emp.documento})` : ''}` : nome;
  return [
    `Esta política explica como ${quem}, responsável por este site, cuida dos seus dados pessoais, conforme a Lei Geral de Proteção de Dados (Lei 13.709/2018).`,
    '',
    'Quais dados coletamos',
    'Nome, e-mail, telefone, CPF (quando informado ou exigido para a nota fiscal), endereços de entrega e o histórico dos seus pedidos.',
    '',
    'Para que usamos',
    'Para criar a sua conta, processar e entregar os pedidos, emitir a nota fiscal, falar com você sobre o pedido e cumprir obrigações legais. Mensagens de ofertas só são enviadas se você autorizar, e você pode cancelar quando quiser.',
    '',
    'Com quem compartilhamos',
    'Somente com quem é necessário para concluir a compra: o meio de pagamento (Mercado Pago), as transportadoras e os entregadores, e os órgãos fiscais (nota fiscal). Não vendemos os seus dados.',
    '',
    'Pagamentos',
    'Os dados do cartão são digitados direto no ambiente seguro do Mercado Pago e não ficam guardados neste site.',
    '',
    'Seus direitos',
    `Você pode ver e corrigir os seus dados na sua conta, pedir uma cópia deles ou excluir a sua conta a qualquer momento (Minha conta > Excluir conta). Dúvidas: ${contatoTexto(loja)}.`,
    '',
    'Segurança',
    'O site usa conexão segura (HTTPS) e as senhas são guardadas de forma criptografada.',
  ].join('\n');
}

const TITULOS = { trocas: 'Trocas e devoluções', privacidade: 'Política de privacidade' };
const COLUNA = { trocas: 'politica_trocas', privacidade: 'politica_privacidade' };

// { tipo, titulo, texto, padrao } do texto que vale no site.
async function politica(loja, tipo, dbc = db()) {
  if (!TITULOS[tipo]) return null;
  const proprio = String(loja[COLUNA[tipo]] || '').trim();
  if (proprio) return { tipo, titulo: TITULOS[tipo], texto: proprio, padrao: false };
  const emp = await empresaDaLoja(loja, dbc);
  return { tipo, titulo: TITULOS[tipo], texto: tipo === 'trocas' ? trocasPadrao(loja, emp) : privacidadePadrao(loja, emp), padrao: true };
}

// Texto longo do lojista: mantem as quebras de linha (no maximo 2 seguidas), sem espacos sobrando.
function normalizarTextoLongo(v, max = 8000) {
  return String(v === undefined || v === null ? '' : v).replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

module.exports = { empresaDaLoja, politica, normalizarTextoLongo, fmtDocumento, TITULOS };
