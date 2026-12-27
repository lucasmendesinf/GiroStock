const express = require('express');
// Faz o Express 4 encaminhar erros de handlers async ao middleware de erro.
// Sem isso, qualquer erro do banco (ex: id invalido) derrubava o processo inteiro.
require('express-async-errors');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');

const { authRequired } = require('./middleware/auth');
const { mapPgError, HttpError } = require('./utils/http');
const monitoramento = require('./services/monitoramento');

const authRoutes = require('./routes/auth.routes');
const usersRoutes = require('./routes/users.routes');
const suppliersRoutes = require('./routes/suppliers.routes');
const productsRoutes = require('./routes/products.routes');
const gradesRoutes = require('./routes/grades.routes');
const stockRoutes = require('./routes/stock.routes');
const ingredientsRoutes = require('./routes/ingredients.routes');
const locationsRoutes = require('./routes/locations.routes');
const cashRoutes = require('./routes/cash.routes');
const salesRoutes = require('./routes/sales.routes');
const reportsRoutes = require('./routes/reports.routes');
const ordersRoutes = require('./routes/orders.routes');
const garcomRoutes = require('./routes/garcom.routes');
const comissoesRoutes = require('./routes/comissoes.routes');
const eventosRoutes = require('./routes/eventos.routes');
const fiscalRoutes = require('./routes/fiscal.routes');
const avisosRoutes = require('./routes/avisos.routes');
const whatsappRoutes = require('./routes/whatsapp.routes');
const agendaPublicaRoutes = require('./routes/agenda.publica.routes');
const { soGarcom } = require('./middleware/garcomGuard');
const customersRoutes = require('./routes/customers.routes');
const masterSuporteRoutes = require('./routes/master.suporte.routes');
const empresaRoutes = require('./routes/empresa.routes');
const masterRoutes = require('./routes/master.routes');
const masterVisaoRoutes = require('./routes/master.visao.routes');
const masterConfigRoutes = require('./routes/master.config.routes');
const integracoesRoutes = require('./routes/integracoes.routes');
const financeiroRoutes = require('./routes/financeiro.routes');
const webhooksRoutes = require('./routes/webhooks.routes');
const lojaPublicaRoutes = require('./routes/loja.publica.routes');
const lojaVirtualRoutes = require('./routes/lojaVirtual.routes');
const mercadoLivreRoutes = require('./routes/mercadoLivre.routes');
const statusLojaRoutes = require('./routes/statusLoja.routes');
const { router: complementosRoutes } = require('./routes/complementos.routes');

const app = express();
// O app roda atras de um proxy (Apache/Passenger no cPanel, nginx no docker): o IP de quem acessa vem no X-Forwarded-For.
// 1 = confia so no proxy imediatamente antes do app (usa o ultimo endereco da lista, que quem acessa nao consegue inventar).
// Sem isso, req.ip seria o do proprio proxy e os limites por IP (login, loja virtual) contariam todo mundo junto.
app.set('trust proxy', 1);

// CSP desabilitado: o frontend carrega a fonte do Google Fonts (cross-origin)
// e este e um sistema interno, nao uma pagina publica renderizando conteudo de terceiros.
// Mapas (entrega por raio): os tiles vem de outro dominio. COEP require-corp bloquearia as imagens e o Referrer-Policy no-referrer
// faria o servidor de tiles (OpenStreetMap) recusar o pedido (a politica de uso exige o Referer); por isso estes dois ficam mais brandos.
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, referrerPolicy: { policy: 'strict-origin-when-cross-origin' } }));
app.use(cors());
// Webhooks antes do express.json: a assinatura e conferida sobre o corpo bruto.
app.use('/api/webhooks', webhooksRoutes);
// Fotos da loja virtual: corpo binario (a tela ja reduz a imagem); o limite real (2 MB) e conferido na rota.
app.use('/api/loja-virtual/imagens', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '3mb' }));
app.use('/api/eventos-imagens', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '3mb' }));
app.use('/api/products/:id/imagem', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '3mb' }));
app.use(express.json());
app.use('/api', monitoramento.contarRequisicao);

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.use('/api/auth', authRoutes);
// API publica do site da loja virtual (chave da loja; sem login do sistema).
app.use('/api/loja/v1', lojaPublicaRoutes);
app.use('/api', mercadoLivreRoutes.publicoRouter); // volta do login do Mercado Livre (publica, com state assinado)
// Agenda publica de eventos (chave publica da empresa): o site do cliente busca os eventos e o pop-up.
app.use('/api/agenda/v1', agendaPublicaRoutes);

