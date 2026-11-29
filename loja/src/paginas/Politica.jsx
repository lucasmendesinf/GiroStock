import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { useLoja } from '../estado.jsx';

// Trocas e devolucoes / Politica de privacidade: o texto do lojista (ou o padrao), com os dados da empresa no fim.
// Linha curta sem ponto final vira subtitulo; o resto, paragrafos.
export default function Politica() {
  const { tipo } = useParams();
  const { loja } = useLoja();
  const [p, setP] = useState(null);
  const [erro, setErro] = useState(false);
  useEffect(() => {
    setP(null); setErro(false);
    api.get(`/politicas/${tipo}`).then(setP).catch(() => setErro(true));
  }, [tipo]);
  useEffect(() => {
    if (!p || !loja) return undefined;
    const antes = document.title;
    document.title = `${p.titulo} | ${loja.nome}`;
    return () => { document.title = antes; };
  }, [p, loja]);
  if (erro) return <p className="vazio">Página não encontrada. <Link to="/">Voltar à loja</Link></p>;
  if (!p) return <div className="carregando" aria-label="Carregando" />;
  const blocos = p.texto.split(/\n\s*\n/);
  const e = loja.empresa || {};
  return (
    <section className="bloco caixa-media politica">
      <h1>{p.titulo}</h1>
      {blocos.map((b, i) => {
        const linhas = b.split('\n');
        const titulo = linhas.length > 1 && linhas[0].length <= 70 && !/[.:;]$/.test(linhas[0]) ? linhas[0] : null;
        return (
          <div key={i}>
            {titulo && <h2>{titulo}</h2>}
            {(titulo ? linhas.slice(1) : linhas).map((l, k) => <p key={k}>{l}</p>)}
          </div>
        );
      })}
      {(e.razao_social || e.documento) && (
        <p className="dica politica-empresa">
          {e.razao_social}{e.documento ? ` · ${e.tipo_documento} ${e.documento}` : ''}{e.endereco ? ` · ${e.endereco}` : ''}
        </p>
      )}
      <p><Link to="/">Voltar à loja</Link></p>
    </section>
  );
}
