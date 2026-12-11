import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/golos-text';
import '@fontsource-variable/literata';
import 'katex/dist/katex.min.css';
import './styles.css';
import './components/app-select.css';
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
