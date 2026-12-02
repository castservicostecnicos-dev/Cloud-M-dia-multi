import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { registerSW } from 'virtual:pwa-register';

// Register PWA Service Worker for offline media playback and asset caching
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swReloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !swReloading) {
        swReloading = true;
        window.location.reload();
      }
    });

    registerSW({
      immediate: true,
      onRegistered(registration) {
        console.log('Service Worker do Mídia Indoor registrado com sucesso para reprodução offline.');
        if (registration) {
          // Immediately check for newer app versions on device boot/reconnect
          registration.update().catch(() => {});
          // Periodic check for app updates every 5 minutes for always-on player displays
          setInterval(() => {
            registration.update().catch(() => {});
          }, 5 * 60 * 1000);
        }
      },
      onRegisterError(error) {
        console.warn('Erro ao registrar Service Worker:', error);
      },
    });
  } catch (err) {
    console.warn('Service Worker indisponível neste modo do navegador:', err);
  }
}

import { ErrorBoundary } from './components/ErrorBoundary';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

