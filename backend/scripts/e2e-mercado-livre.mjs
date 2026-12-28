// e2e do Mercado Livre (etapas 1 e 2): app no Master, conectar a conta (OAuth), central de anuncios com checklist,
// regras de categoria, ficha tecnica, comissao, publicar, sincronizar estoque/preco/situacao, pausar, moderacao,
// renovacao do token e permissoes.
// Precisa: simulador (npm run ml:simulador, porta 4994) e no .env ML_API_URL/ML_AUTH_URL=http://localhost:4994 e
// ML_VARREDURA_SEGUNDOS=2. Banco recem-criado (migrate + seed). Uso: npm run test:e2e:mercado-livre
import 'dotenv/config';
import pg from 'pg';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tokenDoMasterComDoisFatores } from './e2e-2fa-helper.mjs';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = process.env.API_URL || 'http://localhost:3000';
const SIM = process.env.ML_SIM_URL || 'http://localhost:4994';
const prod = new pg.Client({ connectionString: process.env.DATABASE_URL });
await prod.connect();
let pass = 0;
let fail = 0;
const check = (n, c, i) => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FALHA ${n} -> ${String(JSON.stringify(i)).slice(0, 600)}`); } };
async function req(method, url, body, headers = {}, extra = {}) {
  if (body === null) body = undefined;
  const res = await fetch(url, { method, headers: { ...(body !== undefined && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body), ...extra });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: res.status, j, h: res.headers };
}
const api = (m, r, b, tok, h = {}) => req(m, `${B}/api${r}`, b, { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...h });
const sim = (m, r) => req(m, `${SIM}${r}`);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function ate(fn, ms = 15000) { const fim = Date.now() + ms; while (Date.now() < fim) { const v = await fn(); if (v) return v; await esperar(400); } return null; }
const itemSim = async (id) => (await sim('GET', '/_sim/itens')).j.find((x) => x.id === id);

const SENHA = crypto.randomBytes(9).toString('base64url');
spawnSync('node', ['scripts/master.js'], { cwd: raiz, env: { ...process.env, MASTER_EMAIL: 'e2e.ml.master@girostock.local', MASTER_PASSWORD: SENHA, MASTER_NOME: 'E2E ML Master' } });
const MAS = await tokenDoMasterComDoisFatores(B, 'e2e.ml.master@girostock.local', SENHA);
const A = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
const E = (await prod.query(`SELECT tenant_id FROM users WHERE email = 'admin@girostock.local'`)).rows[0].tenant_id;
const L = Object.fromEntries((await api('GET', '/locations', null, A)).j.map((l) => [l.nome, l.id]));
await sim('POST', '/_sim/reset');
await prod.query(`UPDATE config_global SET valor = valor - 'mercadolivre_producao' WHERE chave = 'delivery_credenciais'`);

console.log('\n# 1. Módulo e app');
check('sem o módulo Mercado Livre -> 403', (await api('GET', '/mercado-livre/conta', null, A)).s === 403);
check('o módulo precisa da Loja virtual', (await api('PATCH', `/master/empresas/${E}`, { recursos: { mercado_livre: true, loja_virtual: false } }, MAS)).s === 400);
check('Master liga Loja virtual + Mercado Livre', (await api('PATCH', `/master/empresas/${E}`, { recursos: { loja_virtual: true, mercado_livre: true } }, MAS)).s === 200);
let ct = await api('GET', '/mercado-livre/conta', null, A);
check('sem o app da Calutec: conta mostra "app não configurado"', ct.s === 200 && ct.j.app_configurado === false && ct.j.conectado === false, ct.j);
check('conectar sem o app -> 409', (await api('POST', '/mercado-livre/conectar', {}, A)).s === 409);
const app = await api('PUT', '/master/config/delivery/mercadolivre_producao', { client_id: 'ML-SIM-APP', client_secret: 'segredo-sim-123' }, MAS);
check('Master cadastra o app do Mercado Livre (segredo não volta)', app.s === 200 && !JSON.stringify(app.j).includes('segredo-sim-123') && app.j.slots.some((x) => x.slot === 'mercadolivre_producao' && x.configurado), app.j);

console.log('\n# 2. Conectar a conta (OAuth)');
await api('PUT', '/loja-virtual', { location_id: L.Lanchonete }, A);
await esperar(5200); // credenciais em cache por 5 s
const cn = await api('POST', '/mercado-livre/conectar', {}, A);
check('link de autorização com state assinado', cn.s === 200 && /\/authorization\?/.test(cn.j.url) && /state=/.test(cn.j.url) && /redirect_uri=/.test(cn.j.url), cn.j);
const negado = await req('GET', `${cn.j.url}&negar=1`, undefined, {}, { redirect: 'manual' });
const voltaNegada = await req('GET', negado.h.get('location'), undefined, {}, { redirect: 'manual' });
check('usuário recusa no Mercado Livre: volta com aviso, sem conectar', /\/mercado-livre\?erro=/.test(voltaNegada.h.get('location') || '') && !(await api('GET', '/mercado-livre/conta', null, A)).j.conectado, voltaNegada.h.get('location'));
const ok1 = await req('GET', cn.j.url, undefined, {}, { redirect: 'manual' });
const forjado = new URL(ok1.h.get('location')); forjado.searchParams.set('state', 'forjado');
check('state forjado -> não conecta', /erro=/.test((await req('GET', forjado.toString(), undefined, {}, { redirect: 'manual' })).h.get('location') || ''));
const cn2 = await api('POST', '/mercado-livre/conectar', {}, A);
const ida = await req('GET', cn2.j.url, undefined, {}, { redirect: 'manual' });
const volta = await req('GET', ida.h.get('location'), undefined, {}, { redirect: 'manual' });
check('volta do Mercado Livre: conecta e leva para a tela', volta.s === 302 && /\/mercado-livre\?conectado=1/.test(volta.h.get('location') || ''), volta.h.get('location'));
ct = await api('GET', '/mercado-livre/conta', null, A);
check('conta conectada (apelido) e estoque da loja virtual por padrão', ct.j.conectado && ct.j.conta.apelido === 'LOJA_TESTE_GIRO' && ct.j.conta.location_id === L.Lanchonete, ct.j);
const linhaConta = (await prod.query(`SELECT access_token_cript, refresh_token_cript FROM ml_contas WHERE tenant_id = $1`, [E])).rows[0];
check('tokens guardados cifrados', linhaConta && !/APP_USR|TG-/.test(linhaConta.access_token_cript + linhaConta.refresh_token_cript));

console.log('\n# 3. Central de anúncios: checklist e regras');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const catRoupa = (await api('POST', '/categories', { nome: 'Bonés' }, A)).j;
const catBebida = (await api('POST', '/categories', { nome: 'Cervejas' }, A)).j;
const novo = async (nome, cat, qtd, extra = {}) => (await api('POST', '/products', { nome, categoria_id: cat.id, barcode: `789${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`, unidade: 'UN', preco_custo: 20, preco_venda: 49.9, location_id: L.Lanchonete, estoque_inicial: qtd, ...extra }, A)).j;
const BONE = await novo('Boné Aba Curva Preto', catRoupa, 10);
const CERV = await novo('Cerveja Lata 350ml', catBebida, 30, { preco_venda: 6, preco_custo: 3 });
const SEMFOTO = await novo('Boné sem foto', catRoupa, 5);
const foto = (await api('POST', '/loja-virtual/imagens', png, A, { 'content-type': 'image/png' })).j;
await api('PUT', `/loja-virtual/produtos/${BONE.id}`, { publicado: true, imagens: [foto.id], descricao: 'Boné aba curva, regulagem atrás, 100% algodão.', peso_kg: 0.2, altura_cm: 12, largura_cm: 20, comprimento_cm: 25 }, A);
await api('PUT', `/loja-virtual/produtos/${CERV.id}`, { publicado: true, imagens: [foto.id] }, A);
await prod.query(`UPDATE products SET ncm = '65050090' WHERE id = $1`, [BONE.id]);
let lista = (await api('GET', '/mercado-livre/anuncios', null, A)).j;
const lb = () => lista.produtos.find((p) => p.id === BONE.id);
const lc = () => lista.produtos.find((p) => p.id === CERV.id);
const ls = () => lista.produtos.find((p) => p.id === SEMFOTO.id);
check('boné: checklist completo (pronto para publicar)', lb() && lb().checklist.pronto && lb().checklist.pendencias === 0 && lb().estoque_disponivel === 10, lb() && lb().checklist);
check('sem foto: pendente, mostrando o que falta', ls() && !ls().checklist.pronto && ls().checklist.itens.some((i) => i.chave === 'foto' && !i.ok), ls() && ls().checklist);
check('cerveja: alerta de produto restrito', lc() && /restrito/.test(lc().checklist.alerta || ''), lc() && lc().checklist);
const cats = (await api('GET', '/mercado-livre/categorias', null, A)).j;
check('regras: sugere bloquear a categoria Cervejas', cats.find((c) => c.id === catBebida.id).sugestao_bloquear === true && !cats.find((c) => c.id === catRoupa.id).sugestao_bloquear);
await api('PUT', `/mercado-livre/categorias/${catBebida.id}`, { bloqueada: true }, A);
lista = (await api('GET', '/mercado-livre/anuncios', null, A)).j;
check('categoria bloqueada: produto fica de fora', lc().categoria_bloqueada && !lc().checklist.pronto && lista.contagem.bloqueados >= 1, lista.contagem);
check('filtro "prontos" traz o boné e não a cerveja', ((r) => r.produtos.some((p) => p.id === BONE.id) && !r.produtos.some((p) => p.id === CERV.id))((await api('GET', '/mercado-livre/anuncios?filtro=prontos', null, A)).j));
check('publicar produto bloqueado -> 422', (await api('PUT', `/mercado-livre/anuncios/${CERV.id}`, { titulo: 'Cerveja Lata 350ml', categoria_id: 'MLB9999' }, A)).s === 422);
check('publicar sem foto -> 422 explicando', ((r) => r.s === 422 && /foto/.test(r.j.erro))(await api('PUT', `/mercado-livre/anuncios/${SEMFOTO.id}`, { titulo: 'Boné sem foto', categoria_id: 'MLB1234' }, A)));

console.log('\n# 4. Publicar');
const prep = (await api('GET', `/mercado-livre/anuncios/${BONE.id}/preparar`, null, A)).j;
check('categoria sugerida pelo Mercado Livre', prep.categorias && prep.categorias[0].id === 'MLB1234' && prep.titulo === 'Boné Aba Curva Preto', prep);
const ficha = (await api('GET', `/mercado-livre/anuncios/${BONE.id}/ficha?categoria=MLB1234`, null, A)).j;
const fa = (id) => ficha.atributos.find((a) => a.id === id);
check('ficha técnica: Marca e Modelo obrigatórios, Cor recomendada; internos fora', fa('BRAND').obrigatorio && fa('MODEL').obrigatorio && fa('COLOR') && !fa('COLOR').obrigatorio && !fa('GTIN') && !fa('INTERNO_X') && ficha.gtin === BONE.barcode, ficha);
const prev = (await api('POST', `/mercado-livre/anuncios/${BONE.id}/previa`, { preco_modo: 'acrescimo', preco_acrescimo_pct: 10, categoria_id: 'MLB1234', tipo_anuncio: 'gold_special' }, A)).j;
check('prévia: preço +10% (54,89), comissão 12% + R$ 6 e quanto recebe', prev.preco === 54.89 && prev.comissao === 12.59 && prev.recebe === 42.3, prev);
const base = { titulo: 'Boné Aba Curva Preto', categoria_id: 'MLB1234', categoria_nome: 'Bonés', tipo_anuncio: 'gold_special', preco_modo: 'acrescimo', preco_acrescimo_pct: 10, estoque_margem: 2 };
const semMarca = await api('PUT', `/mercado-livre/anuncios/${BONE.id}`, { ...base, atributos: [{ id: 'MODEL', value_name: 'Aba Curva' }] }, A);
check('sem a Marca: o Mercado Livre recusa e a mensagem dele aparece', semMarca.s === 422 && /BRAND/.test(semMarca.j.erro), semMarca.j);
check('o que foi escolhido fica salvo (com o erro)', (await prod.query(`SELECT situacao, ultimo_erro FROM ml_anuncios WHERE product_id = $1`, [BONE.id])).rows[0].situacao === 'erro');
const pub = await api('PUT', `/mercado-livre/anuncios/${BONE.id}`, { ...base, atributos: [{ id: 'BRAND', value_name: 'GiroCaps' }, { id: 'MODEL', value_name: 'Aba Curva' }, { id: 'COLOR', value_id: '52049' }] }, A);
check('publicado: ativo, com o código do anúncio', pub.s === 200 && pub.j.anuncio.situacao === 'ativo' && /^MLB\d+$/.test(pub.j.anuncio.item_id), pub.j);
const ITEM = pub.j.anuncio.item_id;
let it = await itemSim(ITEM);
check('no Mercado Livre: preço com acréscimo, estoque menos a margem (10 - 2)', it.price === 54.89 && it.available_quantity === 8 && it.listing_type_id === 'gold_special', it);
check('fotos do GiroStock, código de barras, SKU e medidas da embalagem', /\/api\/loja\/v1\/imagens\//.test(it.pictures[0].source) && it.attributes.some((a) => a.id === 'GTIN' && a.value_name === BONE.barcode)
  && it.attributes.some((a) => a.id === 'SELLER_PACKAGE_WEIGHT' && a.value_name === '200 g') && it.attributes.some((a) => a.id === 'SELLER_SKU'), it.attributes);
check('descrição enviada', /algodão/.test(it.descricao || ''));

console.log('\n# 5. Sincronização');
await api('POST', `/products/${BONE.id}/stock-adjustment`, { location_id: L.Lanchonete, novo_saldo: 6, motivo: 'e2e ml' }, A);
check('estoque mudou no GiroStock: vai sozinho para o anúncio (6 - 2 = 4)', !!(await ate(async () => (await itemSim(ITEM)).available_quantity === 4)));
await api('PUT', `/products/${BONE.id}`, { preco_venda: 59.9 }, A);
check('preço do produto mudou: anúncio acompanha (+10% = 65,89)', !!(await ate(async () => (await itemSim(ITEM)).price === 65.89)));
await api('POST', `/products/${BONE.id}/stock-adjustment`, { location_id: L.Lanchonete, novo_saldo: 2, motivo: 'e2e ml' }, A);
check('acabou (2 - margem 2 = 0): o Mercado Livre pausa e o GiroStock mostra', !!(await ate(async () => { const a = (await api('GET', '/mercado-livre/anuncios?filtro=anunciados', null, A)).j.produtos.find((p) => p.id === BONE.id).anuncio; return a.situacao === 'pausado' && a.sub_situacao === 'out_of_stock'; })));
await api('POST', `/products/${BONE.id}/stock-adjustment`, { location_id: L.Lanchonete, novo_saldo: 9, motivo: 'e2e ml' }, A);
check('voltou o estoque: anúncio volta a ficar ativo', !!(await ate(async () => (await api('GET', '/mercado-livre/anuncios?filtro=anunciados', null, A)).j.produtos.find((p) => p.id === BONE.id).anuncio.situacao === 'ativo')));
check('sincronizar agora (botão)', ((r) => r.s === 200 && typeof r.j.enviados === 'number')(await api('POST', '/mercado-livre/sincronizar', {}, A)));

console.log('\n# 6. Pausar, moderação e encerramento');
check('pausar pelo GiroStock', (await api('POST', `/mercado-livre/anuncios/${BONE.id}/pausar`, {}, A)).s === 200 && (await itemSim(ITEM)).status === 'paused');
await api('POST', `/products/${BONE.id}/stock-adjustment`, { location_id: L.Lanchonete, novo_saldo: 12, motivo: 'e2e ml' }, A);
await ate(async () => (await itemSim(ITEM)).available_quantity === 10);
check('pausado pela loja: a sincronização não reativa (mesmo com estoque)', (await itemSim(ITEM)).status === 'paused' && (await itemSim(ITEM)).available_quantity === 10);
check('reativar', (await api('POST', `/mercado-livre/anuncios/${BONE.id}/reativar`, {}, A)).s === 200 && (await itemSim(ITEM)).status === 'active');
await sim('POST', `/_sim/itens/${ITEM}/moderar`);
check('Mercado Livre colocou em revisão: aparece no GiroStock', !!(await ate(async () => (await api('GET', '/mercado-livre/anuncios?filtro=anunciados', null, A)).j.produtos.find((p) => p.id === BONE.id).anuncio.situacao === 'em_revisao')));
check('anúncio publicado não pode ser descartado -> 409', (await api('DELETE', `/mercado-livre/anuncios/${BONE.id}`, null, A)).s === 409);
await sim('POST', `/_sim/itens/${ITEM}/encerrar`);
check('encerrado no Mercado Livre: aparece como encerrado', !!(await ate(async () => (await api('GET', '/mercado-livre/anuncios?filtro=anunciados', null, A)).j.produtos.find((p) => p.id === BONE.id).anuncio.situacao === 'encerrado')));
check('encerrado: pode tirar do GiroStock', (await api('DELETE', `/mercado-livre/anuncios/${BONE.id}`, null, A)).s === 204);

console.log('\n# 7. Vendas do Mercado Livre: pedido, NF-e com intermediador, XML, etiqueta, envio e tarifa');
// nota fiscal do estabelecimento (simulador do motor) e NF-e ligada na loja
await api('PATCH', `/master/empresas/${E}`, { recursos: { loja_virtual: true, mercado_livre: true, nota_fiscal: true } }, MAS);
const fs = await import('node:fs');
const os = await import('node:os');
const tmpV = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ml-'));
spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${tmpV}/k.pem`, '-out', `${tmpV}/c.pem`, '-days', '365', '-subj', '/C=BR/O=ICP-Brasil/CN=JA CONVENIENCIA LTDA:11222333000181']);
spawnSync('openssl', ['pkcs12', '-export', '-inkey', `${tmpV}/k.pem`, '-in', `${tmpV}/c.pem`, '-out', `${tmpV}/t.pfx`, '-passout', 'pass:1234', '-certpbe', 'PBE-SHA1-3DES', '-keypbe', 'PBE-SHA1-3DES', '-macalg', 'sha1']);
await api('PUT', `/fiscal/lojas/${L.Lanchonete}`, { cnpj: '11.222.333/0001-81', ie: '9012345678', razao_social: 'JA CONVENIENCIA LTDA', nome_fantasia: 'Lanchonete JA', logradouro: 'Rua Enette Dubard', numero: '229', bairro: 'Tatuquara', cod_municipio: '4106902', municipio: 'Curitiba', uf: 'PR', cep: '81470-075', telefone: '(41) 99520-9684', ambiente: 'homologacao', modo_pdv: 'perguntar' }, A);
await api('POST', `/fiscal/lojas/${L.Lanchonete}/certificado`, { pfx_b64: fs.readFileSync(`${tmpV}/t.pfx`).toString('base64'), senha: '1234' }, A);
await api('POST', '/fiscal/perfis', { nome: 'Mercadoria (padrão)', cfop: '5102', csosn: '102', padrao: true }, A);
check('NF-e ligada na loja (vale para as vendas do Mercado Livre)', (await api('PUT', '/loja-virtual/envio', { nfe: true }, A)).s === 200);
const BONE2 = await novo('Boné Trucker Azul', catRoupa, 10);
await api('PUT', `/loja-virtual/produtos/${BONE2.id}`, { publicado: true, imagens: [foto.id], descricao: 'Boné trucker azul com tela, regulagem atrás.', peso_kg: 0.2, altura_cm: 12, largura_cm: 20, comprimento_cm: 25 }, A);
await prod.query(`UPDATE products SET ncm = '65050090' WHERE id = $1`, [BONE2.id]);
const pub2 = await api('PUT', `/mercado-livre/anuncios/${BONE2.id}`, { titulo: 'Boné Trucker Azul', categoria_id: 'MLB1234', tipo_anuncio: 'gold_special', preco_modo: 'acrescimo', preco_acrescimo_pct: 0, estoque_margem: 0, atributos: [{ id: 'BRAND', value_name: 'GiroCaps' }, { id: 'MODEL', value_name: 'Trucker' }] }, A);
const ITEM2 = pub2.j.anuncio.item_id;
const venda1 = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 2 })).j;
const aviso = await req('POST', `${B}/api/webhooks/mercadolivre`, { topic: 'orders_v2', resource: `/orders/${venda1.id}`, user_id: 900001, application_id: 1 });
check('aviso do Mercado Livre recebido (responde na hora)', aviso.s === 200);
const lpv = async () => (await api('GET', '/loja-virtual/pedidos?canal=mercado_livre&situacao=todos', null, A)).j.pedidos;
const ped1 = await ate(async () => (await lpv()).find((x) => x.ml && x.ml.pedido === String(venda1.id)));
check('a venda entra em Pedidos do site, canal Mercado Livre, pronta para separar', ped1 && ped1.canal === 'mercado_livre' && ped1.situacao === 'a_preparar' && ped1.cliente_nome === 'Marina Compradora' && ped1.total === 99.8, ped1);
check('tarifa do Mercado Livre e quanto a loja recebe (99,80 - 2 x 11,99)', ped1 && ped1.ml.tarifa === 23.98 && ped1.ml.recebe === 75.82, ped1 && ped1.ml);
await req('POST', `${B}/api/webhooks/mercadolivre`, { topic: 'orders_v2', resource: `/orders/${venda1.id}`, user_id: 900001 });
await esperar(2500);
check('o mesmo aviso de novo (e a varredura) não duplicam a venda', (await lpv()).filter((x) => x.ml.pedido === String(venda1.id)).length === 1);
check('aviso de conta desconhecida é ignorado', (await req('POST', `${B}/api/webhooks/mercadolivre`, { topic: 'orders_v2', resource: '/orders/1', user_id: 123 })).s === 200);
const PV = ped1.id;
check('cancelar venda do Mercado Livre pelo GiroStock -> 409 (cancela-se no Mercado Livre)', (await api('POST', `/loja-virtual/pedidos/${PV}/cancelar`, { motivo: 'teste' }, A)).s === 409);
check('etiqueta do Melhor Envio não vale para o Mercado Livre -> 409', (await api('POST', `/loja-virtual/pedidos/${PV}/etiqueta`, {}, A)).s === 409);
const semNota = await fetch(`${B}/api/loja-virtual/pedidos/${PV}/etiqueta-ml`, { headers: { authorization: `Bearer ${A}` } });
check('etiqueta do Mercado Envios antes da NF-e -> explica que precisa da nota', semNota.status === 422 && /NF-e/.test((await semNota.json()).erro));
await api('POST', `/loja-virtual/pedidos/${PV}/avancar`, { para: 'em_preparo' }, A);
const embV = await api('POST', `/loja-virtual/pedidos/${PV}/avancar`, { para: 'pronto' }, A);
check('embalado: NF-e autorizada e XML enviado ao Mercado Livre', embV.s === 200 && embV.j.nfe && embV.j.nfe.nota && embV.j.nfe.nota.situacao === 'autorizada' && embV.j.ml.nota_enviada_em, embV.j.nfe || embV.j);
const xmlV = (await prod.query(`SELECT xml FROM notas_fiscais WHERE order_id = $1 AND modelo = 55`, [PV])).rows[0].xml;
const tagV = (t) => (xmlV.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1];
check('nota de venda em marketplace: intermediador Mercado Livre (indIntermed 1 + CNPJ)', tagV('indIntermed') === '1' && /<infIntermed><CNPJ>03007331000141<\/CNPJ><idCadIntTran>LOJA_TESTE_GIRO<\/idCadIntTran>/.test(xmlV), xmlV.slice(xmlV.indexOf('<infIntermed'), xmlV.indexOf('<infIntermed') + 160));
check('destinatário do Mercado Envios: CPF do faturamento, cidade (IBGE) e outro estado (6108)', tagV('CPF') === '52998224725' && xmlV.includes('<cMun>3304557</cMun>') && tagV('CFOP') === '6108' && tagV('vNF') === '99.80');
const notaSim = (await sim('GET', '/_sim/notas')).j.find((x) => x.id === String(venda1.id));
check('o Mercado Livre recebeu o XML autorizado', notaSim && /<protNFe/.test(notaSim.xml) && notaSim.xml.includes(embV.j.nfe.nota.chave));
const etq = await fetch(`${B}/api/loja-virtual/pedidos/${PV}/etiqueta-ml`, { headers: { authorization: `Bearer ${A}` } });
check('etiqueta do Mercado Envios em PDF', etq.status === 200 && /pdf/.test(etq.headers.get('content-type') || '') && (await etq.text()).startsWith('%PDF'));
await sim('POST', `/_sim/envios/${venda1.shipping.id}/enviar`);
const env = await ate(async () => { const x = (await lpv()).find((p) => p.id === PV); return x.situacao === 'enviado' ? x : null; });
check('Mercado Livre despachou: pedido vira "Enviado" com o rastreio e vira venda', env && env.rastreio && env.rastreio.transportadora === 'Mercado Envios' && /^BR\d+ML$/.test(env.rastreio.codigo) && env.venda_numero, env);
const pagV = (await prod.query(`SELECT sp.forma::text AS forma, sp.valor, sp.taxa_valor FROM sale_payments sp JOIN orders o ON o.sale_id = sp.sale_id WHERE o.id = $1`, [PV])).rows[0];
check('na venda: pago online, com a tarifa do Mercado Livre como taxa (líquido nos relatórios)', pagV && pagV.forma === 'online' && Number(pagV.valor) === 99.8 && Number(pagV.taxa_valor) === 23.98, pagV);
check('a NF-e fica ligada à venda', !!(await prod.query(`SELECT 1 FROM notas_fiscais n JOIN orders o ON o.sale_id = n.sale_id WHERE o.id = $1`, [PV])).rows.length);
await sim('POST', `/_sim/envios/${venda1.shipping.id}/entregar`);
check('entregue pelo Mercado Livre: pedido "Entregue"', !!(await ate(async () => (await lpv()).find((p) => p.id === PV).situacao === 'entregue')));
// venda que chega so pela varredura e depois e cancelada no Mercado Livre
const venda2 = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 1 })).j;
const ped2 = await ate(async () => (await lpv()).find((x) => x.ml.pedido === String(venda2.id)));
check('sem aviso: a varredura também traz a venda', !!ped2);
await sim('POST', `/_sim/vendas/${venda2.id}/cancelar`);
check('cancelada no Mercado Livre: cancelada no GiroStock (libera o estoque)', !!(await ate(async () => (await lpv()).find((x) => x.id === ped2.id).situacao === 'cancelado')));
check('auditoria da venda recebida', (await prod.query(`SELECT 1 FROM audit_logs WHERE acao = 'ml_venda_recebida'`)).rows.length >= 2);

