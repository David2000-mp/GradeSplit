import React from 'react';
import { RotateCcw } from 'lucide-react';

export const StudioSwitch: React.FC<{
  checked: boolean;
  onChange: (v: boolean) => void;
}> = ({ checked, onChange }) => (
  <label className="switch" onClick={(e) => e.stopPropagation()}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span className="switch-track" />
  </label>
);

export const StudioSectionHeader: React.FC<{
  title: string;
  badge?: string;
  enabled?: boolean;
  onToggle?: (v: boolean) => void;
  onReset?: () => void;
  resetTitle?: string;
}> = ({ title, badge, enabled, onToggle, onReset, resetTitle }) => (
  <div className="pg-sec-head">
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {title}
      {badge && (
        <span
          style={{
            fontSize: 9,
            padding: '1px 5px',
            borderRadius: 4,
            background: 'rgba(139, 92, 246, 0.16)',
            color: '#c4b5fd',
            fontWeight: 600,
          }}
        >
          {badge}
        </span>
      )}
    </span>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {onReset && (
        <button className="text-link" onClick={onReset} title={resetTitle ?? `Restablecer ${title}`}>
          <RotateCcw size={10} />
        </button>
      )}
      {onToggle !== undefined && enabled !== undefined && (
        <StudioSwitch checked={enabled} onChange={onToggle} />
      )}
    </div>
  </div>
);
