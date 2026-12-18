import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { migrateLocalStorageKeys } from './engine/storageMigration';
import './styles.css';

// Run idempotent legacy GradeSplit -> INTENZA Color localStorage key migration once on boot
migrateLocalStorageKeys(typeof localStorage !== 'undefined' ? localStorage : null);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