console.log('\n# 7b. Faturamento por canal, empresa sem PDV (só Loja virtual + Mercado Livre + Nota fiscal)');
check('Nota fiscal liga sem o PDV', (await api('PATCH', `/master/empresas/${E}`, { recursos: { pdv: false, lanchonete: false, pedidos: false, nota_fiscal: true, loja_virtual: true, mercado_livre: true } }, MAS)).s === 200);
const A2 = (await api('POST', '/auth/login', { email: 'admin@girostock.local', senha: 'admin123' })).j.token;
const me2 = (await api('GET', '/auth/me', null, A2)).j;
const mods2 = (me2.user || me2).modulos || {};
check('módulos efetivos: sem PDV, com Nota fiscal, Loja virtual e Mercado Livre', !mods2.pdv && mods2.nota_fiscal && mods2.loja_virtual && mods2.mercado_livre, mods2);
const fat0 = await api('GET', '/loja-virtual/faturamento', null, A2);
check('regras por canal: site e Mercado Livre, padrão "embalado"', fat0.s === 200 && fat0.j.nfe_ligada && fat0.j.canais.map((c) => `${c.chave}:${c.quando}`).join() === 'loja_virtual:embalado,mercado_livre:embalado', fat0.j);
check('Mercado Livre não aceita faturar na entrega (a etiqueta precisa da nota)', (await api('PUT', '/loja-virtual/faturamento/mercado_livre', { quando: 'entregue' }, A2)).s === 400);
check('canal desconhecido -> 404', (await api('PUT', '/loja-virtual/faturamento/shopee', { quando: 'ao_entrar' }, A2)).s === 404);
check('site: faturar ao entregar é aceito', ((r) => r.s === 200 && r.j.canais.find((c) => c.chave === 'loja_virtual').quando === 'entregue')(await api('PUT', '/loja-virtual/faturamento/loja_virtual', { quando: 'entregue' }, A2)));
check('Mercado Livre: faturar assim que a venda entrar', ((r) => r.s === 200 && r.j.canais.find((c) => c.chave === 'mercado_livre').quando === 'ao_entrar')(await api('PUT', '/loja-virtual/faturamento/mercado_livre', { quando: 'ao_entrar' }, A2)));
const venda3 = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 1 })).j;
await req('POST', `${B}/api/webhooks/mercadolivre`, { topic: 'orders_v2', resource: `/orders/${venda3.id}`, user_id: 900001 });
const ped3 = await ate(async () => { const x = (await lpv()).find((p) => p.ml.pedido === String(venda3.id)); return x && x.faturado && x.ml.nota_enviada_em ? x : null; });
check('venda entra já faturada: NF-e autorizada e XML no Mercado Livre, sem ninguém mexer', !!ped3 && ped3.situacao_nome === 'Faturado · A preparar', ped3 || (await lpv()).find((p) => p.ml.pedido === String(venda3.id)));
check('o Mercado Livre recebeu o XML da venda nova', !!(await sim('GET', '/_sim/notas')).j.find((x) => x.id === String(venda3.id)));
await sim('POST', `/_sim/envios/${venda3.shipping.id}/enviar`);
const ped3b = await ate(async () => { const x = (await lpv()).find((p) => p.id === (ped3 || {}).id); return x && x.situacao === 'enviado' ? x : null; });
check('Mercado Livre despachou: "A caminho" e vira venda (sem PDV, sem caixa)', ped3b && ped3b.situacao_nome === 'A caminho' && ped3b.venda_numero, ped3b);
await sim('POST', `/_sim/envios/${venda3.shipping.id}/entregar`);
const ped3c = await ate(async () => { const x = (await lpv()).find((p) => p.id === (ped3 || {}).id); return x && x.situacao === 'entregue' ? x : null; });
check('entregue no Mercado Livre: pedido "Entregue"', ped3c && ped3c.situacao_nome === 'Entregue', ped3c);
check('uma nota só para a venda', Number((await prod.query(`SELECT COUNT(*) FROM notas_fiscais WHERE order_id = $1 AND modelo = 55`, [(ped3 || {}).id])).rows[0].count) === 1);
check('"Só pelo botão": venda nova entra sem nota', (await api('PUT', '/loja-virtual/faturamento/mercado_livre', { quando: 'manual' }, A2)).s === 200);
const venda4 = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 1 })).j;
await req('POST', `${B}/api/webhooks/mercadolivre`, { topic: 'orders_v2', resource: `/orders/${venda4.id}`, user_id: 900001 });
const ped4 = await ate(async () => (await lpv()).find((p) => p.ml.pedido === String(venda4.id)));
await api('POST', `/loja-virtual/pedidos/${ped4.id}/avancar`, { para: 'em_preparo' }, A2);
const emb4 = await api('POST', `/loja-virtual/pedidos/${ped4.id}/avancar`, { para: 'pronto' }, A2);
check('manual: embalar não emite a nota', emb4.s === 200 && !emb4.j.faturado && !(emb4.j.nfe && emb4.j.nfe.nota), emb4.j.nfe);
const bot4 = await api('POST', `/loja-virtual/pedidos/${ped4.id}/nfe`, {}, A2);
check('manual: o botão "Emitir NF-e" fatura', bot4.s === 200 && ((await api('GET', `/loja-virtual/pedidos/${ped4.id}`, null, A2)).j.faturado === true), bot4.j);
check('auditoria da regra de faturamento', (await prod.query(`SELECT 1 FROM audit_logs WHERE acao = 'faturamento_canal'`)).rows.length >= 3);
await api('PATCH', `/master/empresas/${E}`, { recursos: { pdv: null, lanchonete: null, pedidos: null } }, MAS);

