import React from 'react';
import type { PremiereEnvironmentStatus } from '../engine/premiereBridgeEngine';

/** Live Adobe Premiere Pro link indicator + Auto-Follow toggle in the INTENZA Color top bar. */
export const PremiereIndicator: React.FC<{
  status: PremiereEnvironmentStatus | null;
  follow?: boolean;
  onToggleFollow?: () => void;
  onClick: () => void;
}> = ({ status, follow = false, onToggleFollow, onClick }) => {
  const cepConnected = Boolean(status?.cepConnected);
  const running = Boolean(status?.premiereRunning);
  const installed = Boolean(status?.premiereInstalled || status?.mediaCoreExists);
  const liveClip = cepConnected ? status?.liveClipName || null : null;
  const proj = status?.activeProjectName || null;

  const detail = cepConnected
    ? [
        'Adobe Premiere Pro — Puente CEP en vivo conectado',
        proj ? `Proyecto: ${proj}` : null,
        liveClip ? `Clip activo: ${liveClip}` : null,
        'Haz clic para abrir el puente Premiere Pro o activa "Siguiendo" para cargar cada clip automáticamente.',
      ]
        .filter(Boolean)
        .join('\n')
    : running
      ? [
          'Adobe Premiere Pro abierto',
          status?.activeProjectPath ? `Proyecto: ${status.activeProjectPath}` : null,
          status?.cepInstalled
            ? 'Abre en Premiere: Ventana → Extensiones → INTENZA Color para puente en vivo.'
            : 'Haz clic para instalar la extensión CEP o enviar LUTs directo a Lumetri.',
        ]
          .filter(Boolean)
          .join('\n')
      : installed
        ? 'Adobe Premiere Pro instalado (cerrado). Haz clic para configurar extensión CEP o exportar LUTs.'
        : 'Adobe Premiere Pro no detectado.';

  return (
    <div className={`resolve-ind premiere-ind ${cepConnected || running ? 'ok' : installed ? 'warn' : 'off'}`} title={detail}>
      <button
        type="button"
        onClick={onClick}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          background: 'transparent',
          border: 'none',
          color: 'inherit',
          padding: 0,
          cursor: 'pointer',
          font: 'inherit',
        }}
      >
        <span className="resolve-ind-dot" />
        <span className="resolve-ind-name">{cepConnected ? 'Premiere Live' : 'Premiere'}</span>
        <span className="resolve-ind-clip">
          {liveClip ? liveClip : running ? (proj || 'Abierto') : installed ? 'Listo' : 'Cerrado'}
        </span>
      </button>
      {cepConnected && onToggleFollow && (
        <button
          type="button"
          className={`resolve-ind-follow ${follow ? 'on' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFollow();
          }}
          title={
            follow
              ? 'Siguiendo el clip activo en Adobe Premiere Pro (clic para pausar)'
              : 'Activar seguimiento automático del clip en Premiere Pro'
          }
        >
          {follow ? 'Siguiendo' : 'Seguir'}
        </button>
      )}
    </div>
  );
};
