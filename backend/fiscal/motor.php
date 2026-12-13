<?php
/*
 * Motor fiscal do GiroStock (NFC-e, modelo 65) com a NFePHP (sped-nfe). Gratuito e sem intermediario: fala direto com a
 * SEFAZ do estado (Parana: SEFA-PR). Chamado pelo backend Node (services/fiscal.js): recebe um JSON na entrada padrao e
 * devolve um JSON na saida padrao.
 *
 * Acoes:
 *   emitir      monta, assina (com QR Code) e envia a NFC-e; sem conexao com a SEFAZ, emite em contingencia offline
 *   transmitir  envia depois uma NFC-e emitida em contingencia (xml assinado)
 *   cancelar    evento de cancelamento (chave, protocolo, justificativa de 15+ letras)
 *   status      consulta se o servico da SEFAZ esta no ar
 *   certificado le o certificado A1 (.pfx + senha): titular, CNPJ e validade (nao precisa do resto da configuracao)
 *   venda55     NF-e (modelo 55) de venda de um pedido da loja online enviado por transportadora
 *   devolucao   NF-e (modelo 55) de entrada, finalidade 4, devolvendo os itens de uma nota autorizada (xml_original)
 *   danfe       PDF do DANFE (NF-e) a partir do XML autorizado
 *
 * Ambiente: config.tpAmb 2 = homologacao (notas de TESTE, sem valor fiscal), 1 = producao.
 * FISCAL_SIMULADOR=1 (ou entrada.simulador): monta, assina e valida a nota de verdade, mas nao envia (resposta simulada).
 */
error_reporting(E_ALL & ~E_DEPRECATED & ~E_USER_DEPRECATED);
ini_set('display_errors', '0');
require __DIR__ . '/vendor/autoload.php';

use NFePHP\Common\Certificate;
use NFePHP\NFe\Common\Standardize;
use NFePHP\NFe\Complements;
use NFePHP\NFe\Make;
use NFePHP\NFe\Tools;

