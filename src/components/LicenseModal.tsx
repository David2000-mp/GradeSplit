import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Sparkles, X, Compass } from 'lucide-react';
import type { LicenseStatusSnapshot } from '../types';

interface LicenseModalProps {
  licenseStatus: LicenseStatusSnapshot | null;
  onActivateLicense: (code: string) => Promise<{ ok: boolean; status: LicenseStatusSnapshot; error?: string }>;
  onDeactivateLicense: () => Promise<void>;
  onReopenOnboarding: () => void;
  onClose: () => void;
}

export const LicenseModal: React.FC<LicenseModalProps> = ({
  licenseStatus,
  onActivateLicense,
  onDeactivateLicense,
  onReopenOnboarding,
  onClose,
}) => {
  const [codeInput, setCodeInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleActivate = async () => {
    if (!codeInput.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onActivateLicense(codeInput.trim());
      if (res.ok) {
        setCodeInput('');
        setFeedback({
          kind: 'ok',
          text: `Licencia ${res.status.planLabel} activada y verificada offline con Ed25519.`,
        });
      } else {
        setFeedback({
          kind: 'err',
          text: res.error || 'No se pudo validar el código de licencia.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeactivate = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await onDeactivateLicense();
      setFeedback({
        kind: 'ok',
        text: 'Licencia retirada. La aplicación continúa en modalidad Acceso Abierto.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="intz-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Licencia y activación de INTENZA Color"
      data-testid="license-modal"
    >
      <div className="intz-license-card">
        <div className="intz-wizard-header">
          <div className="intz-wizard-brand">
            <KeyRound size={18} className="intz-gold-ico" />
            <div>
              <div className="intz-wizard-kicker">INTENZA COLOR · LICENCIAMIENTO OFFLINE ED25519</div>
              <h2 className="intz-wizard-title">Licencia y Activación</h2>
            </div>
          </div>
          <button type="button" className="intz-icon-close" onClick={onClose} aria-label="Cerrar">
            <X size={16} />
          </button>
        </div>

        <div className="intz-wizard-body">
          <div className="intz-open-access-banner">
            <Sparkles size={16} className="intz-gold-ico" />
            <div>
              <strong>
                Estado actual:{' '}
                {licenseStatus?.active ? `Licencia ${licenseStatus.planLabel}` : 'Acceso Abierto (Todas las funciones desbloqueadas)'}
              </strong>
              <p>
                {licenseStatus?.enforcementEnabled
                  ? 'Validación comercial activa.'
                  : 'Sin restricciones activas: todas las herramientas científicas, Resolve, Premiere, RAW y LUTs están 100% disponibles.'}
              </p>
            </div>
          </div>

          {licenseStatus?.active && licenseStatus.license ? (
            <div className="intz-license-active-card" data-testid="license-modal-active-details">
              <div className="intz-license-active-top">
                <span className="intz-badge-verified">
                  <ShieldCheck size={13} /> Firma Ed25519 auténtica ({licenseStatus.keyId})
                </span>
                <button
                  type="button"
                  className="intz-btn-ghost-sm"
                  disabled={busy}
                  onClick={() => void handleDeactivate()}
                  data-testid="license-modal-deactivate-btn"
                >
                  Retirar licencia
                </button>
              </div>
              <div className="intz-license-meta">
                <div><span>Plan:</span> <strong>{licenseStatus.planLabel}</strong></div>
                <div><span>Titular:</span> <strong>{licenseStatus.license.holder}</strong></div>
                {licenseStatus.license.email && (
                  <div><span>Correo:</span> <strong>{licenseStatus.license.email}</strong></div>
                )}
                <div><span>ID:</span> <code>{licenseStatus.license.id}</code></div>
                <div><span>Asientos:</span> <strong>{licenseStatus.license.seats}</strong></div>
                <div>
                  <span>Vigencia:</span>{' '}
                  <strong>{licenseStatus.license.expiresAt ? licenseStatus.license.expiresAt.slice(0, 10) : 'Perpetua'}</strong>
                </div>
              </div>
            </div>
          ) : (
            <div className="intz-field-group">
              <label className="intz-field-label" htmlFor="intz-license-modal-input">
                Ingresar código de licencia firmado (Personal · Studio · Perpetua · Fundador)
              </label>
              <div className="intz-license-input-row">
                <input
                  id="intz-license-modal-input"
                  type="text"
                  className="intz-text-input"
                  placeholder="INTZ-1-FND-..."
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  spellCheck={false}
                  data-testid="license-modal-input"
                />
                <button
                  type="button"
                  className="intz-btn-primary"
                  disabled={busy || !codeInput.trim()}
                  onClick={() => void handleActivate()}
                  data-testid="license-modal-activate-btn"
                >
                  {busy ? 'Validando…' : 'Activar'}
                </button>
              </div>
            </div>
          )}

          {licenseStatus?.error && !feedback && (
            <div className="intz-feedback err">{licenseStatus.error}</div>
          )}
          {feedback && (
            <div className={`intz-feedback ${feedback.kind}`} data-testid="license-modal-feedback">
              {feedback.text}
            </div>
          )}
        </div>

        <div className="intz-wizard-footer">
          <button
            type="button"
            className="intz-btn-ghost"
            onClick={() => {
              onClose();
              onReopenOnboarding();
            }}
          >
            <Compass size={13} /> Abrir asistente de configuración inicial
          </button>
          <button type="button" className="intz-btn-secondary" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
};
