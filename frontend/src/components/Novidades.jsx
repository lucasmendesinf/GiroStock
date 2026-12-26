import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext.jsx';
import { Modal } from './ui.jsx';

// Novidades da ultima atualizacao, so para o Administrador da empresa: a janela abre sozinha uma vez
// (o "ja li" fica no usuario, no servidor) e o botao do topo permite reler.
// Publicar uma novidade nova: trocar o ID (maximo 40 caracteres) e o conteudo abaixo.
const NOVIDADE = {
  id: 'fechamento-caixa-2026-12',
  titulo: 'Fechamento de caixa',
  itens: [
    ['👤', 'Fechamento por funcionário', 'Veja quanto cada um vendeu por turno, em cada forma de pagamento, com entrada e saída. Fica em Relatórios, e dá para imprimir o cupom com as assinaturas.'],
    ['🔒', 'Só o administrador fecha o caixa', 'O funcionário abre e vende. Para fechar, você digita sua senha no PDV dele ou fecha pelo relatório.'],
    ['💰', 'Sobra e falta na hora', 'Informe o valor contado e o sistema mostra a diferença do dinheiro.'],
  ],
  destino: ['/relatorios', { aba: 'funcionarios' }],
  botao: 'Ver o relatório',
};

export default function Novidades() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [aberta, setAberta] = useState(false);
  const [naoLida, setNaoLida] = useState(false);
  const admin = !!user && user.perfil === 'Administrador' && !user.master && !user.suporte && !user.suporteTeste
    && !!(user.areas && user.areas.Relatorios);

  useEffect(() => {
    if (!admin) return undefined;
    let vivo = true;
    api.get('/novidades/vista').then((r) => {
      if (vivo && r.vista !== NOVIDADE.id) { setNaoLida(true); setAberta(true); }
    }).catch(() => {});
    return () => { vivo = false; };
  }, [admin]);

  const fechar = useCallback(() => {
    setAberta(false);
    setNaoLida(false);
    api.post('/novidades/vista', { id: NOVIDADE.id }).catch(() => {}); // falhou: volta a abrir no proximo acesso
  }, []);

  if (!admin) return null;
  return (
    <>
      <button type="button" className="novidades-botao" onClick={() => setAberta(true)} aria-label={naoLida ? 'Novidades (não lidas)' : 'Novidades'}>
        ✨ <span>Novidades</span>{naoLida && <i className="novidades-ponto" />}
      </button>
      {aberta && (
        <Modal titulo={NOVIDADE.titulo} subtitulo="Novidade: o que mudou nesta atualização" onClose={fechar}>
          {NOVIDADE.itens.map(([icone, titulo, texto]) => (
            <div className="novidades-item" key={titulo}>
              <i aria-hidden="true">{icone}</i>
              <div><b>{titulo}</b><span>{texto}</span></div>
            </div>
          ))}
          <div className="modal-actions">
            <button type="button" onClick={fechar}>Entendi</button>
            <button type="button" className="btn-primario" onClick={() => { fechar(); navigate(NOVIDADE.destino[0], { state: NOVIDADE.destino[1] }); }}>{NOVIDADE.botao}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
