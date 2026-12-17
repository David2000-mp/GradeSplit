import React from 'react';
import type { PremiereEnvironmentStatus } from '../engine/premiereBridgeEngine';

/** Live Adobe Premiere Pro link indicator in the INTENZA Color top bar (right next to Resolve). */
export const PremiereIndicator: React.FC<{
  status: PremiereEnvironmentStatus | null;
  onClick: () => void;
}> = ({ status, onClick }) => {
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
        'Haz clic para jalar el clip del timeline o enviar tu look en vivo a Lumetri.',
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
    <button
      type="button"
      className={`resolve-ind premiere-ind ${cepConnected || running ? 'ok' : installed ? 'warn' : 'off'}`}
      onClick={onClick}
      title={detail}
      style={{ cursor: 'pointer' }}
    >
      <span className="resolve-ind-dot" />
      <span className="resolve-ind-name">{cepConnected ? 'Premiere Live' : 'Premiere'}</span>
      <span className="resolve-ind-clip">
        {liveClip ? liveClip : running ? (proj || 'Abierto') : installed ? 'Listo' : 'Cerrado'}
      </span>
    </button>
  );
};
