import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useToast } from '../../context/UiContext.jsx';

const SITUACAO_DNS = { ok: ['ok', 'apontando certo'], aponta_outro: ['err', 'aponta para outro lugar'], sem_registro: ['warn', 'ainda sem DNS'], erro: ['warn', 'não deu para consultar'], nao_configurado: ['', 'servidor sem alvo de DNS'] };
const SITUACAO_SITE = { ok: ['ok', 'abre a loja'], outra_loja: ['err', 'abre outra loja'], nao_e_girostock: ['err', 'abre outro site'], loja_desconhecida: ['warn', 'não abre a loja'], nao_abre: ['warn', 'não abre'] };

// Resultado da verificacao de um dominio: DNS, loja abrindo e cadeado.
export function Verificacao({ x }) {
  const [cd, td] = SITUACAO_DNS[x.dns ? x.dns.situacao : x.situacao] || ['', x.situacao];
  const [cs, ts] = x.site ? SITUACAO_SITE[x.site.situacao] || ['', x.site.situacao] : ['', '—'];
  const linha = (rotulo, cls, txt, msg) => (
    <div className="ped-linha"><span>{rotulo}</span><span><span className={`ped-pill ${cls}`}>{txt}</span>{msg ? <span className="cl-sub" style={{ marginLeft: 6 }}>{msg}</span> : null}</span></div>
  );
  return (
    <div className="dom-verif">
      <div className="ped-linha"><b>{x.dominio}</b><span className={`ped-pill ${x.pronto ? 'ok' : 'warn'}`}>{x.pronto ? 'pronto' : 'falta configurar'}</span></div>
      {linha('1. DNS', cd, td, x.dns ? x.dns.mensagem : x.mensagem)}
      {x.site && linha('2. Loja', cs, ts, x.site.mensagem)}
      {x.ssl && linha('3. Cadeado', x.ssl.ok ? 'ok' : 'warn', x.ssl.ok ? 'ativo' : 'sem cadeado', x.ssl.mensagem)}
    </div>
  );
}

// Endereco da loja virtual da empresa: subdominio gratis da plataforma e dominios proprios (o cliente aponta o DNS).
export default function LojaEndereco({ empresaId }) {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [f, setF] = useState({ tipo: 'varejo', subdominio: '', dominios: '' });
  const [dns, setDns] = useState(null);
  const [salvando, setSalvando] = useState(false);
  const [verificando, setVerificando] = useState(false);
  const carregar = useCallback(() => api.get(`/master/empresas/${empresaId}/loja-virtual`).then((r) => {
    setD(r);
    setF({ tipo: r.tipo, subdominio: r.subdominio || '', dominios: r.dominios.join('\n') });
    setDns(null);
  }).catch((err) => toast.erro(err)), [empresaId, toast]);
  useEffect(() => { carregar(); }, [carregar]);
  if (!d) return null;

  async function salvar(e) {
    e.preventDefault();
    setSalvando(true);
    try {
      await api.put(`/master/empresas/${empresaId}/loja-virtual`, { tipo: f.tipo, subdominio: f.subdominio.trim() || null, dominios: f.dominios });
      toast.sucesso('Endereço da loja salvo');
      await carregar();
    } catch (err) { toast.erro(err); } finally { setSalvando(false); }
  }
  async function conferir() {
    setVerificando(true);
    try { setDns(await api.get(`/master/empresas/${empresaId}/loja-virtual/dns`)); } catch (err) { toast.erro(err); } finally { setVerificando(false); }
  }
  const alvo = d.dns_alvo && (d.dns_alvo.cname || d.dns_alvo.ip);
  return (
    <div className="ped-sec">
      <span className="ped-rotulo">Loja virtual · endereço</span>
      {!d.modulo_ligado && <div className="cl-sub">O módulo Loja virtual está desligado para esta empresa: o endereço só passa a abrir a loja quando ele for liberado.</div>}
      <form onSubmit={salvar} className="form-stack" style={{ marginTop: 6 }}>
        <label className="field">
          <span className="field-label">Tipo de loja</span>
          <select value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value })}>
            <option value="varejo">Loja virtual (varejo: informática, roupas, tabacaria…)</option>
            <option value="cardapio">Cardápio digital (delivery de comida e bebida)</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">Nome no link da loja</span>
          <div className="lv-sub">
            <input value={f.subdominio} onChange={(e) => setF({ ...f, subdominio: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} placeholder="nome-da-loja" maxLength={40} />
            <span className="cl-sub">{d.dominio_base ? `.${d.dominio_base}` : ''}</span>
          </div>
        </label>
        <label className="field">
          <span className="field-label">Domínios próprios (um por linha)</span>
          <textarea rows={2} value={f.dominios} onChange={(e) => setF({ ...f, dominios: e.target.value })} placeholder="www.lojadocliente.com.br" />
        </label>
        <div className="cl-linha-btn" style={{ justifyContent: 'flex-start' }}>
          <button type="submit" className="btn-primario" disabled={salvando}>Salvar endereço</button>
          {d.dominios.length > 0 && <button type="button" className="btn-link" onClick={conferir} disabled={verificando}>{verificando ? 'Verificando…' : 'Verificar domínio'}</button>}
        </div>
      </form>
      {(d.url_subdominio || d.urls_dominios.length > 0) && (
        <div style={{ marginTop: 8 }}>
          {[d.url_link, d.url_subdominio, ...d.urls_dominios].filter(Boolean).map((u) => <div key={u} className="ped-linha"><a className="lv-link" href={u} target="_blank" rel="noreferrer">{u}</a></div>)}
        </div>
      )}
      {dns && dns.dominios.map((x) => <Verificacao key={x.dominio} x={x} />)}
      {d.dominios.length > 0 && (
        <div className="ped-nota" style={{ marginTop: 8 }}>
          <b>Como ligar o domínio</b> — mais fácil: aba <b>Domínios</b> do Master (cria no cPanel, pede o cadeado e liga à loja sozinho).<br />
          <b>No cPanel deste servidor</b> (conta do GiroStock): <i>Domínios → Criar um novo domínio</i> → digite o domínio e aponte a
          <b> raiz do documento para a mesma pasta do GiroStock</b>. Depois, <i>SSL/TLS Status → Run AutoSSL</i> para o cadeado.
          Domínio de outra conta da revenda: use um subdomínio (ex.: <code>loja.cliente.com.br</code>); se o cPanel recusar, no WHM ligue
          <i> Tweak Settings → Domains → “Allow cPanel users to create subdomains across accounts”</i>.<br />
          <b>DNS fora deste servidor</b> (Registro.br, Cloudflare…):{' '}
          {alvo ? <>
            <code>www</code> → <b>CNAME</b> para <code>{d.dns_alvo.cname || d.dns_alvo.ip}</code>{d.dns_alvo.ip ? <>; domínio sem www → registro <b>A</b> para <code>{d.dns_alvo.ip}</code></> : null}.
          </> : <>registro A para o IP do servidor.</>}
          <br />Depois clique em <b>Verificar domínio</b>: as três linhas ficam verdes quando estiver tudo pronto.
        </div>
      )}
    </div>
  );
}
