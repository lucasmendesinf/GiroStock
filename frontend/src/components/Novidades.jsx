import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext.jsx';
import { Modal } from './ui.jsx';

// Novidades da ultima atualizacao, so para o Administrador da empresa: a janela abre sozinha uma vez
// (o "ja li" fica no usuario, no servidor) e o botao do topo permite reler.
// Publicar uma novidade nova: acrescentar no INICIO da lista com um ID novo (maximo 40 caracteres).
// Quem nao leu as anteriores ve tambem as que perdeu (ate a ultima que leu), abaixo da mais nova.
const NOVIDADES = [
  {
    id: 'relatorio-horario-2026-12',
    titulo: 'Relatórios por horário',
    itens: [
      ['🕒', 'Filtre os relatórios por horário', 'Em Relatórios, clique em "Com horário" e escolha das tantas às tantas horas, em qualquer data, inclusive dias passados.'],
      ['📅', 'Em cada dia ou contínuo', '"Em cada dia": só o horário escolhido de cada dia (ex.: vendas das 18:00 às 22:00 da semana). "Contínuo": de um dia e hora até outro dia e hora, tudo no meio.'],
      ['🌙', 'Passa da meia-noite', 'Faixas como 18:00 às 02:00 funcionam: a madrugada conta como a noite anterior.'],
      ['📊', 'Vale em todos os relatórios', 'Vendas, comparativos, indicadores, estoque, fechamentos de caixa e por funcionário. A planilha exportada leva o horário no nome.'],
    ],
    destino: ['/relatorios', { aba: 'vendas' }],
    botao: 'Ver os relatórios',
  },
  {
    id: 'fechamento-caixa-2026-12',
    titulo: 'Fechamento de caixa',
    itens: [
      ['👤', 'Fechamento por funcionário', 'Veja quanto cada um vendeu por turno, em cada forma de pagamento, com entrada e saída. Fica em Relatórios, e dá para imprimir o cupom com as assinaturas.'],
      ['🔒', 'Só o administrador fecha o caixa', 'O funcionário abre e vende. Para fechar, você digita sua senha no PDV dele ou fecha pelo relatório.'],
      ['💰', 'Sobra e falta na hora', 'Informe o valor contado e o sistema mostra a diferença do dinheiro.'],
    ],
    destino: ['/relatorios', { aba: 'funcionarios' }],
    botao: 'Ver o relatório',
  },
];
const NOVIDADE = NOVIDADES[0];

// Novidades ainda nao lidas (a mais nova primeiro). Nada lido: so a mais nova e a anterior.
function naoLidas(vista) {
  const i = NOVIDADES.findIndex((n) => n.id === vista);
  return NOVIDADES.slice(0, i < 0 ? 2 : i);
}

export default function Novidades() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [aberta, setAberta] = useState(false);
  const [naoLida, setNaoLida] = useState(false);
  const [lista, setLista] = useState([NOVIDADE]);
  const admin = !!user && user.perfil === 'Administrador' && !user.master && !user.suporte && !user.suporteTeste
    && !!(user.areas && user.areas.Relatorios);

  useEffect(() => {
    if (!admin) return undefined;
    let vivo = true;
    api.get('/novidades/vista').then((r) => {
      if (vivo && r.vista !== NOVIDADE.id) { setLista(naoLidas(r.vista)); setNaoLida(true); setAberta(true); }
    }).catch(() => {});
    return () => { vivo = false; };
  }, [admin]);

  const fechar = useCallback(() => {
    setAberta(false);
    setNaoLida(false);
    setLista([NOVIDADE]);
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
          {lista.map((n, k) => (
            <div key={n.id}>
              {k > 0 && <p className="novidades-anterior">Da atualização anterior: {n.titulo}</p>}
              {n.itens.map(([icone, titulo, texto]) => (
                <div className="novidades-item" key={titulo}>
                  <i aria-hidden="true">{icone}</i>
                  <div><b>{titulo}</b><span>{texto}</span></div>
                </div>
              ))}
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