app.use('/api', authRequired, soGarcom, empresaRoutes);
app.use('/api', authRequired, usersRoutes);
app.use('/api', authRequired, suppliersRoutes);
app.use('/api', authRequired, complementosRoutes);
app.use('/api', authRequired, productsRoutes);
app.use('/api', authRequired, gradesRoutes);
app.use('/api', authRequired, stockRoutes);
app.use('/api', authRequired, ingredientsRoutes);
app.use('/api', authRequired, locationsRoutes);
app.use('/api', authRequired, cashRoutes);
app.use('/api', authRequired, integracoesRoutes);
app.use('/api', authRequired, financeiroRoutes);
app.use('/api', authRequired, require('./routes/formasPagamento.routes'));
app.use('/api', authRequired, lojaVirtualRoutes);
app.use('/api', authRequired, mercadoLivreRoutes.router);
app.use('/api', authRequired, statusLojaRoutes);
app.use('/api', authRequired, salesRoutes);
app.use('/api', authRequired, reportsRoutes);
app.use('/api', authRequired, ordersRoutes);
app.use('/api', authRequired, garcomRoutes);
app.use('/api', authRequired, comissoesRoutes);
app.use('/api', authRequired, eventosRoutes);
app.use('/api', authRequired, fiscalRoutes);
app.use('/api', authRequired, avisosRoutes);
app.use('/api', authRequired, whatsappRoutes);
app.use('/api', authRequired, customersRoutes);
app.use('/api', authRequired, masterSuporteRoutes); // antes do masterRoutes: "encerrar suporte" precisa passar sem a area Master
app.use('/api', authRequired, masterRoutes);
app.use('/api', authRequired, masterVisaoRoutes);
app.use('/api', authRequired, masterConfigRoutes);

// Loja virtual (loja/dist): o mesmo servidor atende todas as lojas. Endereco de uma loja (subdominio da plataforma
// ou dominio proprio) -> o site da loja; /loja/<subdominio>/ -> link da loja no endereco do proprio sistema (sem
// precisar de dominio nem de configuracao na hospedagem); /loja-previa/<subdominio>/ -> pre-visualizacao.
// Os arquivos do site ficam em /loja-assets (nomes com hash: cache longo). O resto continua sendo o sistema.
const lojaDist = path.join(__dirname, '..', '..', 'loja', 'dist');
if (fs.existsSync(lojaDist)) {
  const lojaVirtual = require('./services/lojaVirtual');
  const lojaSeo = require('./services/lojaSeo');
  const indexLoja = () => path.join(lojaDist, 'index.html');
  // index.html em memoria (relido quando o build muda): cada pagina sai com o titulo e a previa dela (lojaSeo)
  let htmlLoja = { em: 0, html: '' };
  const lerIndexLoja = () => {
    const em = fs.statSync(indexLoja()).mtimeMs;
    if (em !== htmlLoja.em) htmlLoja = { em, html: fs.readFileSync(indexLoja(), 'utf8') };
    return htmlLoja.html;
  };
  app.use('/loja-assets', express.static(lojaDist, { index: false, maxAge: '365d', immutable: true }));
  app.use(async (req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path.startsWith('/loja-assets/')) return next();
    let ehLoja = /^\/(loja|loja-previa)\/[a-z0-9-]+(\/|$)/.test(req.path);
    if (!ehLoja) {
      try { ehLoja = !!(await lojaVirtual.lojaIdDoHost(req.hostname)); } catch (err) { ehLoja = false; }
    }
    if (!ehLoja) return next();
    try {
      if (/\/sitemap\.xml$/.test(req.path)) {
        const xml = await lojaSeo.sitemap(req);
        if (!xml) return res.status(404).type('text/plain').send('loja fora do ar');
        return res.set('Cache-Control', 'public, max-age=3600').type('application/xml').send(xml);
      }
      if (/\/robots\.txt$/.test(req.path)) return res.set('Cache-Control', 'public, max-age=3600').type('text/plain').send(await lojaSeo.robots(req));
    } catch (err) {
      return res.status(404).type('text/plain').send('loja não encontrada');
    }
    res.set('Cache-Control', 'no-cache');
    let html;
    try { html = lerIndexLoja(); } catch (err) { return res.sendFile(indexLoja()); }
    return res.type('html').send(await lojaSeo.paginaComMeta(req, html));
  });
}

// Serve o build do frontend (frontend/dist) quando presente, permitindo rodar
// backend + frontend como um unico processo Node (ex: cPanel Node.js Selector,
// sem Docker/Nginx). Em desenvolvimento local o Vite dev server continua
// separado e essa pasta simplesmente nao existe.
const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get(/^(?!\/api).*/, (req, res) => {
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

app.use((req, res) => {
  res.status(404).json({ erro: 'rota nao encontrada' });
});

// Erros 5xx ficam em erros_sistema (so os 5xx; 4xx e 409 sao erros de negocio esperados e nao entram).
// eslint-disable-next-line no-unused-vars
function tratarErros(err, req, res, next) {
  if (err.status && err.status < 500) {
    // HttpError das rotas ou JSON malformado no corpo (body-parser)
    const erro = err.type === 'entity.parse.failed' ? 'corpo da requisicao nao e um JSON valido' : err.message;
    return res.status(err.status).json({ erro, ...(err.extra || {}) });
  }
  // 502/503 de proposito (plataforma de delivery recusou, servico nao configurado): a mensagem explica o que houve.
  if (err instanceof HttpError && (err.status === 502 || err.status === 503)) return res.status(err.status).json({ erro: err.message });
  const mapped = mapPgError(err);
  if (mapped) {
    if (mapped.status >= 500) monitoramento.registrarErro(req, mapped.status, err);
    return res.status(mapped.status).json({ erro: mapped.erro });
  }
  console.error(err);
  monitoramento.registrarErro(req, 500, err);
  res.status(500).json({ erro: 'erro interno do servidor' });
}
app.use(tratarErros);

module.exports = app;
module.exports.tratarErros = tratarErros; // usado pelo teste e2e da Fase 2