function responder(array $r): void
{
    echo json_encode($r, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit(0);
}

function num($v, int $casas = 2): string
{
    return number_format((float) $v, $casas, '.', '');
}

function textoNota($t, int $max): string
{
    $t = preg_replace('/\s+/', ' ', trim((string) $t));
    return mb_substr($t, 0, $max, 'UTF-8');
}

const HOMOLOG_ITEM = 'NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';
const HOMOLOG_DEST = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';

// Certificado A1 autoassinado (1 por CNPJ, guardado na pasta temporaria): serve para montar e assinar a nota de teste.
// Nao vale na SEFAZ (e o modo teste nunca envia nada para la).
function certificadoTeste(string $cnpj): array
{
    $cnpj = preg_replace('/\D/', '', $cnpj) ?: '00000000000000';
    $arq = rtrim(sys_get_temp_dir(), '/') . '/girostock-cert-teste-' . $cnpj . '.pfx';
    $senha = 'teste';
    if (is_file($arq) && filemtime($arq) > time() - 86400 * 30) return [file_get_contents($arq), $senha];
    $chave = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
    $csr = openssl_csr_new(['commonName' => 'EMPRESA TESTE GIROSTOCK:' . $cnpj, 'countryName' => 'BR', 'organizationName' => 'ICP-Brasil'], $chave, ['digest_alg' => 'sha256']);
    $crt = openssl_csr_sign($csr, null, $chave, 365, ['digest_alg' => 'sha256']);
    $pfx = '';
    if (!openssl_pkcs12_export($crt, $pfx, $chave, $senha)) throw new RuntimeException('não foi possível gerar o certificado de teste');
    @file_put_contents($arq, $pfx);
    return [$pfx, $senha];
}

function ferramentas(array $c): Tools
{
    $cfg = [
        'atualizacao' => date('Y-m-d H:i:s'),
        'tpAmb' => (int) $c['tpAmb'],
        'razaosocial' => $c['razao'],
        'siglaUF' => $c['uf'],
        'cnpj' => $c['cnpj'],
        'schemes' => 'PL_010_V1.30',
        'versao' => '4.00',
        'tokenIBPT' => '',
        'CSC' => $c['csc'] ?? '',
        'CSCid' => $c['cscId'] ?? '',
    ];
    // pacote de schemas instalado (o mais novo PL_*) quando o configurado nao existir
    $dir = __DIR__ . '/vendor/nfephp-org/sped-nfe/schemes';
    if (!is_dir($dir . '/' . $cfg['schemes'])) {
        $pls = glob($dir . '/PL_*', GLOB_ONLYDIR) ?: [];
        sort($pls);
        if ($pls) $cfg['schemes'] = basename(end($pls));
    }
    // Modo teste do GiroStock: nunca usa o certificado do cliente; usa um autoassinado gerado aqui (so monta/assina, nao envia).
    if (!empty($c['certificado_teste'])) {
        [$pfx, $senha] = certificadoTeste((string) $c['cnpj']);
        $cert = Certificate::readPfx($pfx, $senha);
    } else {
        $cert = Certificate::readPfx(base64_decode($c['pfx_b64']), $c['senha']);
    }
    $tools = new Tools(json_encode($cfg), $cert);
    $tools->model((string) ($c['modelo'] ?? '65'));
    return $tools;
}

// Monta e assina a NFC-e. Devolve [xmlAssinado, chave].
function montar(Tools $tools, array $c, array $n): array
{
    $hom = (int) $c['tpAmb'] === 2;
    $mk = new Make();
    $inf = new stdClass();
    $inf->versao = '4.00';
    $inf->Id = null;
    $inf->pk_nItem = null;
    $mk->taginfNFe($inf);

    $ide = new stdClass();
    $ide->cUF = (int) $c['cUF'];
    $ide->cNF = str_pad((string) $n['cNF'], 8, '0', STR_PAD_LEFT);
    $ide->natOp = 'VENDA';
    $ide->mod = 65;
    $ide->serie = (int) $n['serie'];
    $ide->nNF = (int) $n['numero'];
    $ide->dhEmi = $n['dhEmi'];
    $ide->dhSaiEnt = null;
    $ide->tpNF = 1;
    $ide->idDest = 1;
    $ide->cMunFG = $c['endereco']['cMun'];
    $ide->tpImp = 4;
    $ide->tpEmis = (int) ($n['tpEmis'] ?? 1);
    $ide->cDV = 0;
    $ide->tpAmb = (int) $c['tpAmb'];
    $ide->finNFe = 1;
    $ide->indFinal = 1;
    $ide->indPres = (int) ($n['indPres'] ?? 1);
    $ide->indIntermed = null;
    $ide->procEmi = 0;
    $ide->verProc = 'GiroStock 1.0';
    if ($ide->tpEmis === 9) {
        $ide->dhCont = $n['dhCont'];
        $ide->xJust = textoNota($n['xJust'] ?? 'Sem comunicacao com a SEFAZ no momento da venda', 256);
    }
    $mk->tagide($ide);

    $em = new stdClass();
    $em->xNome = textoNota($c['razao'], 60);
    $em->xFant = textoNota($c['fantasia'] ?: $c['razao'], 60);
    $em->IE = preg_replace('/\D/', '', $c['ie']);
    $em->CRT = (int) $c['crt'];
    $em->CNPJ = $c['cnpj'];
    $mk->tagemit($em);
    $e = $c['endereco'];
    $end = new stdClass();
    $end->xLgr = textoNota($e['xLgr'], 60);
    $end->nro = textoNota($e['nro'], 60);
    $end->xCpl = !empty($e['xCpl']) ? textoNota($e['xCpl'], 60) : null;
    $end->xBairro = textoNota($e['xBairro'], 60);
    $end->cMun = $e['cMun'];
    $end->xMun = textoNota($e['xMun'], 60);
    $end->UF = $c['uf'];
    $end->CEP = preg_replace('/\D/', '', $e['CEP']);
    $end->cPais = '1058';
    $end->xPais = 'BRASIL';
    $end->fone = !empty($e['fone']) ? preg_replace('/\D/', '', $e['fone']) : null;
    $mk->tagenderEmit($end);

    if (!empty($n['cpf']) || !empty($n['cnpj'])) {
        $d = new stdClass();
        $d->xNome = $hom ? HOMOLOG_DEST : (!empty($n['nome']) ? textoNota($n['nome'], 60) : null);
        if (!empty($n['cpf'])) $d->CPF = preg_replace('/\D/', '', $n['cpf']);
        else $d->CNPJ = preg_replace('/\D/', '', $n['cnpj']);
        $d->indIEDest = 9;
        $mk->tagdest($d);
    }

    foreach ($n['itens'] as $i => $it) {
        $item = $i + 1;
        $p = new stdClass();
        $p->item = $item;
        $p->cProd = textoNota($it['codigo'], 60);
        $ean = preg_replace('/\D/', '', (string) ($it['ean'] ?? ''));
        $p->cEAN = (strlen($ean) >= 8 && $ean[0] !== '2') ? $ean : 'SEM GTIN';   // EAN interno (prefixo 2) nao e GTIN
        $p->cEANTrib = $p->cEAN;
        $p->xProd = ($hom && $item === 1) ? HOMOLOG_ITEM : textoNota($it['nome'], 120);
        $p->NCM = preg_replace('/\D/', '', $it['ncm']);
        $p->CFOP = $it['cfop'];
        $p->uCom = textoNota($it['unidade'], 6);
        $p->qCom = num($it['qtd'], 4);
        $p->vUnCom = num($it['valor_unit'], 10);
        $p->vProd = num($it['total']);
        $p->uTrib = $p->uCom;
        $p->qTrib = $p->qCom;
        $p->vUnTrib = $p->vUnCom;
        $p->vDesc = (float) ($it['desconto'] ?? 0) > 0 ? num($it['desconto']) : null;
        $p->vOutro = (float) ($it['outros'] ?? 0) > 0 ? num($it['outros']) : null;
        $p->vFrete = null;
        $p->vSeg = null;
        $p->indTot = 1;
        $mk->tagprod($p);
        if (!empty($it['cest'])) {
            $ce = new stdClass();
            $ce->item = $item;
            $ce->CEST = preg_replace('/\D/', '', $it['cest']);
            $mk->tagCEST($ce);
        }
        $imp = new stdClass();
        $imp->item = $item;
        $imp->vTotTrib = null;
        $mk->tagimposto($imp);
        $ic = new stdClass();
        $ic->item = $item;
        $ic->orig = (int) ($it['orig'] ?? 0);
        $ic->CSOSN = $it['csosn'];
        $mk->tagICMSSN($ic);
        // Simples Nacional: PIS e COFINS recolhidos no DAS (CST 49/99 com valores zerados)
        $pis = new stdClass();
        $pis->item = $item;
        $pis->CST = $it['cst_pis'] ?? '49';
        $pis->vBC = '0.00';
        $pis->pPIS = '0.0000';
        $pis->vPIS = '0.00';
        $mk->tagPIS($pis);
        $cof = new stdClass();
        $cof->item = $item;
        $cof->CST = $it['cst_cofins'] ?? '49';
        $cof->vBC = '0.00';
        $cof->pCOFINS = '0.0000';
        $cof->vCOFINS = '0.00';
        $mk->tagCOFINS($cof);
    }

    $tr = new stdClass();
    $tr->modFrete = 9;
    $mk->tagtransp($tr);

    $pag = new stdClass();
    $pag->vTroco = (float) ($n['troco'] ?? 0) > 0 ? num($n['troco']) : null;
    $mk->tagpag($pag);
    foreach ($n['pagamentos'] as $pg) {
        $dp = new stdClass();
        $dp->indPag = 0;
        $dp->tPag = $pg['tPag'];
        $dp->xPag = !empty($pg['xPag']) ? textoNota($pg['xPag'], 60) : null;
        $dp->vPag = num($pg['valor']);
        if (in_array($pg['tPag'], ['03', '04', '17'], true)) {
            $dp->tpIntegra = 2;   // maquininha nao integrada ao sistema
        }
        $mk->tagdetPag($dp);
    }

    if (!empty($n['infCpl'])) {
        $ad = new stdClass();
        $ad->infAdFisco = null;
        $ad->infCpl = textoNota($n['infCpl'], 2000);
        $mk->taginfAdic($ad);
    }
    if (!empty($c['respTec']['CNPJ'])) {
        $rt = new stdClass();
        $rt->CNPJ = $c['respTec']['CNPJ'];
        $rt->xContato = textoNota($c['respTec']['xContato'] ?? 'Suporte', 60);
        $rt->email = $c['respTec']['email'] ?? 'suporte@calutec.com.br';
        $rt->fone = preg_replace('/\D/', '', $c['respTec']['fone'] ?? '');
        $mk->taginfRespTec($rt);
    }

    try {
        $xml = $mk->getXML();
    } catch (\Throwable $t) {
        $erros = $mk->getErrors();
        throw new RuntimeException('dados da nota incompletos: ' . ($erros ? implode('; ', $erros) : $t->getMessage()));
    }
    $chave = $mk->getChave();
    $assinado = $tools->signNFe($xml);   // inclui o QR Code (NFC-e) e valida contra o XSD oficial
    return [$assinado, $chave];
}

function suplementos(string $xml): array
{
    $dom = new DOMDocument();
    $dom->loadXML($xml);
    $q = $dom->getElementsByTagName('qrCode')->item(0);
    $u = $dom->getElementsByTagName('urlChave')->item(0);
    return [$q ? trim($q->nodeValue) : null, $u ? trim($u->nodeValue) : null];
}

// Envia uma nota assinada (sincrono; se a SEFAZ responder "lote em processamento", consulta o recibo) e devolve a resposta
// no formato do motor. $extra vai junto na resposta (qrcode/url da NFC-e).
function enviar(Tools $tools, array $c, string $xml, string $chave, bool $simulador, ?string $simular, array $extra = []): array
{
    try {
        if ($simulador) {
            if ($simular === 'sem_conexao') throw new RuntimeException('Simulador: falha de comunicação com a SEFAZ (timeout)');
            $cStat = $simular === 'rejeitar' ? '778' : '100';
            $motivo = $simular === 'rejeitar' ? 'Rejeicao: Informado NCM inexistente (simulador)' : 'Autorizado o uso da NF-e';
            $nProt = '141' . date('y') . str_pad((string) random_int(0, 9999999999), 10, '0', STR_PAD_LEFT);
            $prot = '<protNFe versao="4.00"><infProt><tpAmb>' . (int) $c['tpAmb'] . '</tpAmb><verAplic>SIMULADOR</verAplic><chNFe>' . $chave . '</chNFe><dhRecbto>' . date('c') . '</dhRecbto>'
                . ($cStat === '100' ? '<nProt>' . $nProt . '</nProt>' : '') . '<digVal>x</digVal><cStat>' . $cStat . '</cStat><xMotivo>' . $motivo . '</xMotivo></infProt></protNFe>';
            if ($cStat !== '100') return ['ok' => false, 'situacao' => 'rejeitada', 'cStat' => $cStat, 'motivo' => $motivo, 'chave' => $chave, 'xml' => $xml];
            $autorizado = '<?xml version="1.0" encoding="UTF-8"?><nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe">' . preg_replace('/^<\?xml[^>]*\?>/', '', $xml) . $prot . '</nfeProc>';
            return ['ok' => true, 'situacao' => 'autorizada', 'cStat' => '100', 'motivo' => $motivo, 'chave' => $chave, 'protocolo' => $nProt, 'xml' => $autorizado] + $extra;
        }
        $idLote = str_pad((string) random_int(1, 999999999999999), 15, '0', STR_PAD_LEFT);
        $resp = $tools->sefazEnviaLote([$xml], $idLote, 1);
        $std = (new Standardize())->toStd($resp);
        // SEFAZ sem modo sincrono: "lote recebido" -> consulta o recibo
        for ($i = 0; $i < 4 && in_array((string) $std->cStat, ['103', '105'], true) && !isset($std->protNFe) && isset($std->infRec->nRec); $i++) {
            sleep(3);
            $resp = $tools->sefazConsultaRecibo((string) $std->infRec->nRec);
            $std = (new Standardize())->toStd($resp);
        }
    } catch (\Throwable $t) {
        if (semConexao($t)) return ['ok' => false, 'situacao' => 'sem_conexao', 'motivo' => $t->getMessage(), 'chave' => $chave, 'xml' => $xml];
        throw $t;
    }
    $prot = isset($std->protNFe->infProt) ? $std->protNFe->infProt : null;
    $cStat = $prot ? (string) $prot->cStat : (string) $std->cStat;
    $motivo = $prot ? (string) $prot->xMotivo : (string) $std->xMotivo;
    if (in_array($cStat, ['100', '150'], true)) {
        return ['ok' => true, 'situacao' => 'autorizada', 'cStat' => $cStat, 'motivo' => $motivo, 'chave' => $chave, 'protocolo' => (string) $prot->nProt, 'xml' => Complements::toAuthorize($xml, $resp)] + $extra;
    }
    if ($cStat === '204' || $cStat === '539') {   // ja autorizada (duplicidade): consulta o protocolo
        $consulta = $tools->sefazConsultaChave($chave);
        $cons = (new Standardize())->toStd($consulta);
        if (isset($cons->protNFe->infProt->cStat) && (string) $cons->protNFe->infProt->cStat === '100') {
            return ['ok' => true, 'situacao' => 'autorizada', 'cStat' => '100', 'motivo' => (string) $cons->protNFe->infProt->xMotivo, 'chave' => $chave, 'protocolo' => (string) $cons->protNFe->infProt->nProt, 'xml' => Complements::toAuthorize($xml, $consulta)] + $extra;
        }
    }
    return ['ok' => false, 'situacao' => 'rejeitada', 'cStat' => $cStat, 'motivo' => $motivo, 'chave' => $chave, 'xml' => $xml];
}

// NF-e de VENDA (modelo 55, saida) de um pedido da loja online enviado por transportadora: venda pela internet
// (indPres 2, sem intermediador: site proprio), consumidor final com CPF e endereco, frete destacado nos itens (CIF) e a
// transportadora/volumes. idDest 1 = mesmo estado, 2 = outro estado (o CFOP 6xxx ja vem do Node). Simples Nacional (CSOSN).
// Devolve [xml assinado, chave].
function montarVenda55(Tools $tools, array $c, array $n): array
{
    $hom = (int) $c['tpAmb'] === 2;
    $mk = new Make();
    $inf = new stdClass();
    $inf->versao = '4.00';
    $inf->Id = null;
    $inf->pk_nItem = null;
    $mk->taginfNFe($inf);

    $ide = new stdClass();
    $ide->cUF = (int) $c['cUF'];
    $ide->cNF = str_pad((string) $n['cNF'], 8, '0', STR_PAD_LEFT);
    $ide->natOp = 'VENDA DE MERCADORIA';
    $ide->mod = 55;
    $ide->serie = (int) $n['serie'];
    $ide->nNF = (int) $n['numero'];
    $ide->dhEmi = $n['dhEmi'];
    $ide->dhSaiEnt = $n['dhEmi'];
    $ide->tpNF = 1;                                   // saida
    $ide->idDest = (int) ($n['idDest'] ?? 1);
    $ide->cMunFG = $c['endereco']['cMun'];
    $ide->tpImp = 1;                                  // DANFE retrato
    $ide->tpEmis = 1;
    $ide->cDV = 0;
    $ide->tpAmb = (int) $c['tpAmb'];
    $ide->finNFe = 1;
    $ide->indFinal = 1;                               // consumidor final
    $ide->indPres = 2;                                // operacao pela internet
    $ide->indIntermed = !empty($n['intermediador']) ? 1 : 0; // 0 = site proprio; 1 = venda em marketplace (intermediador)
    $ide->procEmi = 0;
    $ide->verProc = 'GiroStock 1.0';
    $mk->tagide($ide);

    $em = new stdClass();
    $em->xNome = textoNota($c['razao'], 60);
    $em->xFant = textoNota($c['fantasia'] ?: $c['razao'], 60);
    $em->IE = preg_replace('/\D/', '', $c['ie']);
    $em->CRT = (int) $c['crt'];
    $em->CNPJ = $c['cnpj'];
    $mk->tagemit($em);
    $e = $c['endereco'];
    $end = new stdClass();
    $end->xLgr = textoNota($e['xLgr'], 60);
    $end->nro = textoNota($e['nro'], 60);
    $end->xCpl = !empty($e['xCpl']) ? textoNota($e['xCpl'], 60) : null;
    $end->xBairro = textoNota($e['xBairro'], 60);
    $end->cMun = $e['cMun'];
    $end->xMun = textoNota($e['xMun'], 60);
    $end->UF = $c['uf'];
    $end->CEP = preg_replace('/\D/', '', $e['CEP']);
    $end->cPais = '1058';
    $end->xPais = 'BRASIL';
    $end->fone = !empty($e['fone']) ? preg_replace('/\D/', '', $e['fone']) : null;
    $mk->tagenderEmit($end);

    $dd = $n['dest'];
    $d = new stdClass();
    $d->xNome = $hom ? HOMOLOG_DEST : textoNota($dd['nome'], 60);
    if (!empty($dd['cpf'])) $d->CPF = preg_replace('/\D/', '', $dd['cpf']);
    else $d->CNPJ = preg_replace('/\D/', '', $dd['cnpj']);
    $d->indIEDest = 9;                                // nao contribuinte
    $d->email = !empty($dd['email']) ? textoNota($dd['email'], 60) : null;
    $mk->tagdest($d);
    $ed = new stdClass();
    $ed->xLgr = textoNota($dd['logradouro'], 60);
    $ed->nro = textoNota($dd['numero'] ?: 'S/N', 60);
    $ed->xCpl = !empty($dd['complemento']) ? textoNota($dd['complemento'], 60) : null;
    $ed->xBairro = textoNota($dd['bairro'], 60);
    $ed->cMun = preg_replace('/\D/', '', $dd['cod_municipio']);
    $ed->xMun = textoNota($dd['municipio'], 60);
    $ed->UF = strtoupper($dd['uf']);
    $ed->CEP = preg_replace('/\D/', '', $dd['cep']);
    $ed->cPais = '1058';
    $ed->xPais = 'BRASIL';
    $ed->fone = !empty($dd['fone']) ? substr(preg_replace('/\D/', '', $dd['fone']), 0, 14) : null;
    $mk->tagenderDest($ed);

    foreach ($n['itens'] as $i => $it) {
        $item = $i + 1;
        $p = new stdClass();
        $p->item = $item;
        $p->cProd = textoNota($it['codigo'], 60);
        $ean = preg_replace('/\D/', '', (string) ($it['ean'] ?? ''));
        $p->cEAN = (strlen($ean) >= 8 && $ean[0] !== '2') ? $ean : 'SEM GTIN';
        $p->cEANTrib = $p->cEAN;
        $p->xProd = ($hom && $item === 1) ? HOMOLOG_ITEM : textoNota($it['nome'], 120);
        $p->NCM = preg_replace('/\D/', '', $it['ncm']);
        $p->CFOP = $it['cfop'];
        $p->uCom = textoNota($it['unidade'], 6);
        $p->qCom = num($it['qtd'], 4);
        $p->vUnCom = num($it['valor_unit'], 10);
        $p->vProd = num($it['total']);
        $p->uTrib = $p->uCom;
        $p->qTrib = $p->qCom;
        $p->vUnTrib = $p->vUnCom;
        $p->vDesc = (float) ($it['desconto'] ?? 0) > 0 ? num($it['desconto']) : null;
        $p->vFrete = (float) ($it['frete'] ?? 0) > 0 ? num($it['frete']) : null;
        $p->vOutro = (float) ($it['outros'] ?? 0) > 0 ? num($it['outros']) : null;
        $p->vSeg = null;
        $p->indTot = 1;
        $mk->tagprod($p);
        if (!empty($it['cest'])) {
            $ce = new stdClass();
            $ce->item = $item;
            $ce->CEST = preg_replace('/\D/', '', $it['cest']);
            $mk->tagCEST($ce);
        }
        $imp = new stdClass();
        $imp->item = $item;
        $imp->vTotTrib = null;
        $mk->tagimposto($imp);
        $ic = new stdClass();
        $ic->item = $item;
        $ic->orig = (int) ($it['orig'] ?? 0);
        $ic->CSOSN = $it['csosn'];
        $mk->tagICMSSN($ic);
        $pis = new stdClass();
        $pis->item = $item;
        $pis->CST = $it['cst_pis'] ?? '49';
        $pis->vBC = '0.00';
        $pis->pPIS = '0.0000';
        $pis->vPIS = '0.00';
        $mk->tagPIS($pis);
        $cof = new stdClass();
        $cof->item = $item;
        $cof->CST = $it['cst_cofins'] ?? '49';
        $cof->vBC = '0.00';
        $cof->pCOFINS = '0.0000';
        $cof->vCOFINS = '0.00';
        $mk->tagCOFINS($cof);
    }

    // Frete por conta do remetente (CIF): a loja contrata a transportadora e cobra o frete do cliente na nota.
    $t = $n['transp'] ?? [];
    $tr = new stdClass();
    $tr->modFrete = 0;
    $mk->tagtransp($tr);
    if (!empty($t['nome'])) {
        $tp = new stdClass();
        $tp->xNome = textoNota($t['nome'], 60);
        $mk->tagtransporta($tp);
    }
    if (!empty($t['volumes'])) {
        $vol = new stdClass();
        $vol->item = 1;
        $vol->qVol = (int) $t['volumes'];
        $vol->esp = 'CAIXA';
        $vol->pesoB = !empty($t['peso_kg']) ? num($t['peso_kg'], 3) : null;
        $vol->pesoL = $vol->pesoB;
        $mk->tagvol($vol);
    }

    $pag = new stdClass();
    $pag->vTroco = null;
    $mk->tagpag($pag);
    foreach ($n['pagamentos'] as $pg) {
        $dp = new stdClass();
        $dp->indPag = 0;
        $dp->tPag = $pg['tPag'];
        $dp->xPag = !empty($pg['xPag']) ? textoNota($pg['xPag'], 60) : null;
        $dp->vPag = num($pg['valor']);
        if (in_array($pg['tPag'], ['03', '04', '17'], true)) $dp->tpIntegra = 2;
        $mk->tagdetPag($dp);
    }

    // Venda em marketplace (ex.: Mercado Livre): CNPJ do intermediador e o cadastro da loja nele
    if (!empty($n['intermediador'])) {
        $it = new stdClass();
        $it->CNPJ = preg_replace('/\D/', '', $n['intermediador']['cnpj']);
        $it->idCadIntTran = textoNota($n['intermediador']['id_cadastro'], 60);
        $mk->tagIntermed($it);
    }

    $ad = new stdClass();
    $ad->infAdFisco = null;
    $ad->infCpl = !empty($n['infCpl']) ? textoNota($n['infCpl'], 2000) : null;
    $mk->taginfAdic($ad);
    if (!empty($c['respTec']['CNPJ'])) {
        $rt = new stdClass();
        $rt->CNPJ = $c['respTec']['CNPJ'];
        $rt->xContato = textoNota($c['respTec']['xContato'] ?? 'Suporte', 60);
        $rt->email = $c['respTec']['email'] ?? 'suporte@calutec.com.br';
        $rt->fone = preg_replace('/\D/', '', $c['respTec']['fone'] ?? '');
        $mk->taginfRespTec($rt);
    }
    try {
        $xml = $mk->getXML();
    } catch (\Throwable $t) {
        $erros = $mk->getErrors();
        throw new RuntimeException('dados da NF-e incompletos: ' . ($erros ? implode('; ', $erros) : $t->getMessage()));
    }
    $chave = $mk->getChave();
    return [$tools->signNFe($xml), $chave];
}

// CFOP de entrada da devolucao a partir do CFOP da venda (5405/5403 com ST -> 1411; demais -> 1202).
function cfopDevolucao(string $cfop): string
{
    return in_array($cfop, ['5401', '5403', '5405'], true) ? '1411' : '1202';
}

// NF-e de devolucao (modelo 55, entrada, finalidade 4) dos itens da nota original (xml autorizado). Devolve [xml, chave].
function montarDevolucao(Tools $tools, array $c, array $n): array
{
    $hom = (int) $c['tpAmb'] === 2;
    $orig = new DOMDocument();
    if (!$orig->loadXML($n['xml_original'])) throw new RuntimeException('XML da nota original inválido');
    $mk = new Make();
    $inf = new stdClass();
    $inf->versao = '4.00';
    $inf->Id = null;
    $inf->pk_nItem = null;
    $mk->taginfNFe($inf);

    $ide = new stdClass();
    $ide->cUF = (int) $c['cUF'];
    $ide->cNF = str_pad((string) $n['cNF'], 8, '0', STR_PAD_LEFT);
    $ide->natOp = 'DEVOLUCAO DE VENDA';
    $ide->mod = 55;
    $ide->serie = (int) $n['serie'];
    $ide->nNF = (int) $n['numero'];
    $ide->dhEmi = $n['dhEmi'];
    $ide->dhSaiEnt = $n['dhEmi'];
    $ide->tpNF = 0;            // entrada
    $ide->idDest = 1;
    $ide->cMunFG = $c['endereco']['cMun'];
    $ide->tpImp = 1;
    $ide->tpEmis = 1;
    $ide->cDV = 0;
    $ide->tpAmb = (int) $c['tpAmb'];
    $ide->finNFe = 4;          // devolucao
    $ide->indFinal = 1;
    $ide->indPres = 1;
    $ide->indIntermed = null;
    $ide->procEmi = 0;
    $ide->verProc = 'GiroStock 1.0';
    $mk->tagide($ide);
    $ref = new stdClass();
    $ref->refNFe = preg_replace('/\D/', '', $n['ref_chave']);
    $mk->tagrefNFe($ref);

    $em = new stdClass();
    $em->xNome = textoNota($c['razao'], 60);
    $em->xFant = textoNota($c['fantasia'] ?: $c['razao'], 60);
    $em->IE = preg_replace('/\D/', '', $c['ie']);
    $em->CRT = (int) $c['crt'];
    $em->CNPJ = $c['cnpj'];
    $mk->tagemit($em);
    $e = $c['endereco'];
    $end = new stdClass();
    $end->xLgr = textoNota($e['xLgr'], 60);
    $end->nro = textoNota($e['nro'], 60);
    $end->xCpl = !empty($e['xCpl']) ? textoNota($e['xCpl'], 60) : null;
    $end->xBairro = textoNota($e['xBairro'], 60);
    $end->cMun = $e['cMun'];
    $end->xMun = textoNota($e['xMun'], 60);
    $end->UF = $c['uf'];
    $end->CEP = preg_replace('/\D/', '', $e['CEP']);
    $end->cPais = '1058';
    $end->xPais = 'BRASIL';
    $end->fone = !empty($e['fone']) ? preg_replace('/\D/', '', $e['fone']) : null;
    $mk->tagenderEmit($end);

    // Destinatario: o cliente que devolveu (consumidor final, sem IE)
    $dd = $n['dest'];
    $d = new stdClass();
    $d->xNome = $hom ? HOMOLOG_DEST : textoNota($dd['nome'], 60);
    if (!empty($dd['cpf'])) $d->CPF = preg_replace('/\D/', '', $dd['cpf']);
    else $d->CNPJ = preg_replace('/\D/', '', $dd['cnpj']);
    $d->indIEDest = 9;
    $mk->tagdest($d);
    $ed = new stdClass();
    $ed->xLgr = textoNota($dd['logradouro'], 60);
    $ed->nro = textoNota($dd['numero'], 60);
    $ed->xCpl = !empty($dd['complemento']) ? textoNota($dd['complemento'], 60) : null;
    $ed->xBairro = textoNota($dd['bairro'], 60);
    $ed->cMun = preg_replace('/\D/', '', $dd['cod_municipio']);
    $ed->xMun = textoNota($dd['municipio'], 60);
    $ed->UF = strtoupper($dd['uf']);
    $ed->CEP = preg_replace('/\D/', '', $dd['cep']);
    $ed->cPais = '1058';
    $ed->xPais = 'BRASIL';
    $mk->tagenderDest($ed);

    $txt = function ($el, $tag) { $x = $el->getElementsByTagName($tag)->item(0); return $x ? trim($x->nodeValue) : ''; };
    $item = 0;
    foreach ($orig->getElementsByTagName('det') as $det) {
        $item++;
        $pr = $det->getElementsByTagName('prod')->item(0);
        $p = new stdClass();
        $p->item = $item;
        $p->cProd = $txt($pr, 'cProd');
        $p->cEAN = $txt($pr, 'cEAN') ?: 'SEM GTIN';
        $p->cEANTrib = $txt($pr, 'cEANTrib') ?: $p->cEAN;
        $nome = $txt($pr, 'xProd');
        $p->xProd = ($hom && $item === 1) ? HOMOLOG_ITEM : ($nome === HOMOLOG_ITEM && !empty($n['nomes'][$item - 1]) ? textoNota($n['nomes'][$item - 1], 120) : $nome);
        $p->NCM = $txt($pr, 'NCM');
        $p->CFOP = cfopDevolucao($txt($pr, 'CFOP'));
        $p->uCom = $txt($pr, 'uCom');
        $p->qCom = $txt($pr, 'qCom');
        $p->vUnCom = $txt($pr, 'vUnCom');
        $p->vProd = $txt($pr, 'vProd');
        $p->uTrib = $txt($pr, 'uTrib') ?: $p->uCom;
        $p->qTrib = $txt($pr, 'qTrib') ?: $p->qCom;
        $p->vUnTrib = $txt($pr, 'vUnTrib') ?: $p->vUnCom;
        $p->vDesc = $txt($pr, 'vDesc') ?: null;
        $p->vOutro = $txt($pr, 'vOutro') ?: null;
        $p->vFrete = null;
        $p->vSeg = null;
        $p->indTot = 1;
        $mk->tagprod($p);
        if ($cest = $txt($pr, 'CEST')) {
            $ce = new stdClass();
            $ce->item = $item;
            $ce->CEST = $cest;
            $mk->tagCEST($ce);
        }
        $imp = new stdClass();
        $imp->item = $item;
        $imp->vTotTrib = null;
        $mk->tagimposto($imp);
        $ic = new stdClass();
        $ic->item = $item;
        $ic->orig = (int) ($txt($det, 'orig') ?: 0);
        $ic->CSOSN = '900';   // Simples Nacional: devolucao = outros (sem destaque de ICMS)
        $mk->tagICMSSN($ic);
        $pis = new stdClass();
        $pis->item = $item;
        $pis->CST = '99';
        $pis->vBC = '0.00';
        $pis->pPIS = '0.0000';
        $pis->vPIS = '0.00';
        $mk->tagPIS($pis);
        $cof = new stdClass();
        $cof->item = $item;
        $cof->CST = '99';
        $cof->vBC = '0.00';
        $cof->pCOFINS = '0.0000';
        $cof->vCOFINS = '0.00';
        $mk->tagCOFINS($cof);
    }
    if ($item === 0) throw new RuntimeException('a nota original não tem itens');

    $tr = new stdClass();
    $tr->modFrete = 9;
    $mk->tagtransp($tr);
    $pag = new stdClass();
    $pag->vTroco = null;
    $mk->tagpag($pag);
    $dp = new stdClass();
    $dp->indPag = null;
    $dp->tPag = '90';   // sem pagamento (devolucao)
    $dp->vPag = '0.00';
    $mk->tagdetPag($dp);

    $ad = new stdClass();
    $ad->infAdFisco = null;
    $ad->infCpl = textoNota($n['infCpl'] ?? '', 2000);
    $mk->taginfAdic($ad);
    if (!empty($c['respTec']['CNPJ'])) {
        $rt = new stdClass();
        $rt->CNPJ = $c['respTec']['CNPJ'];
        $rt->xContato = textoNota($c['respTec']['xContato'] ?? 'Suporte', 60);
        $rt->email = $c['respTec']['email'] ?? 'suporte@calutec.com.br';
        $rt->fone = preg_replace('/\D/', '', $c['respTec']['fone'] ?? '');
        $mk->taginfRespTec($rt);
    }
    try {
        $xml = $mk->getXML();
    } catch (\Throwable $t) {
        $erros = $mk->getErrors();
        throw new RuntimeException('dados da devolução incompletos: ' . ($erros ? implode('; ', $erros) : $t->getMessage()));
    }
    $chave = $mk->getChave();
    return [$tools->signNFe($xml), $chave];
}

function semConexao(\Throwable $t): bool
{
    $m = strtolower($t->getMessage());
    foreach (['timed out', 'timeout', 'could not resolve', 'connection', 'connect', 'ssl', 'curl', 'falha de comunica', 'unreachable'] as $s) {
        if (strpos($m, $s) !== false) return true;
    }
    return false;
}

$entrada = json_decode(stream_get_contents(STDIN), true);
if (!is_array($entrada)) responder(['ok' => false, 'situacao' => 'erro', 'motivo' => 'entrada inválida']);
$simulador = getenv('FISCAL_SIMULADOR') === '1' || !empty($entrada['simulador']);
$simular = $entrada['simular'] ?? null;   // so no simulador: 'rejeitar' | 'sem_conexao'
$acao = $entrada['acao'] ?? '';
$c = $entrada['config'] ?? [];

try {
    // Confere o PHP do servidor: echo '{"acao":"diagnostico"}' | php motor.php
    if ($acao === 'diagnostico') {
        $faltam = array_values(array_filter(['curl', 'dom', 'json', 'libxml', 'mbstring', 'openssl', 'simplexml', 'zlib'], function ($e) { return !extension_loaded($e); }));
        responder(['ok' => !$faltam && version_compare(PHP_VERSION, '8.1.0', '>='), 'php' => PHP_VERSION, 'faltam' => $faltam]);
    }
    if ($acao === 'certificado') {
        $cert = Certificate::readPfx(base64_decode($entrada['pfx_b64'] ?? ''), (string) ($entrada['senha'] ?? ''));
        $ate = $cert->getValidTo();
        responder(['ok' => true, 'titular' => $cert->getCompanyName(), 'cnpj' => $cert->getCnpj() ?: null, 'cpf' => $cert->getCpf() ?: null,
            'validade' => $ate ? $ate->format('Y-m-d') : null, 'vencido' => $cert->isExpired()]);
    }
    if ($acao === 'danfe') {
        $danfe = new \NFePHP\DA\NFe\Danfe($entrada['xml']);
        $danfe->debugMode(false);
        $danfe->creditsIntegratorFooter('GiroStock');
        responder(['ok' => true, 'pdf_b64' => base64_encode($danfe->render())]);
    }
    $tools = ferramentas($c);

    if ($acao === 'status') {
        if ($simulador) responder(['ok' => true, 'cStat' => '107', 'motivo' => 'Servico em Operacao (simulador)']);
        $st = (new Standardize())->toStd($tools->sefazStatus());
        responder(['ok' => (string) $st->cStat === '107', 'cStat' => (string) $st->cStat, 'motivo' => (string) $st->xMotivo]);
    }

    if ($acao === 'emitir' || $acao === 'transmitir') {
        $n = $entrada['nota'] ?? [];
        if ($acao === 'emitir') {
            [$xml, $chave] = montar($tools, $c, $n);
        } else {
            $xml = $entrada['xml'];
            $chave = preg_replace('/\D/', '', (new DOMDocument())->loadXML($xml) ? substr((string) simplexml_load_string($xml)->infNFe['Id'], 3) : '');
        }
        [$qr, $urlChave] = suplementos($xml);
        $emContingencia = $acao === 'emitir' && (int) ($n['tpEmis'] ?? 1) === 9;
        if ($emContingencia) {
            responder(['ok' => true, 'situacao' => 'contingencia', 'cStat' => null, 'motivo' => 'Emitida em contingência offline: será enviada à SEFAZ assim que houver conexão', 'chave' => $chave, 'xml' => $xml, 'qrcode' => $qr, 'url_consulta' => $urlChave]);
        }
        responder(enviar($tools, $c, $xml, $chave, $simulador, $simular, ['qrcode' => $qr, 'url_consulta' => $urlChave]));
    }

    if ($acao === 'venda55') {
        [$xml, $chave] = montarVenda55($tools, $c, $entrada['nota'] ?? []);
        responder(enviar($tools, $c, $xml, $chave, $simulador, $simular));
    }

    if ($acao === 'devolucao') {
        [$xml, $chave] = montarDevolucao($tools, $c, $entrada['nota'] ?? []);
        responder(enviar($tools, $c, $xml, $chave, $simulador, $simular));
    }

    if ($acao === 'cancelar') {
        $just = textoNota($entrada['justificativa'] ?? '', 255);
        if (mb_strlen($just) < 15) responder(['ok' => false, 'situacao' => 'erro', 'motivo' => 'a justificativa do cancelamento precisa ter ao menos 15 letras']);
        if ($simulador && $simular === 'rejeitar') {
            responder(['ok' => false, 'situacao' => 'rejeitada', 'cStat' => '501', 'motivo' => 'Rejeicao: Prazo de cancelamento superior ao previsto na Legislacao (simulador)']);
        }
        if ($simulador) {
            responder(['ok' => true, 'situacao' => 'cancelada', 'cStat' => '135', 'motivo' => 'Evento registrado e vinculado a NF-e (simulador)', 'protocolo' => '141' . date('y') . random_int(1000000000, 9999999999)]);
        }
        $resp = $tools->sefazCancela($entrada['chave'], $just, $entrada['protocolo']);
        $std = (new Standardize())->toStd($resp);
        $inf = $std->retEvento->infEvento ?? null;
        $cStat = $inf ? (string) $inf->cStat : (string) $std->cStat;
        if (in_array($cStat, ['135', '136', '155'], true)) {
            responder(['ok' => true, 'situacao' => 'cancelada', 'cStat' => $cStat, 'motivo' => (string) $inf->xMotivo, 'protocolo' => (string) $inf->nProt, 'xml' => $resp]);
        }
        responder(['ok' => false, 'situacao' => 'rejeitada', 'cStat' => $cStat, 'motivo' => $inf ? (string) $inf->xMotivo : (string) $std->xMotivo]);
    }

    responder(['ok' => false, 'situacao' => 'erro', 'motivo' => 'ação desconhecida']);
} catch (\Throwable $t) {
    responder(['ok' => false, 'situacao' => 'erro', 'motivo' => $t->getMessage()]);
}
