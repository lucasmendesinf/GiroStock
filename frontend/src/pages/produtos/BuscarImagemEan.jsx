import { useState } from 'react';
import { api } from '../../api/client';

// "Buscar imagem pelo EAN": o servidor consulta servicos publicos (Open Food Facts e, se configurado, Cosmos); o usuario ve a imagem e
// CONFIRMA antes de usar. "Usar esta imagem" entrega um arquivo para o mesmo fluxo de upload do produto (reduz e envia como sempre).
async function dataUrlParaArquivo(dataUrl, nome) {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], nome, { type: blob.type });
}

export default function BuscarImagemEan({ barcode, onUsar, desabilitado }) {
  const ean = String(barcode || '').replace(/\D/g, '');
  const [estado, setEstado] = useState(null); // null | 'buscando' | { encontrado, fonte, nome, imagem } | { erro }
  async function buscar() {
    setEstado('buscando');
    try { setEstado(await api.get(`/products/imagem-por-ean?ean=${ean}`)); } catch (err) { setEstado({ erro: err.message }); }
  }
  async function usar() {
    try { await onUsar(await dataUrlParaArquivo(estado.imagem, `ean-${ean}.${estado.imagem.slice(11, 15).includes('png') ? 'png' : estado.imagem.includes('webp') ? 'webp' : 'jpg'}`)); setEstado(null); } catch (err) { setEstado({ erro: err.message }); }
  }
  return (
    <div className="ean-img">
      <button type="button" className="btn-link" disabled={desabilitado || estado === 'buscando' || ean.length < 8 || ean.length > 14} onClick={buscar}
        title={ean.length < 8 ? 'Informe o código de barras (EAN) do produto primeiro' : ''}>
        {estado === 'buscando' ? 'Buscando…' : 'Buscar imagem pelo EAN'}
      </button>
      {ean.length < 8 && <span className="cl-sub"> informe o código de barras primeiro</span>}
      {estado && estado.erro && <p className="error" role="alert">{estado.erro}</p>}
      {estado && estado.encontrado === false && <p className="cl-sub" role="status">Não encontramos imagem para este código de barras. Envie a foto manualmente.</p>}
      {estado && estado.encontrado && (
        <div className="ean-img-previa" role="status">
          <img src={estado.imagem} alt="Imagem encontrada para o produto" />
          <div>
            <div className="cl-sub">Encontrada em <b>{estado.fonte}</b>{estado.nome ? ` · ${estado.nome}` : ''}. Confira se é o produto certo.</div>
            <button type="button" className="btn-link" onClick={usar}>Usar esta imagem</button>
            <button type="button" className="btn-link" onClick={() => setEstado(null)}>Descartar</button>
          </div>
        </div>
      )}
    </div>
  );
}
