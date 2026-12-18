import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  MinusCircle,
  Sparkles,
  KeyRound,
  Sliders,
  Compass,
  RefreshCw,
  X,
  ChevronRight,
  ChevronLeft,
  ShieldCheck,
} from 'lucide-react';
import {
  CAMERA_ONBOARDING_OPTIONS,
  ONBOARDING_PROFILE_PRESETS,
  createDefaultOnboardingPreferences,
  type OnboardingPreferences,
  type OnboardingProfileId,
} from '../engine/onboardingPrefs';
import type { InputColorSpaceId } from '../engine/colorSpaceEngine';
import { useI18n, type I18nKey } from '../i18n';
import { LanguageSwitch } from './LanguageSwitch';
import type {
  EnvComponentStatus,
  LicenseStatusSnapshot,
  OnboardingEnvironmentProbe,
} from '../types';

interface OnboardingWizardModalProps {
  initialPrefs: OnboardingPreferences | null;
  licenseStatus: LicenseStatusSnapshot | null;
  onActivateLicense: (code: string) => Promise<{ ok: boolean; status: LicenseStatusSnapshot; error?: string }>;
  onDeactivateLicense: () => Promise<void>;
  onComplete: (prefs: OnboardingPreferences) => void;
  onSkip: (prefs: OnboardingPreferences) => void;
}

const PROFILE_ORDER: OnboardingProfileId[] = [
  'resolve_colorist',
  'photo_raw',
  'premiere_hybrid',
  'full_studio',
];

const PLAN_IDS = ['personal', 'studio', 'perpetual', 'founder'] as const;

function StatusIcon({ status }: { status: EnvComponentStatus }) {
  if (status === 'ready') return <CheckCircle2 size={14} className="intz-env-ico ready" />;
  if (status === 'needs_setup') return <AlertTriangle size={14} className="intz-env-ico setup" />;
  return <MinusCircle size={14} className="intz-env-ico unavail" />;
}

