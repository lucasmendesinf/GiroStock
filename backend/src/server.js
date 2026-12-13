require('dotenv').config();
const app = require('./app');
const monitoramento = require('./services/monitoramento');
const backup = require('./services/backup');
const suporte = require('./services/suporte');
const ifood = require('./integracoes/ifood/servico');
const lojaVirtual = require('./services/lojaVirtual');

const port = process.env.PORT || 3000;
monitoramento.iniciarLimpezaDiaria();
backup.iniciarAgendador();
suporte.iniciarVarredura();
require('./services/suporteTeste').iniciarVarredura(); // "Testar sem gravar" do suporte: apaga as copias de testes encerrados/parados (a cada 60 s)
ifood.iniciarPolling(); // pedidos do iFood a cada 30 s (so com IFOOD_CLIENT_ID/IFOOD_CLIENT_SECRET configurados)
lojaVirtual.iniciarVarredura(); // loja virtual: confere Pix/cartão pendentes e cancela os não pagos no prazo (a cada 60 s)
require('./services/codigoLogin').validarInicializacao().catch((err) => console.error('login por código (cardápio): não foi possível ler a configuração', err.message)); // login por codigo da loja
require('./services/mercadoLivre').iniciarVarredura(); // Mercado Livre: estoque/preco para os anuncios e a situacao deles (a cada 2 min)
lojaVirtual.iniciarVarreduraEnvios(); // loja virtual: acompanha as etiquetas do Melhor Envio (rastreio e entrega, a cada 15 min)
app.listen(port, () => {
  console.log(`GiroStock API rodando na porta ${port}`);
});
require('./services/fiscal').iniciarVarredura(); // nota fiscal: envia as NFC-e emitidas em contingencia quando a SEFAZ volta (a cada 2 min)
require('./integracoes/whatsappCampanhas').iniciarEnvio(); // WhatsApp: envia as campanhas na fila (a cada 5 s)
require('./integracoes/whatsapp').iniciarVarredura(); // WhatsApp: avisa o cliente de cada etapa do pedido (a cada 10 s)
require('./integracoes/testeSimulado').iniciarCiclosTeste(); // modo teste: iFood e WhatsApp simulados rodando no banco de teste (a cada 5 s)
