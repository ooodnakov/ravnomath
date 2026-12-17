import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './fonts.css';
import './styles.css';
import { App } from './App';
import { AppToaster } from './components/AppToaster';
import { initAccent, initTheme } from './theme';

initTheme();
initAccent();

const root = document.getElementById('root');
if (!root) throw new Error('Root element is missing');

createRoot(root).render(
  <StrictMode>
    <App />
    <AppToaster />
  </StrictMode>,
);
