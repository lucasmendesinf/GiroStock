import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { ThemeProvider } from './context/ThemeContext.jsx';
import { UiProvider } from './context/UiContext.jsx';
import './styles.css';
import { iniciarTabelasCartoes } from './utils/tabelaCartoes';

iniciarTabelasCartoes();

// Android: o navegador avisa cedo que da para colocar o atalho na tela inicial. Guardamos o aviso para o app do garcom
// mostrar o botao quando quiser (components/AtalhoTelaInicial.jsx). Nas demais telas nada aparece.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__gsAtalho = e;
  window.dispatchEvent(new Event('gs-atalho-disponivel'));
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <ThemeProvider>
        <UiProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </UiProvider>
      </ThemeProvider>
    </BrowserRouter>
  </React.StrictMode>
);
