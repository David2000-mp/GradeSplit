import React from 'react';
import type { PremiereEnvironmentStatus } from '../engine/premiereBridgeEngine';

/** Live Adobe Premiere Pro link indicator in the INTENZA Color top bar (right next to Resolve). */
export const PremiereIndicator: React.FC<{
  status: PremiereEnvironmentStatus | null;
  onClick: () => void;
}> = ({ status, onClick }) => {
  const running = Boolean(status?.premiereRunning);
  const installed = Boolean(status?.premiereInstalled || status?.mediaCoreExists);
  const proj = status?.activeProjectName || null;

  const detail = running
    ? [
        'Adobe Premiere Pro abierto',
        status?.activeProjectPath ? `Proyecto: ${status.activeProjectPath}` : null,
        'Haz clic para enviar tu LUT (.cube) directo a Lumetri o exportar preset .prfpset.',
      ]
        .filter(Boolean)
        .join('\n')
    : installed
      ? 'Adobe Premiere Pro instalado (cerrado). Haz clic para exportar LUTs a Lumetri.'
      : 'Adobe Premiere Pro no detectado.';

  return (
    <button
      type="button"
      className={`resolve-ind premiere-ind ${running ? 'ok' : installed ? 'warn' : 'off'}`}
      onClick={onClick}
      title={detail}
      style={{ cursor: 'pointer' }}
    >
      <span className="resolve-ind-dot" />
      <span className="resolve-ind-name">Premiere</span>
      <span className="resolve-ind-clip">
        {running ? (proj || 'Abierto') : installed ? 'Listo' : 'Cerrado'}
      </span>
    </button>
  );
};