console.log('\n# 7c. Faturar e gerar etiquetas em lote (site + Mercado Livre)');
const MESIM = process.env.ME_SIM_URL || 'http://localhost:4996';
const mesim = (m, r) => req(m, `${MESIM}${r}`);
check('conecta o Melhor Envio', (await api('PUT', '/loja-virtual/envio/conta', { token: `token-simulado-e2e-${crypto.randomUUID()}`, sandbox: true }, A)).s === 200);
check('remetente e serviços do Melhor Envio', (await api('PUT', '/loja-virtual/envio', { remetente: { nome: 'Loja Teste LTDA', telefone: '11999990000', email: 'contato@loja.com', documento: '11.222.333/0001-81', cep: '01310-100', logradouro: 'Av. Paulista', numero: '1000', bairro: 'Bela Vista', cidade: 'São Paulo', uf: 'SP' }, servicos: [1, 2, 3] }, A)).s === 200);
check('Mercado Livre: faturar ao embalar; depois das etiquetas -> Embalado', (await api('PUT', '/loja-virtual/faturamento/mercado_livre', { quando: 'embalado', apos_lote: 'embalado' }, A)).s === 200);
check('site: depois das etiquetas -> Enviado', (await api('PUT', '/loja-virtual/faturamento/loja_virtual', { apos_lote: 'enviado' }, A)).s === 200);
check('etapa inválida para o Mercado Livre (enviado vem do Mercado Livre) -> 400', (await api('PUT', '/loja-virtual/faturamento/mercado_livre', { apos_lote: 'enviado' }, A)).s === 400);
const vendaA = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 1 })).j;            // Mercado Envios
const vendaB = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 1, modo: 'me1' })).j; // por conta do vendedor
const vendaC = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 1, modo: 'full' })).j; // Full
for (const v of [vendaA, vendaB, vendaC]) await req('POST', `${B}/api/webhooks/mercadolivre`, { topic: 'orders_v2', resource: `/orders/${v.id}`, user_id: 900001 });
const pA = await ate(async () => (await lpv()).find((x) => x.ml.pedido === String(vendaA.id)));
const pB = await ate(async () => (await lpv()).find((x) => x.ml.pedido === String(vendaB.id)));
const pC = await ate(async () => (await lpv()).find((x) => x.ml.pedido === String(vendaC.id)));
check('venda sem Mercado Envios: envio pela loja', pB && pB.ml.mercado_envios === false && pA.ml.mercado_envios === true, { pA: pA && pA.ml, pB: pB && pB.ml });
check('venda sem Mercado Envios: etiqueta do Mercado Livre recusada com explicação', (await api('GET', `/loja-virtual/pedidos/${pB.id}/etiqueta-ml`, null, A)).s === 409);
// pedido do site enviado por transportadora (SEDEX), copiado de uma venda: o lote so le o pedido
const cols = (await prod.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'orders' AND column_name NOT IN ('id', 'numero', 'origem_externa_id', 'codigo_externo') AND column_name NOT LIKE 'ml\\_%'`)).rows.map((r) => r.column_name);
const SITE = (await prod.query(
  `INSERT INTO orders (numero, ${cols.join(', ')}) SELECT (SELECT MAX(numero) + 1 FROM orders WHERE tenant_id = $2), ${cols.map((c) => ({ origem: `'loja_virtual'`, frete_servico_id: '2', frete_servico_nome: `'Correios SEDEX'`, frete_custo: '21.5', pagamento_online: `'pix'`, status: `'em_preparo'` }[c] || c)).join(', ')}
   FROM orders WHERE id = $1 RETURNING id, numero`, [pA.id, E])).rows[0];
await prod.query(`INSERT INTO order_items (order_id, product_id, quantidade, preco_unitario, subtotal) SELECT $2, product_id, quantidade, preco_unitario, subtotal FROM order_items WHERE order_id = $1`, [pA.id, SITE.id]);
const canc = (await lpv()).find((x) => x.situacao === 'cancelado');
const IDS = [pA.id, pB.id, SITE.id, pC.id, canc.id];
const prv = await api('POST', '/loja-virtual/lotes/previa', { pedidos: IDS }, A);
const lp = (id) => prv.j.pedidos.find((x) => x.id === id);
check('prévia: Mercado Envios -> etiqueta do Mercado Livre, sem custo', prv.s === 200 && lp(pA.id).etiqueta === 'mercado_livre' && lp(pA.id).custo === 0 && lp(pA.id).nota === 'emitir', prv.j);
check('prévia: venda por conta do vendedor -> Melhor Envio, serviço mais barato cotado', lp(pB.id).etiqueta === 'melhor_envio' && lp(pB.id).custo > 0 && lp(pB.id).servico, lp(pB.id));
check('prévia: site -> Melhor Envio com o custo da cotação do pedido', lp(SITE.id).etiqueta === 'melhor_envio' && lp(SITE.id).custo === 21.5, lp(SITE.id));
check('prévia: Full e cancelado ficam de fora com o motivo', /Full/.test(lp(pC.id).problema) && /cancelado/.test(lp(canc.id).problema), [lp(pC.id), lp(canc.id)]);
check('prévia: total do Melhor Envio', prv.j.prontos === 3 && prv.j.total_melhor_envio === Math.round((21.5 + lp(pB.id).custo) * 100) / 100, prv.j);
check('gerar sem confirmar o valor -> 409', (await api('POST', '/loja-virtual/lotes', { pedidos: IDS }, A)).s === 409);
const cxL = await api('POST', '/users', { nome: 'Caixa Lote', email: `cx.lote.${Date.now()}@girostock.local`, senha: 'Senha123!', perfil: 'Caixa/Operador', location_id: L.Lanchonete }, A);
const TCXL = (await api('POST', '/auth/login', { email: cxL.j.email, senha: 'Senha123!' })).j.token;
check('perfil sem a Loja virtual não gera lote -> 403', (await api('POST', '/loja-virtual/lotes/previa', { pedidos: IDS }, TCXL)).s === 403);
check('mais de 50 pedidos -> 400', (await api('POST', '/loja-virtual/lotes/previa', { pedidos: Array.from({ length: 51 }, () => crypto.randomUUID()) }, A)).s === 400);
const meAntes = (await mesim('GET', '/_sim/envios')).j.length;
const ini = await api('POST', '/loja-virtual/lotes', { pedidos: IDS, valor_confirmado: prv.j.total_melhor_envio }, A);
check('gerar: começa em segundo plano', ini.s === 202 && ini.j.situacao === 'processando', ini.j);
check('outro lote ao mesmo tempo -> 409', (await api('POST', '/loja-virtual/lotes', { pedidos: IDS, valor_confirmado: prv.j.total_melhor_envio }, A)).s === 409);
const fim = await ate(async () => { const l = (await api('GET', `/loja-virtual/lotes/${ini.j.id}`, null, A)).j; return l.situacao !== 'processando' ? l : null; }, 90000);
const lr = (id) => fim.pedidos.find((x) => x.id === id);
check('lote pronto: 3 pedidos prontos, 2 de fora', fim && fim.situacao === 'pronto' && fim.prontos === 3 && fim.com_problema === 2, fim);
const pdfL = await fetch(`${B}/api/loja-virtual/lotes/${ini.j.id}/pdf`, { headers: { authorization: `Bearer ${A}` } });
const bufL = Buffer.from(await pdfL.arrayBuffer());
check('PDF único: etiqueta + DANFE de cada pedido (6 páginas ou mais)', pdfL.status === 200 && bufL.slice(0, 5).toString() === '%PDF-' && fim.paginas >= 6, { s: pdfL.status, paginas: fim.paginas });
const det = async (id) => (await api('GET', `/loja-virtual/pedidos/${id}`, null, A)).j;
const dA = await det(pA.id); const dB = await det(pB.id); const dS = await det(SITE.id);
check('Mercado Envios: nota autorizada, XML no Mercado Livre e pedido Embalado', dA.faturado && dA.ml.nota_enviada_em && dA.status === 'pronto', { st: dA.status, f: dA.faturado, ml: dA.ml });
check('venda por conta do vendedor: nota, etiqueta do Melhor Envio comprada e pedido Embalado', dB.faturado && dB.frete && dB.frete.etiqueta && dB.status === 'pronto', { st: dB.status, frete: dB.frete });
check('site: nota, etiqueta do Melhor Envio e pedido Enviado (etapa escolhida), com rastreio', dS.faturado && dS.status === 'saiu_entrega' && dS.rastreio && dS.rastreio.codigo, { st: dS.status, r: dS.rastreio });
check('Full e cancelado não mudaram', (await det(pC.id)).status === 'novo' && (await det(canc.id)).status === 'cancelado');
check('duas etiquetas compradas no Melhor Envio', (await mesim('GET', '/_sim/envios')).j.length === meAntes + 2);
// gerar de novo (reimprimir): nada e comprado nem emitido outra vez
const prv2 = (await api('POST', '/loja-virtual/lotes/previa', { pedidos: [pA.id, pB.id] }, A)).j;
check('reimprimir: etiqueta já comprada não cobra de novo', prv2.total_melhor_envio === 0 && prv2.pedidos.find((x) => x.id === pB.id).ja_tem_etiqueta && prv2.pedidos.find((x) => x.id === pA.id).nota === 'tem', prv2);
const ini2 = await api('POST', '/loja-virtual/lotes', { pedidos: [pA.id, pB.id], valor_confirmado: 0 }, A);
const fim2 = await ate(async () => { const l = (await api('GET', `/loja-virtual/lotes/${ini2.j.id}`, null, A)).j; return l.situacao !== 'processando' ? l : null; }, 60000);
check('reimprimir: PDF de novo, sem nova etiqueta nem nova nota', fim2 && fim2.prontos === 2 && (await mesim('GET', '/_sim/envios')).j.length === meAntes + 2
  && Number((await prod.query(`SELECT COUNT(*) FROM notas_fiscais WHERE order_id = ANY($1::uuid[]) AND modelo = 55`, [[pA.id, pB.id]])).rows[0].count) === 2, fim2);
check('lote de outra empresa/inexistente -> 404', (await api('GET', `/loja-virtual/lotes/${crypto.randomUUID()}`, null, A)).s === 404);
check('auditoria do lote e das etiquetas', (await prod.query(`SELECT 1 FROM audit_logs WHERE acao = 'lote_etiquetas'`)).rows.length === 2);

console.log('\n# 7d. Rastreio para o Mercado Livre (venda enviada pela loja)');
const avisos = async (envio) => (await sim('GET', '/_sim/avisos-envio')).j.filter((a) => a.envio === envio);
const envB = vendaB.shipping.id;
check('antes de enviar: nada vai para o Mercado Livre', (await avisos(envB)).length === 0 && dB.ml.rastreio_ml && dB.ml.rastreio_ml.recebe === true && !dB.ml.rastreio_ml.informado, dB.ml.rastreio_ml);
const envia = await api('POST', `/loja-virtual/pedidos/${pB.id}/avancar`, { para: 'saiu_entrega' }, A);
const codB = envia.j.rastreio && envia.j.rastreio.codigo;
check('enviar: transportadora e rastreio vêm da etiqueta do Melhor Envio', envia.s === 200 && envia.j.status === 'saiu_entrega' && envia.j.rastreio && envia.j.rastreio.transportadora, envia.j.rastreio);
const av1 = await ate(async () => { const a = await avisos(envB); return a.length ? a : null; });
check('Mercado Livre avisado: "a caminho" (me1, notificação V2, service_id 11)', av1 && av1[0].via === 'seller_notifications' && av1[0].status === 'shipped' && av1[0].substatus === null
  && (codB ? av1[0].tracking_number === codB && /^https:\/\//.test(av1[0].tracking_url) : !av1[0].tracking_number), { av1, codB });
if (!codB) { // Jadlog: o codigo so sai na postagem -> vai depois
  const meIdB = (await prod.query(`SELECT me_envio_id FROM orders WHERE id = $1`, [pB.id])).rows[0].me_envio_id;
  await mesim('POST', `/_sim/envios/${meIdB}/postar`);
  check('codigo da postagem vai depois para o Mercado Livre', !!(await ate(async () => (await avisos(envB)).find((a) => a.tracking_number))));
}
const ml1 = await ate(async () => { const d = await det(pB.id); return d.ml.rastreio_ml.informado ? d : null; });
check('pedido mostra "Mercado Livre avisado: a caminho"', ml1 && ml1.ml.rastreio_ml.informado === 'a caminho' && !ml1.ml.rastreio_ml.pendente && !ml1.ml.rastreio_ml.erro, ml1 && ml1.ml.rastreio_ml);
await esperar(5000); // varreduras rodando: nao repete o que ja foi
check('não repete o aviso (varredura a cada 2 s)', (await avisos(envB)).filter((a) => a.status === 'shipped').length === (codB ? 1 : 2), await avisos(envB));
const corr = await api('PUT', `/loja-virtual/pedidos/${pB.id}/rastreio`, { transportadora: 'Correios', rastreio_codigo: 'QB123456789BR', rastreio_url: 'https://rastreamento.correios.com.br/app/index.php?objetos=QB123456789BR' }, A);
check('rastreio corrigido: o código novo vai para o Mercado Livre', corr.s === 200 && !!(await ate(async () => (await avisos(envB)).find((a) => a.tracking_number === 'QB123456789BR' && a.status === 'shipped' && /correios/.test(a.tracking_url)))));
await esperar(5000); // varredura do Melhor Envio rodando (a cada 2 s)
const dCorr = await det(pB.id);
check('rastreio corrigido fica: a varredura do Melhor Envio não volta para o código da etiqueta', dCorr.rastreio.codigo === 'QB123456789BR' && dCorr.rastreio.transportadora === 'Correios' && /correios/.test(dCorr.rastreio.url), dCorr.rastreio);
// entregue pela transportadora, com o Mercado Livre fora do ar na hora
await req('POST', `${SIM}/_sim/falhar-aviso`, { vezes: 1 });
const meB = (await prod.query(`SELECT me_envio_id FROM orders WHERE id = $1`, [pB.id])).rows[0].me_envio_id;
await mesim('POST', `/_sim/envios/${meB}/entregar`);
const dErro = await ate(async () => { const d = await det(pB.id); return d.status === 'finalizado' && d.ml.rastreio_ml.erro ? d : null; }, 20000);
check('Mercado Livre fora do ar: o erro fica no pedido e o botão aparece', dErro && /503/.test(dErro.ml.rastreio_ml.erro) && dErro.ml.rastreio_ml.pendente && !dErro.ml.rastreio_ml.desistiu, dErro && dErro.ml.rastreio_ml);
check('perfil sem a Loja virtual não informa -> 403', (await api('POST', `/loja-virtual/pedidos/${pB.id}/rastreio-ml`, {}, TCXL)).s === 403);
const man = await api('POST', `/loja-virtual/pedidos/${pB.id}/rastreio-ml`, {}, A);
check('"Informar rastreio ao Mercado Livre": "entregue" aceito', man.s === 200 && man.j.ml.rastreio_ml.informado === 'entregue' && !man.j.ml.rastreio_ml.erro, man.j.ml && man.j.ml.rastreio_ml);
const avB = await avisos(envB);
check('ordem certa: "a caminho" antes de "entregue", um "entregue" só', avB[avB.length - 1].status === 'delivered' && avB.filter((a) => a.status === 'delivered').length === 1 && avB[0].status === 'shipped', avB);
check('"entregue" leva o rastreio corrigido, e o pedido continua com ele', avB[avB.length - 1].tracking_number === 'QB123456789BR' && (await det(pB.id)).rastreio.codigo === 'QB123456789BR', [avB[avB.length - 1], (await det(pB.id)).rastreio]);
check('informar de novo depois de entregue: nada muda', ((r) => r.s === 200)(await api('POST', `/loja-virtual/pedidos/${pB.id}/rastreio-ml`, {}, A)) && (await avisos(envB)).length === avB.length);
// envio personalizado (custom): PUT no envio, com o comprador
const vendaE = (await req('POST', `${SIM}/_sim/vendas`, { item_id: ITEM2, quantidade: 1, modo: 'custom' })).j;
await req('POST', `${B}/api/webhooks/mercadolivre`, { topic: 'orders_v2', resource: `/orders/${vendaE.id}`, user_id: 900001 });
const pE = await ate(async () => (await lpv()).find((x) => x.ml.pedido === String(vendaE.id)));
for (const para of ['em_preparo', 'pronto']) await api('POST', `/loja-virtual/pedidos/${pE.id}/avancar`, { para }, A);
const envE = await api('POST', `/loja-virtual/pedidos/${pE.id}/avancar`, { para: 'saiu_entrega', transportadora: 'Transportadora da loja', rastreio_codigo: 'TL000123', rastreio_url: 'https://rastreio.exemplo.com.br/TL000123' }, A);
const avE = await ate(async () => { const a = await avisos(vendaE.shipping.id); return a.length ? a : null; });
check('envio personalizado: "a caminho" com o rastreio e o comprador', envE.s === 200 && avE && avE[0].via === 'put' && avE[0].status === 'shipped' && avE[0].tracking_number === 'TL000123', { s: envE.s, j: envE.j && envE.j.erro, avE });
const finE = await api('POST', `/loja-virtual/pedidos/${pE.id}/avancar`, { para: 'finalizado' }, A);
check('envio personalizado: "entregue"', finE.s === 200 && !!(await ate(async () => (await avisos(vendaE.shipping.id)).find((a) => a.status === 'delivered'))), finE.j && finE.j.erro);
check('Mercado Envios não recebe aviso do GiroStock (o Mercado Livre cuida)', (await avisos(vendaA.shipping.id)).length === 0 && dA.ml.rastreio_ml === null);
check('auditoria do rastreio informado', (await prod.query(`SELECT COUNT(*) FROM audit_logs WHERE acao = 'ml_rastreio_informado'`)).rows[0].count >= 4
  && (await prod.query(`SELECT 1 FROM audit_logs WHERE acao = 'ml_rastreio_manual'`)).rows.length >= 1);

console.log('\n# 8. Token, permissões e desconectar');
await prod.query(`UPDATE ml_contas SET expira_em = now() WHERE tenant_id = $1`, [E]);
const antes = (await sim('GET', '/_sim/eventos')).j.filter((e) => e.tipo === 'token_renovado').length;
check('token vencendo: renova sozinho e segue funcionando', (await api('GET', `/mercado-livre/anuncios/${SEMFOTO.id}/preparar`, null, A)).s === 200 && (await sim('GET', '/_sim/eventos')).j.filter((e) => e.tipo === 'token_renovado').length === antes + 1
  && new Date((await prod.query(`SELECT expira_em FROM ml_contas WHERE tenant_id = $1`, [E])).rows[0].expira_em) > new Date(Date.now() + 3600e3));
const cx = await api('POST', '/users', { nome: 'Caixa ML', email: `cx.ml.${Date.now()}@girostock.local`, senha: 'Senha123!', perfil: 'Caixa/Operador', location_id: L.Lanchonete }, A);
const TCX = (await api('POST', '/auth/login', { email: cx.j.email, senha: 'Senha123!' })).j.token;
check('perfil sem a Loja virtual (Caixa) não acessa -> 403', (await api('GET', '/mercado-livre/anuncios', null, TCX)).s === 403);
check('trocar o estoque do Mercado Livre para outro estabelecimento', ((r) => r.s === 200 && r.j.conta.location_id === L.Distribuidora)(await api('PUT', '/mercado-livre/conta/estoque', { location_id: L.Distribuidora }, A)));
const aud = (await prod.query(`SELECT DISTINCT acao FROM audit_logs WHERE acao LIKE 'ml_%'`)).rows.map((r) => r.acao);
check('auditoria (conectar, publicar, pausar, regra de categoria)', ['ml_conectar', 'ml_anuncio_publicar', 'ml_anuncio_pausar', 'ml_categoria_regra'].every((a) => aud.includes(a)), aud);
check('desconectar', ((r) => r.s === 200 && r.j.conectado === false)(await api('DELETE', '/mercado-livre/conta', null, A)));
check('lote com a conta desconectada: a prévia já avisa', /conecte a conta do Mercado Livre/.test(((await api('POST', '/loja-virtual/lotes/previa', { pedidos: [pA.id] }, A)).j.pedidos || [{}])[0].problema || ''));

console.log(`\n${pass} ok, ${fail} falha(s)`);
await prod.end();
process.exit(fail ? 1 : 0);
