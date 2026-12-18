import React, { useEffect, useRef, useState } from 'react';

export const SPLASH_PREF_KEY = 'intenza_skip_splash_v1';

export type BrandIntroPreset = 'none' | 'darkfire' | 'darkmono' | 'yellow' | 'stinger';

export const BRAND_VIDEO_URLS: Record<Exclude<BrandIntroPreset, 'none'>, string> = {
  darkfire: './brand/logo-reveal-darkfire.mp4',
  darkmono: './brand/logo-reveal-darkmono.mp4',
  yellow: './brand/logo-reveal-yellow.mp4',
  stinger: './brand/stinger-transition.mp4',
};

export const BRAND_LOADER_URL = './brand/isotipo-loop-darkfire.mp4';

export function isSplashDisabled(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SPLASH_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSplashDisabled(disabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (disabled) localStorage.setItem(SPLASH_PREF_KEY, '1');
      else localStorage.removeItem(SPLASH_PREF_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

interface IntenzaSplashOverlayProps {
  onFinish: () => void;
}

/**
 * Lightweight skippable startup splash using the official 98 KB INTENZA DarkFire reveal.
 * Automatically fades out on video end or 3.2 s safety timeout; click or Esc skips immediately.
 */
export const IntenzaSplashOverlay: React.FC<IntenzaSplashOverlayProps> = ({ onFinish }) => {
  const [fading, setFading] = useState(false);
  const [skipFuture, setSkipFuture] = useState(false);
  const finishedRef = useRef(false);

  const dismiss = (persistSkip?: boolean) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    if (persistSkip ?? skipFuture) setSplashDisabled(true);
    setFading(true);
    window.setTimeout(onFinish, 240);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
        dismiss();
      }
    };
    window.addEventListener('keydown', onKey);
    const safety = window.setTimeout(() => dismiss(), 3400);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(safety);
    };
  }, []);

  return (
    <div
      onClick={() => dismiss()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: '#171717',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: fading ? 0 : 1,
        transition: 'opacity 240ms ease',
        cursor: 'pointer',
        userSelect: 'none',
      }}
    >
      <video
        src="./brand/logo-reveal-darkfire.mp4"
        autoPlay
        muted
        playsInline
        onEnded={() => dismiss()}
        onError={() => dismiss()}
        style={{
          width: 'min(540px, 76vw)',
          maxHeight: '60vh',
          borderRadius: 12,
          objectFit: 'contain',
          pointerEvents: 'none',
        }}
      />
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          bottom: 24,
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          fontSize: 11,
          color: '#9a9a9a',
        }}
      >
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={skipFuture}
            onChange={(e) => {
              setSkipFuture(e.target.checked);
              setSplashDisabled(e.target.checked);
            }}
          />
          No mostrar al iniciar
        </label>
        <button
          type="button"
          className="btn btn-sm"
          style={{ padding: '3px 10px', fontSize: 10.5 }}
          onClick={() => dismiss()}
        >
          Saltar (Esc)
        </button>
      </div>
    </div>
  );
};

interface IntenzaBrandLoaderProps {
  label: string;
  sublabel?: string;
  onCancel?: () => void;
}

/**
 * Compact branded progress pill using the 49 KB INTENZA Isotipo DarkFire loop.
 */
export const IntenzaBrandLoader: React.FC<IntenzaBrandLoaderProps> = ({
  label,
  sublabel,
  onCancel,
}) => (
  <div
    role="status"
    aria-live="polite"
    style={{
      position: 'fixed',
      right: 18,
      bottom: 20,
      zIndex: 8500,
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '8px 12px',
      borderRadius: 10,
      background: 'rgba(23, 23, 23, 0.96)',
      border: '1px solid rgba(255, 196, 0, 0.35)',
      boxShadow: '0 10px 28px rgba(0, 0, 0, 0.5)',
      maxWidth: 360,
    }}
  >
    <video
      src={BRAND_LOADER_URL}
      autoPlay
      loop
      muted
      playsInline
      style={{
        width: 34,
        height: 34,
        borderRadius: 7,
        objectFit: 'cover',
        background: '#111',
        flexShrink: 0,
      }}
    />
    <div style={{ minWidth: 0, flex: 1 }}>
      <div style={{ fontSize: 11.5, fontWeight: 600, color: '#f3f3f3', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {label}
      </div>
      {sublabel && (
        <div style={{ fontSize: 10, color: '#a3a3a3', marginTop: 1 }}>{sublabel}</div>
      )}
    </div>
    {onCancel && (
      <button
        type="button"
        className="btn btn-sm"
        style={{ padding: '2px 8px', fontSize: 10, borderColor: '#F04424', color: '#F04424' }}
        onClick={onCancel}
      >
        Cancelar
      </button>
    )}
  </div>
);
