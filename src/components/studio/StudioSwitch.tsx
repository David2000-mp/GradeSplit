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
  <div className="pg-sec-head" style={{ gap: 6 }}>
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        minWidth: 0,
        flex: 1,
        overflow: 'hidden',
      }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {title}
      </span>
      {badge && (
        <span
          style={{
            fontSize: 8.5,
            padding: '1px 4px',
            borderRadius: 4,
            background: 'rgba(139, 92, 246, 0.16)',
            color: '#c4b5fd',
            fontWeight: 600,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          {badge}
        </span>
      )}
    </span>
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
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
