import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Sparkles, X, Compass } from 'lucide-react';
import type { LicenseStatusSnapshot } from '../types';
import { useI18n } from '../i18n';
import { LanguageSwitch } from './LanguageSwitch';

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
  const { t } = useI18n();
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
          text: t('licmodal.okActivated', { plan: res.status.planLabel }),
        });
      } else {
        setFeedback({
          kind: 'err',
          text: res.error || t('licmodal.errInvalid'),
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
        text: t('licmodal.removed'),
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
      aria-label={t('licmodal.aria')}
      data-testid="license-modal"
    >
      <div className="intz-license-card">
        <div className="intz-wizard-header">
          <div className="intz-wizard-brand">
            <KeyRound size={18} className="intz-gold-ico" />
            <div>
              <div className="intz-wizard-kicker">{t('licmodal.kicker')}</div>
              <h2 className="intz-wizard-title">{t('licmodal.title')}</h2>
            </div>
          </div>
          <LanguageSwitch />
          <button type="button" className="intz-icon-close" onClick={onClose} aria-label={t('licmodal.close')}>
            <X size={16} />
          </button>
        </div>

        <div className="intz-wizard-body">
          <div className="intz-open-access-banner">
            <Sparkles size={16} className="intz-gold-ico" />
            <div>
              <strong>
                {t('licmodal.status', {
                  state: licenseStatus?.active ? t('licmodal.state.active', { plan: licenseStatus.planLabel }) : t('licmodal.state.open'),
                })}
              </strong>
              <p>
                {licenseStatus?.enforcementEnabled ? t('licmodal.enforced') : t('licmodal.noRestrictions')}
              </p>
            </div>
          </div>

          {licenseStatus?.active && licenseStatus.license ? (
            <div className="intz-license-active-card" data-testid="license-modal-active-details">
              <div className="intz-license-active-top">
                <span className="intz-badge-verified">
                  <ShieldCheck size={13} /> {t('licmodal.signature', { keyId: licenseStatus.keyId })}
                </span>
                <button
                  type="button"
                  className="intz-btn-ghost-sm"
                  disabled={busy}
                  onClick={() => void handleDeactivate()}
                  data-testid="license-modal-deactivate-btn"
                >
                  {t('licmodal.remove')}
                </button>
              </div>
              <div className="intz-license-meta">
                <div><span>{t('licmodal.plan')}</span> <strong>{licenseStatus.planLabel}</strong></div>
                <div><span>{t('license.holder')}</span> <strong>{licenseStatus.license.holder}</strong></div>
                {licenseStatus.license.email && (
                  <div><span>{t('licmodal.email')}</span> <strong>{licenseStatus.license.email}</strong></div>
                )}
                <div><span>{t('license.id')}</span> <code>{licenseStatus.license.id}</code></div>
                <div><span>{t('licmodal.seats')}</span> <strong>{licenseStatus.license.seats}</strong></div>
                <div>
                  <span>{t('license.validity')}</span>{' '}
                  <strong>{licenseStatus.license.expiresAt ? licenseStatus.license.expiresAt.slice(0, 10) : t('license.perpetual')}</strong>
                </div>
              </div>
            </div>
          ) : (
            <div className="intz-field-group">
              <label className="intz-field-label" htmlFor="intz-license-modal-input">
                {t('licmodal.enter')}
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
                  {busy ? t('licmodal.validating') : t('licmodal.activate')}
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
            <Compass size={13} /> {t('licmodal.reopenWizard')}
          </button>
          <button type="button" className="intz-btn-secondary" onClick={onClose}>
            {t('licmodal.close')}
          </button>
        </div>
      </div>
    </div>
  );
};
