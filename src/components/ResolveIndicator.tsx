import React from 'react';
import { Link2 } from 'lucide-react';
import { DaVinciBridgeStatus } from '../types';

/** One place for the DaVinci Resolve link: state, active clip/timecode/version and the app-wide follow toggle. */
export const ResolveIndicator: React.FC<{
  status: DaVinciBridgeStatus | null;
  follow: boolean;
  onToggleFollow: () => void;
}> = ({ status, follow, onToggleFollow }) => {
  const connected = Boolean(status?.connected);
  const running = Boolean(status?.processRunning);
  const clip = status?.clipName ? status.clipName.replace(/\.[^.]+$/, '') : null;
  const detail = connected
    ? [status?.projectName, status?.timelineName, status?.clipName, status?.timecode, status?.currentVersion && `Versión: ${status.currentVersion}`]
        .filter(Boolean)
        .join('\n')
    : running
      ? 'Resolve está abierto pero no acepta scripts. Activa Preferencias › Sistema › General › Scripting externo = Local.'
      : 'DaVinci Resolve no está abierto.';

  return (
    <div className={`resolve-ind ${connected ? 'ok' : running ? 'warn' : 'off'}`} title={detail}>
      <span className="resolve-ind-dot" />
      <span className="resolve-ind-name">Resolve</span>
      {connected && clip && (
        <span className="resolve-ind-clip">
          {clip}
          {status?.timecode ? <span className="resolve-ind-tc">{status.timecode}</span> : null}
        </span>
      )}
      {!connected && <span className="resolve-ind-clip">{running ? 'Sin scripting' : 'Cerrado'}</span>}
      <button
        className={`resolve-ind-follow ${follow ? 'on' : ''}`}
        onClick={onToggleFollow}
        aria-pressed={follow}
        title={
          follow
            ? 'Siguiendo Resolve: INTENZA Color carga el clip y el cuadro que estás viendo. Clic para dejar de seguir.'
            : 'Seguir Resolve: carga automáticamente el clip y el cuadro que estás viendo en Resolve.'
        }
      >
        <Link2 size={11} />
        {follow ? 'Siguiendo' : 'Seguir'}
      </button>
    </div>
  );
};
