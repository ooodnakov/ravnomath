import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './fonts.css';
import './styles.css';
import { App } from './App';
import { AppToaster } from './components/AppToaster';
import { ClientRecoveryBoundary, installClientRecoveryListeners } from './components/ClientRecovery';
import { initAccent, initTheme } from './theme';

installClientRecoveryListeners();

initTheme();
initAccent();

const root = document.getElementById('root');
if (!root) throw new Error('Root element is missing');

createRoot(root).render(
  <StrictMode>
    <ClientRecoveryBoundary>
      <App />
      <AppToaster />
    </ClientRecoveryBoundary>
  </StrictMode>,
);