export const OnboardingWizardModal: React.FC<OnboardingWizardModalProps> = ({
  initialPrefs,
  licenseStatus,
  onActivateLicense,
  onDeactivateLicense,
  onComplete,
  onSkip,
}) => {
  const { t } = useI18n();
  const k = (key: string, params?: Record<string, string | number>) => t(key as I18nKey, params);
  const base = initialPrefs ?? createDefaultOnboardingPreferences('full_studio');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [profile, setProfile] = useState<OnboardingProfileId>(base.profile);
  const [defaultCameraSpace, setDefaultCameraSpace] = useState<InputColorSpaceId>(base.defaultCameraSpace);
  const [defaultLutSize, setDefaultLutSize] = useState<33 | 65>(base.defaultLutSize);
  const [autoNormalizeWideGamut, setAutoNormalizeWideGamut] = useState<boolean>(base.autoNormalizeWideGamut);
  const [skipSplash, setSkipSplash] = useState<boolean>(base.skipSplash);

  const [envProbe, setEnvProbe] = useState<OnboardingEnvironmentProbe | null>(null);
  const [probingEnv, setProbingEnv] = useState<boolean>(false);

  const [codeInput, setCodeInput] = useState<string>('');
  const [activating, setActivating] = useState<boolean>(false);
  const [licenseFeedback, setLicenseFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const runProbe = async () => {
    const api = window.electronAPI;
    if (!api?.probeOnboardingEnvironment) return;
    setProbingEnv(true);
    try {
      const res = await api.probeOnboardingEnvironment();
      setEnvProbe(res);
    } catch {
      // ignore probe errors
    } finally {
      setProbingEnv(false);
    }
  };

  useEffect(() => {
    void runProbe();
  }, []);

  const buildCurrentPrefs = (completed: boolean, skipped: boolean): OnboardingPreferences => {
    const preset = ONBOARDING_PROFILE_PRESETS[profile];
    return {
      schemaVersion: 1,
      completed,
      skipped,
      profile,
      defaultWorkspaceView: preset.defaultWorkspaceView,
      defaultCameraSpace,
      defaultLutSize,
      autoNormalizeWideGamut,
      skipSplash,
      updatedAt: new Date().toISOString(),
    };
  };

  const handleSelectProfile = (nextId: OnboardingProfileId) => {
    setProfile(nextId);
    const preset = ONBOARDING_PROFILE_PRESETS[nextId];
    setDefaultLutSize(preset.recommendedLutSize);
    setAutoNormalizeWideGamut(preset.recommendedWideGamut);
  };

  const handleSkipNow = () => {
    onSkip(buildCurrentPrefs(false, true));
  };

  const handleFinish = () => {
    onComplete(buildCurrentPrefs(true, false));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleSkipNow();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleActivateClick = async () => {
    if (!codeInput.trim()) return;
    setActivating(true);
    setLicenseFeedback(null);
    try {
      const res = await onActivateLicense(codeInput.trim());
      if (res.ok) {
        setCodeInput('');
        setLicenseFeedback({
          kind: 'ok',
          text: t('wizard.license.ok', { plan: res.status.planLabel, holder: res.status.license?.holder ?? t('wizard.license.okHolderFallback') }),
        });
      } else {
        setLicenseFeedback({
          kind: 'err',
          text: res.error || t('wizard.license.invalid'),
        });
      }
    } finally {
      setActivating(false);
    }
  };

  return (
    <div
      className="intz-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('wizard.aria')}
      data-testid="onboarding-wizard"
    >
      <div className="intz-wizard-card">
        <div className="intz-wizard-header">
          <div className="intz-wizard-brand">
            <span className="intz-brand-dot" />
            <div>
              <div className="intz-wizard-kicker">{t('wizard.kicker')}</div>
              <h2 className="intz-wizard-title">{t('wizard.title')}</h2>
            </div>
          </div>
          <LanguageSwitch />
          <button
            type="button"
            className="intz-icon-close"
            onClick={handleSkipNow}
            title={t('wizard.skipTitle')}
            aria-label={t('wizard.skipAria')}
          >
            <X size={16} />
          </button>
        </div>

        <div className="intz-wizard-stepper" role="tablist" aria-label={t('wizard.stepperAria')}>
          <button
            type="button"
            className={`intz-step-pill ${step === 1 ? 'active' : step > 1 ? 'done' : ''}`}
            onClick={() => setStep(1)}
          >
            <Compass size={13} /> {t('wizard.step1')}
          </button>
          <button
            type="button"
            className={`intz-step-pill ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`}
            onClick={() => setStep(2)}
          >
            <Sliders size={13} /> {t('wizard.step2')}
          </button>
          <button
            type="button"
            className={`intz-step-pill ${step === 3 ? 'active' : ''}`}
            onClick={() => setStep(3)}
          >
            <KeyRound size={13} /> {t('wizard.step3')}
          </button>
        </div>

        <div className="intz-wizard-body">
          {step === 1 && (
            <div className="intz-step-pane" data-testid="onboarding-step-1">
              <p className="intz-step-lead">
                {t('wizard.step1.lead')}
              </p>

              <div className="intz-profile-grid">
                {PROFILE_ORDER.map((id) => {
                  const preset = ONBOARDING_PROFILE_PRESETS[id];
                  const selected = profile === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`intz-profile-card ${selected ? 'selected' : ''}`}
                      onClick={() => handleSelectProfile(id)}
                      data-testid={`onboarding-profile-${id}`}
                    >
                      <div className="intz-profile-top">
                        <strong>{k(`preset.${id}.title`)}</strong>
                        {selected && <span className="intz-badge-gold">{t('wizard.profile.selected')}</span>}
                      </div>
                      <p className="intz-profile-sub">{k(`preset.${id}.subtitle`)}</p>
                      <ul className="intz-profile-list">
                        {preset.highlights.map((_h, i) => (
                          <li key={i}>{k(`preset.${id}.h${i + 1}`)}</li>
                        ))}
                      </ul>
                    </button>
                  );
                })}
              </div>

              <div className="intz-env-box" data-testid="onboarding-env-probe">
                <div className="intz-env-header">
                  <span>{t('wizard.env.title')}</span>
                  <button
                    type="button"
                    className="intz-btn-ghost-sm"
                    onClick={() => void runProbe()}
                    disabled={probingEnv}
                  >
                    <RefreshCw size={12} className={probingEnv ? 'spin' : ''} />
                    {probingEnv ? t('wizard.env.checking') : t('wizard.env.recheck')}
                  </button>
                </div>

                {!envProbe ? (
                  <div className="intz-env-loading">
                    {probingEnv ? t('wizard.env.detecting') : t('wizard.env.noBridge')}
                  </div>
                ) : (
                  <div className="intz-env-list">
                    {envProbe.items.map((item) => (
                      <div key={item.id} className="intz-env-row">
                        <StatusIcon status={item.status} />
                        <div className="intz-env-info">
                          <div className="intz-env-row-top">
                            <strong>{item.label}</strong>
                            <span className={`intz-env-tag ${item.status}`}>{k(`env.status.${item.status}`)}</span>
                          </div>
                          <div className="intz-env-detail">{item.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="intz-step-pane" data-testid="onboarding-step-2">
              <p className="intz-step-lead">
                {t('wizard.step2.lead')}
              </p>

              <div className="intz-field-group">
                <label className="intz-field-label" htmlFor="intz-default-camera">
                  {t('wizard.camera.label')}
                </label>
                <select
                  id="intz-default-camera"
                  className="intz-select"
                  value={defaultCameraSpace}
                  onChange={(e) => setDefaultCameraSpace(e.target.value as InputColorSpaceId)}
                  data-testid="onboarding-camera-select"
                >
                  {CAMERA_ONBOARDING_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {k(`cam.${opt.id}.label`)} — {k(`cam.${opt.id}.hint`)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="intz-field-group">
                <span className="intz-field-label">{t('wizard.lut.label')}</span>
                <div className="intz-seg-row">
                  <button
                    type="button"
                    className={`intz-seg-btn ${defaultLutSize === 33 ? 'active' : ''}`}
                    onClick={() => setDefaultLutSize(33)}
                    data-testid="onboarding-lut-33"
                  >
                    <strong>{t('wizard.lut33.title')}</strong>
                    <span>{t('wizard.lut33.desc')}</span>
                  </button>
                  <button
                    type="button"
                    className={`intz-seg-btn ${defaultLutSize === 65 ? 'active' : ''}`}
                    onClick={() => setDefaultLutSize(65)}
                    data-testid="onboarding-lut-65"
                  >
                    <strong>{t('wizard.lut65.title')}</strong>
                    <span>{t('wizard.lut65.desc')}</span>
                  </button>
                </div>
              </div>

              <div className="intz-toggle-stack">
                <label className="intz-check-card">
                  <input
                    type="checkbox"
                    checked={autoNormalizeWideGamut}
                    onChange={(e) => setAutoNormalizeWideGamut(e.target.checked)}
                    data-testid="onboarding-wide-gamut"
                  />
                  <div>
                    <strong>{t('wizard.gamut.title')}</strong>
                    <p>{t('wizard.gamut.desc')}</p>
                  </div>
                </label>

                <label className="intz-check-card">
                  <input
                    type="checkbox"
                    checked={skipSplash}
                    onChange={(e) => setSkipSplash(e.target.checked)}
                  />
                  <div>
                    <strong>{t('wizard.splash.title')}</strong>
                    <p>{t('wizard.splash.desc')}</p>
                  </div>
                </label>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="intz-step-pane" data-testid="onboarding-step-3">
              <div className="intz-open-access-banner">
                <Sparkles size={18} className="intz-gold-ico" />
                <div>
                  <strong>{t('wizard.openAccess.title')}</strong>
                  <p>{t('wizard.openAccess.desc')}</p>
                </div>
              </div>

              {licenseStatus?.active && licenseStatus.license ? (
                <div className="intz-license-active-card" data-testid="onboarding-license-active">
                  <div className="intz-license-active-top">
                    <span className="intz-badge-verified">
                      <ShieldCheck size={13} /> {t('wizard.license.verified', { plan: licenseStatus.planLabel })}
                    </span>
                    <button
                      type="button"
                      className="intz-btn-ghost-sm"
                      onClick={() => void onDeactivateLicense()}
                    >
                      {t('wizard.license.deactivate')}
                    </button>
                  </div>
                  <div className="intz-license-meta">
                    <div><span>{t('license.holder')}</span> <strong>{licenseStatus.license.holder}</strong></div>
                    <div><span>{t('license.id')}</span> <code>{licenseStatus.license.id}</code></div>
                    <div><span>{t('license.validity')}</span> <strong>{licenseStatus.license.expiresAt ? licenseStatus.license.expiresAt.slice(0, 10) : t('license.perpetual')}</strong></div>
                  </div>
                </div>
              ) : (
                <div className="intz-field-group">
                  <label className="intz-field-label" htmlFor="intz-wizard-license-input">
                    {t('wizard.license.optional')}
                  </label>
                  <div className="intz-license-input-row">
                    <input
                      id="intz-wizard-license-input"
                      type="text"
                      className="intz-text-input"
                      placeholder="INTZ-1-FND-..."
                      value={codeInput}
                      onChange={(e) => setCodeInput(e.target.value)}
                      spellCheck={false}
                      data-testid="onboarding-license-input"
                    />
                    <button
                      type="button"
                      className="intz-btn-secondary"
                      onClick={() => void handleActivateClick()}
                      disabled={activating || !codeInput.trim()}
                      data-testid="onboarding-license-activate-btn"
                    >
                      {activating ? t('wizard.license.verifying') : t('wizard.license.activate')}
                    </button>
                  </div>
                  {licenseFeedback && (
                    <div className={`intz-feedback ${licenseFeedback.kind}`} data-testid="onboarding-license-feedback">
                      {licenseFeedback.text}
                    </div>
                  )}
                </div>
              )}

              <div className="intz-plan-grid">
                {PLAN_IDS.map((id) => (
                  <div key={id} className="intz-plan-mini">
                    <strong>{k(`license.plan.${id}.label`)}</strong>
                    <span>{k(`license.plan.${id}.desc`)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="intz-wizard-footer">
          <button
            type="button"
            className="intz-btn-ghost"
            onClick={handleSkipNow}
            data-testid="onboarding-skip-btn"
          >
            {t('wizard.footer.skip')}
          </button>

          <div className="intz-wizard-nav">
            {step > 1 && (
              <button
                type="button"
                className="intz-btn-secondary"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              >
                <ChevronLeft size={14} /> {t('wizard.footer.prev')}
              </button>
            )}
            {step < 3 ? (
              <button
                type="button"
                className="intz-btn-primary"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                data-testid="onboarding-next-btn"
              >
                {t('wizard.footer.next')} <ChevronRight size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="intz-btn-primary"
                onClick={handleFinish}
                data-testid="onboarding-finish-btn"
              >
                {licenseStatus?.active ? t('wizard.footer.save') : t('wizard.footer.continueOpen')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
