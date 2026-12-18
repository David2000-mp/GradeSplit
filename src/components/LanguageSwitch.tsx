import React from 'react';
import { useI18n, type Lang } from '../i18n';

const OPTIONS: Array<{ id: Lang; label: string }> = [
  { id: 'es', label: 'ES' },
  { id: 'en', label: 'EN' },
];

/** Compact ES | EN selector (explicit choice only; the default stays Spanish). */
export const LanguageSwitch: React.FC = () => {
  const { lang, t, setLang } = useI18n();
  return (
    <div className="seg-group" role="group" aria-label={t('lang.switchLabel')} data-testid="language-switch">
      {OPTIONS.map((o) => (
        <button
          key={o.id}
          type="button"
          className={`seg-btn ${lang === o.id ? 'active' : ''}`}
          style={{ padding: '2px 8px', fontSize: 11 }}
          aria-pressed={lang === o.id}
          onClick={() => setLang(o.id)}
          data-testid={`language-${o.id}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
};
