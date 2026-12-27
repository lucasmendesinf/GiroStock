import { useCallback, useEffect, useState } from 'react';
import { Routes, Route, Navigate, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './context/AuthContext.jsx';
import { useToast } from './context/UiContext.jsx';
import ThemeToggle from './components/ThemeToggle.jsx';
import { Field, Modal } from './components/ui.jsx';
import SegurancaModal from './components/DoisFatores.jsx';
import { api } from './api/client';
import { exitFullscreen } from './utils/fullscreen.js';
import { podeAcessar, podeAlgumaArea, rotaInicial, telasDoUsuario, temModulo } from './utils/permissions.js';
import Login from './pages/Login.jsx';
import Manutencao from './pages/Manutencao.jsx';
import AvisoGlobal from './components/AvisoGlobal.jsx';
import AvisoEmpresa from './components/AvisoEmpresa.jsx';
import SuporteFaixa from './components/SuporteFaixa.jsx';
import Novidades from './components/Novidades.jsx';
import ConfirmarCodigo from './components/ConfirmarCodigo.jsx';
import DadosEmpresa from './components/DadosEmpresa.jsx';
import AlterarEmail from './components/AlterarEmail.jsx';
import { Logo } from './components/Logo.jsx';
import Home from './pages/Home.jsx';
import PDV from './pages/PDV.jsx';
import Pedidos from './pages/Pedidos.jsx';
import Garcom from './pages/Garcom.jsx';
import Comandas from './pages/Comandas.jsx';
import Comissoes from './pages/Comissoes.jsx';
import Eventos from './pages/Eventos.jsx';
import NotaFiscal from './pages/NotaFiscal.jsx';
import WhatsApp from './pages/WhatsApp.jsx';
import Clientes from './pages/Clientes.jsx';
import Products from './pages/Products.jsx';
import Users from './pages/Users.jsx';
import Suppliers from './pages/Suppliers.jsx';
import Reports from './pages/Reports.jsx';
import Financeiro from './pages/Financeiro.jsx';
import LojaVirtual from './pages/LojaVirtual.jsx';
import MercadoLivre from './pages/MercadoLivre.jsx';
import Locations from './pages/Locations.jsx';
import FormasPagamento from './pages/FormasPagamento.jsx';
import Master from './pages/Master.jsx';
import EntrarAdmin from './pages/EntrarAdmin.jsx';
import TrocaObrigatoria from './pages/TrocaObrigatoria.jsx';
import ModoTesteModal from './components/ModoTesteModal.jsx';
import AvisoPedidos from './components/AvisoPedidos.jsx';

// Tela protegida: exige login e, se informada, acesso a area do perfil.
function Private({ area, algumaArea, modulo, children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  // Troca obrigatoria de senha (usuario criado pelo Master ou com troca forcada): nada abre antes dela.
  if (user.deveTrocarSenha) return <TrocaObrigatoria />;
  if (!podeAcessar(user, area) || !podeAlgumaArea(user, algumaArea) || (modulo && !temModulo(user, modulo))) return <Layout><SemAcesso /></Layout>;
  return <Layout>{children}</Layout>;
}

function SemAcesso() {
  const { user } = useAuth();
  return (
    <div className="page">
      <div className="card sem-acesso">
        <h3>Você não tem acesso a esta área</h3>
        <p>O perfil <strong>{user.perfil}</strong> não pode abrir esta tela. Se precisar, peça a um administrador para ajustar o seu perfil.</p>
        <NavLink className="btn-link" to={rotaInicial(user)}>Ir para a minha tela inicial</NavLink>
      </div>
    </div>
  );
}

function TrocarSenha({ onClose }) {
  const toast = useToast();
  const { user } = useAuth();
  const [form, setForm] = useState({ senha_atual: '', nova_senha: '', confirmar: '' });
  async function salvar(e) {
    e.preventDefault();
    if (form.nova_senha !== form.confirmar) { toast.erro('A confirmação não confere com a nova senha.'); return; }
    try {
      const r = await api.post('/auth/change-password', { senha_atual: form.senha_atual, nova_senha: form.nova_senha });
      // A senha nova encerra as outras sessoes; esta continua com o token novo.
      if (r && r.token) localStorage.setItem('girostock_token', r.token);
      toast.sucesso('Senha alterada. Os outros aparelhos conectados com a senha antiga foram desconectados.');
      onClose();
    } catch (err) { toast.erro(err); }
  }
  return (
    <Modal titulo="Alterar minha senha" onClose={onClose}>
      <form onSubmit={salvar} className="form-stack">
        <Field label="Senha atual"><input type="password" autoComplete="current-password" value={form.senha_atual} onChange={(e) => setForm({ ...form, senha_atual: e.target.value })} required /></Field>
        <Field label="Nova senha" hint={user && user.master ? 'Mínimo de 12 caracteres' : 'Mínimo de 8 caracteres'}><input type="password" autoComplete="new-password" minLength={user && user.master ? 12 : 8} value={form.nova_senha} onChange={(e) => setForm({ ...form, nova_senha: e.target.value })} required /></Field>
        <Field label="Confirmar nova senha"><input type="password" autoComplete="new-password" value={form.confirmar} onChange={(e) => setForm({ ...form, confirmar: e.target.value })} required /></Field>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Cancelar</button>
          <button type="submit">Salvar senha</button>
        </div>
      </form>
    </Modal>
  );
}

// Faixa fixa em todas as telas enquanto o modo teste estiver ligado (nao pode ser escondida).
function FaixaTeste() {
  const { user, alternarModoTeste } = useAuth();
  const toast = useToast();
  if (!user || !user.modoTeste) return null;
  if (user.suporteTeste) return <FaixaTesteSuporte />;
  async function voltar() {
    try { await alternarModoTeste(false); window.location.assign('/'); } catch (err) { toast.erro(err); }
  }
  return (
    <div className="faixa-teste" role="alert">
      <span>MODO TESTE — nada aqui afeta a produção</span>
      <button type="button" onClick={voltar}>Voltar à produção</button>
    </div>
  );
}

// "Testar sem gravar" do suporte: faixa laranja com o tempo do suporte e a volta ao suporte (a copia e apagada).
function FaixaTesteSuporte() {
  const { user, encerrarTesteSuporte } = useAuth();
  const toast = useToast();
  const fim = new Date(user.suporteTeste.expiraEm).getTime();
  const [restante, setRestante] = useState(fim - Date.now());
  const [saindo, setSaindo] = useState(false);
  const voltar = useCallback(async () => {
    setSaindo(true);
    try { await encerrarTesteSuporte(); window.location.assign('/inicio'); } catch (err) { toast.erro(err); setSaindo(false); }
  }, [encerrarTesteSuporte, toast]);
  useEffect(() => {
    const t = setInterval(() => {
      const r = fim - Date.now();
      setRestante(r);
      if (r <= 0) { clearInterval(t); voltar(); }
    }, 1000);
    return () => clearInterval(t);
  }, [fim, voltar]);
  const s = Math.max(0, Math.floor(restante / 1000));
  return (
    <div className="faixa-teste" role="alert">
      <span>MODO TESTE — nada aqui é gravado na conta do cliente · <b>{user.suporteTeste.empresa}</b> · suporte expira em <b>{String(Math.floor(s / 60)).padStart(2, '0')}:{String(s % 60).padStart(2, '0')}</b></span>
      <button type="button" onClick={voltar} disabled={saindo}>{saindo ? 'Apagando a cópia…' : 'Encerrar teste e voltar ao suporte'}</button>
    </div>
  );
}

function Layout({ children }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [menuAberto, setMenuAberto] = useState(false);
  const [contaAberta, setContaAberta] = useState(false);
  const [trocandoSenha, setTrocandoSenha] = useState(false);
  const [alterandoEmail, setAlterandoEmail] = useState(false);
  const [segurancaAberta, setSegurancaAberta] = useState(false);
  const [empresaAberta, setEmpresaAberta] = useState(false);
  const [modoTesteAberto, setModoTesteAberto] = useState(false);
  const noPdv = location.pathname === '/pdv';
  const telas = telasDoUsuario(user);

  useEffect(() => {
    if (!noPdv) exitFullscreen();
    setMenuAberto(false);
    setContaAberta(false);
  }, [location.pathname, noPdv]);

  function sair() {
    exitFullscreen();
    logout();
    navigate('/login');
  }

  // Garcom: so o app de comandas; barra minima (marca, nome, tema, sair), sem as demais telas.
  if (user?.perfil === 'Garçom') {
    return (
      <div className="app-shell garcom-shell">
        <FaixaTeste />
        <header className="topbar topbar-pdv">
          <div className="brand"><NavLink to="/garcom" className="brand-link" aria-label="GiroStock - início"><Logo tamanho={32} /></NavLink></div>
          <span className="pdv-mode-user">{user?.nome}{user?.locationNome ? ` · ${user.locationNome}` : ''}</span>
          <div className="user-box">
            <ThemeToggle />
            <button onClick={sair}>Sair</button>
          </div>
        </header>
        <main>{children}</main>
      </div>
    );
  }

  // No PDV a barra e compacta: o operador nao sai da venda por engano.
  if (noPdv) {
    const outrasTelas = telas.filter((t) => t.path !== '/pdv');
    return (
      <div className="app-shell pdv-mode">
        <SuporteFaixa />
        <FaixaTeste />
        <header className="topbar topbar-pdv">
          <div className="brand"><Logo tamanho={36} /></div>
          <span className="pdv-mode-user">{user?.nome}{user?.locationNome ? ` · ${user.locationNome}` : ''}</span>
          <div className="user-box">
            <ThemeToggle />
            {outrasTelas.length > 0 && <NavLink className="btn-link" to={outrasTelas[0].path}>Sair do PDV</NavLink>}
            <button onClick={sair}>Sair</button>
          </div>
        </header>
        <main>{children}</main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <SuporteFaixa />
      <AvisoGlobal />
      <AvisoEmpresa />
      <FaixaTeste />
      <header className="topbar">
        <div className="brand"><NavLink to={rotaInicial(user)} className="brand-link" aria-label="GiroStock - ir para a tela inicial"><Logo tamanho={36} /></NavLink></div>
        <button type="button" className="menu-toggle" aria-label="Abrir menu" aria-expanded={menuAberto} onClick={() => setMenuAberto(!menuAberto)}>☰</button>
        <nav className={menuAberto ? 'aberto' : ''}>
          {telas.map((t) => <NavLink key={t.path} to={t.path}>{t.label}</NavLink>)}
        </nav>
        <div className="user-box">
          <Novidades />
          <ThemeToggle />
          <div className="conta">
            <button type="button" className="conta-botao" aria-expanded={contaAberta} onClick={() => setContaAberta(!contaAberta)}>
              <span className="conta-nome">{user?.nome}</span>
              <span className="conta-perfil">{user?.perfil}{user?.locationNome ? ` · ${user.locationNome}` : ''}</span>
            </button>
            {contaAberta && (
              <div className="conta-menu">
                {user?.empresaNome && <div className="conta-empresa">{user.empresaNome}</div>}
                {user?.areas?.ModoTeste && !user.master && !user.modoTeste && !user.suporte && (
                  <button type="button" onClick={() => { setContaAberta(false); setModoTesteAberto(true); }}>Modo teste</button>
                )}
                {!user?.master && <button type="button" onClick={() => { setContaAberta(false); setEmpresaAberta(true); }}>Dados da empresa</button>}
                {!user?.suporte && !user?.suporteTeste && <button type="button" onClick={() => { setContaAberta(false); setAlterandoEmail(true); }}>Alterar meu e-mail</button>}
                {!user?.suporte && !user?.suporteTeste && <button type="button" onClick={() => { setContaAberta(false); setTrocandoSenha(true); }}>Alterar minha senha</button>}
                {!user?.suporte && !user?.suporteTeste && <button type="button" onClick={() => { setContaAberta(false); setSegurancaAberta(true); }}>Verificação em duas etapas</button>}
                <button type="button" onClick={sair}>Sair</button>
              </div>
            )}
          </div>
        </div>
      </header>
      <main>{children}</main>
      {trocandoSenha && <TrocarSenha onClose={() => setTrocandoSenha(false)} />}
      {alterandoEmail && <AlterarEmail onClose={() => setAlterandoEmail(false)} />}
      {segurancaAberta && <SegurancaModal onClose={() => setSegurancaAberta(false)} />}
      {empresaAberta && <DadosEmpresa podeEditar={!!user?.areas?.Configuracoes} onClose={() => setEmpresaAberta(false)} />}
      {modoTesteAberto && <ModoTesteModal onClose={() => setModoTesteAberto(false)} />}
    </div>
  );
}

// Com o admin da Calutec configurado (ADMIN_URL no servidor), o painel Master fica so la.
function MasterOuAdmin() {
  const { user } = useAuth();
  useEffect(() => { if (user && user.adminUrl) window.location.assign(user.adminUrl); }, [user]);
  if (user && user.adminUrl) return null;
  return <Master />;
}

function Inicial() {
  const { user } = useAuth();
  return <Navigate to={rotaInicial(user)} replace />;
}

export default function App() {
  return (
    <>
    <AvisoPedidos />
    <ConfirmarCodigo />
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/manutencao" element={<Manutencao />} />
      <Route path="/entrar-admin" element={<EntrarAdmin />} />
      <Route path="/master/*" element={<Private area="Master"><MasterOuAdmin /></Private>} />
      <Route path="/inicio" element={<Private><Home /></Private>} />
      <Route path="/pdv" element={<Private area="Vendas"><PDV /></Private>} />
      <Route path="/pedidos" element={<Private area="Pedidos"><Pedidos /></Private>} />
      <Route path="/comandas" element={<Private area="Vendas" modulo="garcom"><Comandas /></Private>} />
      <Route path="/garcom/*" element={<Private area="Garcom"><Garcom /></Private>} />
      <Route path="/comissoes" element={<Private area="Comissoes" modulo="garcom"><Comissoes /></Private>} />
      <Route path="/eventos" element={<Private area="Eventos" modulo="eventos"><Eventos /></Private>} />
      <Route path="/whatsapp" element={<Private area="Configuracoes" modulo="whatsapp"><WhatsApp /></Private>} />
      <Route path="/nota-fiscal" element={<Private algumaArea={['Configuracoes', 'Estoque', 'CancelarVendas']} modulo="nota_fiscal"><NotaFiscal /></Private>} />
      <Route path="/clientes" element={<Private area="Clientes"><Clientes /></Private>} />
      <Route path="/produtos" element={<Private area="Estoque"><Products /></Private>} />
      <Route path="/insumos" element={<Navigate to="/produtos" replace />} />
      <Route path="/fornecedores" element={<Private area="Estoque"><Suppliers /></Private>} />
      <Route path="/lojas" element={<Private area="Configuracoes"><Locations /></Private>} />
      <Route path="/formas-pagamento" element={<Private area="Configuracoes"><FormasPagamento /></Private>} />
      <Route path="/usuarios" element={<Private area="Configuracoes"><Users /></Private>} />
      <Route path="/relatorios" element={<Private area="Relatorios"><Reports /></Private>} />
      <Route path="/financeiro/*" element={<Private area="Financeiro"><Financeiro /></Private>} />
      <Route path="/loja-virtual/*" element={<Private area="LojaVirtual"><LojaVirtual /></Private>} />
      <Route path="/mercado-livre/*" element={<Private area="LojaVirtual"><MercadoLivre /></Private>} />
      <Route path="*" element={<Inicial />} />
    </Routes>
    </>
  );
}
