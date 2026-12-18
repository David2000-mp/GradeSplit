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

const PLAN_CARDS = [
  { id: 'personal', label: 'Personal', desc: 'Colorista o fotógrafo independiente (1 estación).' },
  { id: 'studio', label: 'Studio', desc: 'Productoras y salas de color multi-estación.' },
  { id: 'perpetual', label: 'Perpetua', desc: 'Pago único sin suscripción recurrente.' },
  { id: 'founder', label: 'Fundador', desc: 'Edición temprana perpetua con insignia Fundador.' },
] as const;

function StatusIcon({ status }: { status: EnvComponentStatus }) {
  if (status === 'ready') return <CheckCircle2 size={14} className="intz-env-ico ready" />;
  if (status === 'needs_setup') return <AlertTriangle size={14} className="intz-env-ico setup" />;
  return <MinusCircle size={14} className="intz-env-ico unavail" />;
}

function statusLabel(status: EnvComponentStatus): string {
  if (status === 'ready') return 'Disponible';
  if (status === 'needs_setup') return 'Requiere configuración';
  return 'No disponible';
}

export const OnboardingWizardModal: React.FC<OnboardingWizardModalProps> = ({
  initialPrefs,
  licenseStatus,
  onActivateLicense,
  onDeactivateLicense,
  onComplete,
  onSkip,
}) => {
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
          text: `Licencia ${res.status.planLabel} verificada con Ed25519 para ${res.status.license?.holder ?? 'tu estudio'}.`,
        });
      } else {
        setLicenseFeedback({
          kind: 'err',
          text: res.error || 'Código de licencia inválido.',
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
      aria-label="Asistente de configuración inicial de INTENZA Color"
      data-testid="onboarding-wizard"
    >
      <div className="intz-wizard-card">
        <div className="intz-wizard-header">
          <div className="intz-wizard-brand">
            <span className="intz-brand-dot" />
            <div>
              <div className="intz-wizard-kicker">INTENZA COLOR · CONFIGURACIÓN INICIAL</div>
              <h2 className="intz-wizard-title">Adapta el estudio a tu flujo de trabajo</h2>
            </div>
          </div>
          <button
            type="button"
            className="intz-icon-close"
            onClick={handleSkipNow}
            title="Omitir por ahora (Esc)"
            aria-label="Omitir asistente"
          >
            <X size={16} />
          </button>
        </div>

        <div className="intz-wizard-stepper" role="tablist" aria-label="Pasos de configuración">
          <button
            type="button"
            className={`intz-step-pill ${step === 1 ? 'active' : step > 1 ? 'done' : ''}`}
            onClick={() => setStep(1)}
          >
            <Compass size={13} /> 1. Perfil y Entorno
          </button>
          <button
            type="button"
            className={`intz-step-pill ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`}
            onClick={() => setStep(2)}
          >
            <Sliders size={13} /> 2. Cámara y Color
          </button>
          <button
            type="button"
            className={`intz-step-pill ${step === 3 ? 'active' : ''}`}
            onClick={() => setStep(3)}
          >
            <KeyRound size={13} /> 3. Licencia (Acceso Abierto)
          </button>
        </div>

        <div className="intz-wizard-body">
          {step === 1 && (
            <div className="intz-step-pane" data-testid="onboarding-step-1">
              <p className="intz-step-lead">
                Elige cómo trabajas normalmente. Esto configura tu vista inicial, precisión de LUT y avisos de gamut — siempre podrás cambiarlo después.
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
                        <strong>{preset.title}</strong>
                        {selected && <span className="intz-badge-gold">Seleccionado</span>}
                      </div>
                      <p className="intz-profile-sub">{preset.subtitle}</p>
                      <ul className="intz-profile-list">
                        {preset.highlights.map((h) => (
                          <li key={h}>{h}</li>
                        ))}
                      </ul>
                    </button>
                  );
                })}
              </div>

              <div className="intz-env-box" data-testid="onboarding-env-probe">
                <div className="intz-env-header">
                  <span>Componentes detectados en este equipo (comprobación real)</span>
                  <button
                    type="button"
                    className="intz-btn-ghost-sm"
                    onClick={() => void runProbe()}
                    disabled={probingEnv}
                  >
                    <RefreshCw size={12} className={probingEnv ? 'spin' : ''} />
                    {probingEnv ? 'Comprobando…' : 'Volver a comprobar'}
                  </button>
                </div>

                {!envProbe ? (
                  <div className="intz-env-loading">
                    {probingEnv ? 'Detectando DaVinci Resolve, LibRaw, FFmpeg, OpenFX y Premiere…' : 'Sin puente de escritorio activo (modo navegador).'}
                  </div>
                ) : (
                  <div className="intz-env-list">
                    {envProbe.items.map((item) => (
                      <div key={item.id} className="intz-env-row">
                        <StatusIcon status={item.status} />
                        <div className="intz-env-info">
                          <div className="intz-env-row-top">
                            <strong>{item.label}</strong>
                            <span className={`intz-env-tag ${item.status}`}>{statusLabel(item.status)}</span>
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
                Define el punto de partida para tus proyectos nuevos. Si un clip trae metadatos de cámara en su nombre, la detección automática siempre tendrá prioridad.
              </p>

              <div className="intz-field-group">
                <label className="intz-field-label" htmlFor="intz-default-camera">
                  Cámara / espacio de color habitual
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
                      {opt.label} — {opt.hint}
                    </option>
                  ))}
                </select>
              </div>

              <div className="intz-field-group">
                <span className="intz-field-label">Precisión de LUT 3D por defecto (.cube)</span>
                <div className="intz-seg-row">
                  <button
                    type="button"
                    className={`intz-seg-btn ${defaultLutSize === 33 ? 'active' : ''}`}
                    onClick={() => setDefaultLutSize(33)}
                    data-testid="onboarding-lut-33"
                  >
                    <strong>33³ Rápida</strong>
                    <span>Menor tamaño · ideal para Premiere y lotes rápidos</span>
                  </button>
                  <button
                    type="button"
                    className={`intz-seg-btn ${defaultLutSize === 65 ? 'active' : ''}`}
                    onClick={() => setDefaultLutSize(65)}
                    data-testid="onboarding-lut-65"
                  >
                    <strong>65³ Máxima Precisión</strong>
                    <span>2.4× menos error en sombras Log · ideal para Resolve</span>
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
                    <strong>Normalizar referencias Wide-Gamut (Display P3 / Adobe RGB → Rec.709 D65)</strong>
                    <p>Evita sobresaturación sistemática al importar capturas de iPhone, MacBook o cámaras en Adobe RGB.</p>
                  </div>
                </label>

                <label className="intz-check-card">
                  <input
                    type="checkbox"
                    checked={skipSplash}
                    onChange={(e) => setSkipSplash(e.target.checked)}
                  />
                  <div>
                    <strong>Omitir intro animada al arrancar</strong>
                    <p>Abre directo en el espacio de trabajo (siempre puedes reproducirla desde Ayuda).</p>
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
                  <strong>Modalidad Acceso Abierto — Todas las funciones desbloqueadas</strong>
                  <p>
                    Actualmente INTENZA Color opera sin restricciones ni bloqueos. Si cuentas con un código firmado Ed25519 (Personal, Studio, Perpetua o Fundador), puedes activarlo ahora de forma 100% offline, o continuar libremente sin código.
                  </p>
                </div>
              </div>

              {licenseStatus?.active && licenseStatus.license ? (
                <div className="intz-license-active-card" data-testid="onboarding-license-active">
                  <div className="intz-license-active-top">
                    <span className="intz-badge-verified">
                      <ShieldCheck size={13} /> Ed25519 Verificada · {licenseStatus.planLabel}
                    </span>
                    <button
                      type="button"
                      className="intz-btn-ghost-sm"
                      onClick={() => void onDeactivateLicense()}
                    >
                      Desactivar licencia
                    </button>
                  </div>
                  <div className="intz-license-meta">
                    <div><span>Titular:</span> <strong>{licenseStatus.license.holder}</strong></div>
                    <div><span>ID:</span> <code>{licenseStatus.license.id}</code></div>
                    <div><span>Vigencia:</span> <strong>{licenseStatus.license.expiresAt ? licenseStatus.license.expiresAt.slice(0, 10) : 'Perpetua'}</strong></div>
                  </div>
                </div>
              ) : (
                <div className="intz-field-group">
                  <label className="intz-field-label" htmlFor="intz-wizard-license-input">
                    Código de licencia (opcional)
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
                      {activating ? 'Verificando…' : 'Activar código'}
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
                {PLAN_CARDS.map((p) => (
                  <div key={p.id} className="intz-plan-mini">
                    <strong>{p.label}</strong>
                    <span>{p.desc}</span>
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
            Omitir por ahora
          </button>

          <div className="intz-wizard-nav">
            {step > 1 && (
              <button
                type="button"
                className="intz-btn-secondary"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              >
                <ChevronLeft size={14} /> Anterior
              </button>
            )}
            {step < 3 ? (
              <button
                type="button"
                className="intz-btn-primary"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                data-testid="onboarding-next-btn"
              >
                Siguiente <ChevronRight size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="intz-btn-primary"
                onClick={handleFinish}
                data-testid="onboarding-finish-btn"
              >
                {licenseStatus?.active ? 'Guardar y comenzar' : 'Continuar en Acceso Abierto'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
