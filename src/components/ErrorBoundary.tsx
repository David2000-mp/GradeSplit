import React from 'react';
import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Error inesperado en la interfaz.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[INTENZA Color ErrorBoundary]', error, info.componentStack);
  }

  handleReload = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  handleResetAndReload = () => {
    try {
      localStorage.removeItem('gradesplit_presets_v1');
    } catch {
      // ignore
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            width: '100vw',
            height: '100vh',
            background: '#121212',
            color: '#ececec',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            fontFamily: 'Inter, Segoe UI, system-ui, sans-serif',
          }}
        >
          <div
            style={{
              maxWidth: 460,
              background: '#1a1a1a',
              border: '1px solid #333',
              borderRadius: 12,
              padding: 24,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              textAlign: 'center',
              alignItems: 'center',
            }}
          >
            <AlertTriangle size={32} color="#e0a458" />
            <h2 style={{ fontSize: 17, fontWeight: 600 }}>
              INTENZA Color detectó un error inesperado
            </h2>
            <p style={{ fontSize: 12.5, color: '#9c9c9c', lineHeight: 1.5 }}>
              La aplicación capturó el fallo para evitar cerrarse. Puedes recuperar la
              interfaz al instante:
            </p>
            <code
              style={{
                width: '100%',
                background: '#111',
                border: '1px solid #2b2b2b',
                borderRadius: 6,
                padding: '8px 10px',
                fontSize: 11,
                color: '#d9834f',
                wordBreak: 'break-word',
              }}
            >
              {this.state.errorMessage}
            </code>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button className="btn btn-primary" onClick={this.handleReload}>
                <RotateCcw size={14} />
                Reintentar
              </button>
              <button className="btn" onClick={this.handleResetAndReload}>
                <Trash2 size={14} />
                Recargar app limpia
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
