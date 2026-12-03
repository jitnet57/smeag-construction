import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { I18nProvider } from './i18n';
import { AuthProvider } from './auth';
import './index.css';
import { startWorkBell } from './components/WorkBell';
import { startAppUpdates } from './appUpdate';

// Work bell runs for the whole app (also on the login screen of a work phone).
startWorkBell();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <AuthProvider>
        <App />
      </AuthProvider>
    </I18nProvider>
  </React.StrictMode>
);

// Offline support: install every app file on the phone and auto-update it.
startAppUpdates();
