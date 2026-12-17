import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  Film,
  FolderOpen,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  buildPremiereLumetriPresetXml,
  PremiereEnvironmentStatus,
  PremiereLutSlot,
  sanitizePremiereName,
} from '../engine/premiereBridgeEngine';

interface PremiereExportModalProps {
  open: boolean;
  defaultName: string;
  hasSpatialOptics: boolean;
  compileCubeText: (cubeSize: 33 | 65) => string | null;
  onClose: () => void;
  onNotify?: (message: string, type?: 'success' | 'info' | 'error') => void;
}

export const PremiereExportModal: React.FC<PremiereExportModalProps> = ({
  open,
  defaultName,
  hasSpatialOptics,
  compileCubeText,
  onClose,
  onNotify,
}) => {
  const [tab, setTab] = useState<'lumetri' | 'native'>('lumetri');
  const [status, setStatus] = useState<PremiereEnvironmentStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [presetName, setPresetName] = useState(defaultName || 'INTENZA_Look');
  const [lutSlot, setLutSlot] = useState<PremiereLutSlot>('creative');
  const [cubeSize, setCubeSize] = useState<33 | 65>(33);
  const [lutIntensity, setLutIntensity] = useState(100);
  const [lastInstalledPath, setLastInstalledPath] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPresetName(defaultName || 'INTENZA_Look');
    setLastInstalledPath(null);
    void refreshStatus();
  }, [open, defaultName]);

  const refreshStatus = async () => {
    if (!window.electronAPI?.getPremiereStatus) return;
    setChecking(true);
    try {
      const st = await window.electronAPI.getPremiereStatus();
      setStatus(st);
    } finally {
      setChecking(false);
    }
  };

  if (!open) return null;

  const handleInstallLutToLumetri = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const cubeText = compileCubeText(cubeSize);
      if (!cubeText) {
        onNotify?.('No hay un grado activo para compilar a LUT .cube.', 'error');
        return;
      }
      const clean = sanitizePremiereName(presetName);
      const fileName = `${clean}_${cubeSize}cube.cube`;
      if (window.electronAPI?.installLutToPremiereLumetri) {
        const res = await window.electronAPI.installLutToPremiereLumetri({
          slot: lutSlot,
          fileName,
          content: cubeText,
        });
        if (!res.ok) {
          onNotify?.(res.error || 'No se pudo instalar la LUT en Lumetri.', 'error');
          return;
        }
        setLastInstalledPath(res.filePath ?? null);
        onNotify?.(
          `LUT instalada en Adobe Lumetri (${lutSlot === 'creative' ? 'Creative' : 'Technical'}): ${fileName}. Reinicia Premiere si no aparece en el menú.`,
          'success'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportPresetAndLut = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const cubeText = compileCubeText(cubeSize);
      const clean = sanitizePremiereName(presetName);
      const lutFileName = cubeText ? `${clean}_${cubeSize}cube.cube` : undefined;
      let installedLutPath: string | undefined;

      if (cubeText && window.electronAPI?.installLutToPremiereLumetri) {
        const lutRes = await window.electronAPI.installLutToPremiereLumetri({
          slot: lutSlot,
          fileName: lutFileName!,
          content: cubeText,
        });
        if (lutRes.ok && lutRes.filePath) {
          installedLutPath = lutRes.filePath;
          setLastInstalledPath(lutRes.filePath);
        }
      }

      const xml = buildPremiereLumetriPresetXml({
        presetName: presetName.trim() || clean,
        lutFileName,
        lutSlot,
        lutIntensity,
        description: `Generado por INTENZA Color (${cubeSize}³ ${lutSlot.toUpperCase()} LUT).`,
      });

      if (window.electronAPI?.exportPremierePreset) {
        const res = await window.electronAPI.exportPremierePreset({
          defaultName: `${clean}.prfpset`,
          xmlContent: xml,
        });
        if (!res.canceled && res.ok) {
          onNotify?.(
            installedLutPath
              ? `Preset .prfpset guardado y LUT instalada en Lumetri. Impórtalo en Premiere → Panel Efectos → Importar ajustes preestablecidos.`
              : `Preset .prfpset guardado correctamente.`,
            'success'
          );
        } else if (res.error) {
          onNotify?.(res.error, 'error');
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenNativePlugin = async () => {
    if (!window.electronAPI?.openPremierePluginInstaller) return;
    const res = await window.electronAPI.openPremierePluginInstaller();
    if (res.ok) {
      onNotify?.(res.message || 'Abierto instalador/guía del plugin nativo Premiere (.aex).', 'info');
    } else if (res.error) {
      onNotify?.(res.error, 'error');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Film size={14} style={{ color: '#a78bfa' }} />
            Adobe Premiere Pro — Puente y Plugin Nativo
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => void refreshStatus()}
              title="Volver a detectar Adobe Premiere Pro"
            >
              <RefreshCw size={12} className={checking ? 'spin' : ''} />
            </button>
            <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ gap: 10 }}>
          <div className="seg-group" style={{ width: '100%' }}>
            <button
              type="button"
              className={`seg-btn ${tab === 'lumetri' ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 11 }}
              onClick={() => setTab('lumetri')}
            >
              Nivel 1 · Lumetri Directo (.cube + .prfpset)
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === 'native' ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 11 }}
              onClick={() => setTab('native')}
            >
              Nivel 2 · Plugin Nativo GPU (.aex)
            </button>
          </div>

          {tab === 'lumetri' ? (
            <>
              <div className="pg-val-row">
                <div className="pg-val-head">
                  <span className={`pg-val-dot ${status?.premiereRunning ? 'ok' : status?.premiereInstalled || status?.mediaCoreExists ? 'warn' : 'off'}`} />
                  <strong>
                    {status?.premiereRunning
                      ? status.activeProjectName
                        ? `Adobe Premiere Pro abierto · Proyecto: ${status.activeProjectName}`
                        : 'Adobe Premiere Pro detectado (en ejecución)'
                      : status?.premiereInstalled || status?.mediaCoreExists
                        ? 'Adobe Premiere Pro / Lumetri detectado (cerrado)'
                        : 'Carpeta de usuario Adobe Lumetri lista'}
                  </strong>
                </div>
                <span className="pg-hint-text" style={{ wordBreak: 'break-all' }}>
                  Destino LUT:{' '}
                  {lutSlot === 'creative'
                    ? status?.creativeLutDir || status?.userCreativeLutDir || '%APPDATA%\\Adobe\\Common\\LUTs\\Creative'
                    : status?.technicalLutDir || status?.userTechnicalLutDir || '%APPDATA%\\Adobe\\Common\\LUTs\\Technical'}
                </span>
                <span className="pg-hint-text" style={{ marginTop: 2 }}>
                  Cómo aplicarlo en Premiere: pulsa <strong>Instalar LUT en Lumetri</strong> → en Premiere abre <strong>Color de Lumetri → Creativo → Look</strong> (o importa el <code>.prfpset</code> en el panel Efectos).
                </span>
              </div>

              <div className="field-row">
                <span className="field-label-row">Nombre del Look / Preset</span>
                <input
                  type="text"
                  className="text-input"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder="Ej. INTENZA_Kodak250D"
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="field-row">
                  <span className="field-label-row">Carpeta Lumetri</span>
                  <select
                    className="select-input"
                    value={lutSlot}
                    onChange={(e) => setLutSlot(e.target.value as PremiereLutSlot)}
                  >
                    <option value="creative">Creative (Look creativo)</option>
                    <option value="technical">Technical (Input CST Log→709)</option>
                  </select>
                </div>
                <div className="field-row">
                  <span className="field-label-row">Precisión LUT 3D</span>
                  <select
                    className="select-input"
                    value={cubeSize}
                    onChange={(e) => setCubeSize(Number(e.target.value) as 33 | 65)}
                  >
                    <option value={33}>33³ (Estándar rápido)</option>
                    <option value={65}>65³ (Máxima precisión sombras)</option>
                  </select>
                </div>
              </div>

              <div className="slider-row">
                <div className="slider-head">
                  <span>Intensidad en Preset Lumetri</span>
                  <span className="slider-val">{lutIntensity}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={0}
                  max={200}
                  value={lutIntensity}
                  onChange={(e) => setLutIntensity(Number(e.target.value))}
                  onDoubleClick={() => setLutIntensity(100)}
                />
              </div>

              {hasSpatialOptics && (
                <div className="ps-look-warning">
                  <span>
                    Nota: Lumetri aplica el 100% de tu color (Film Engine, Print, Match, CST), pero los efectos espaciales GPU (Halación, Bloom, Grano PCG32) requieren el <strong>Plugin Nativo .aex (Nivel 2)</strong>.
                  </span>
                </div>
              )}

              {lastInstalledPath && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: '#8ce3a7' }}>
                  <CheckCircle2 size={13} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    Instalado: {lastInstalledPath}
                  </span>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => window.electronAPI?.showInFolder(lastInstalledPath)}
                  >
                    Abrir carpeta
                  </button>
                </div>
              )}

              <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => void handleInstallLutToLumetri()}
                >
                  <Sparkles size={13} /> {busy ? 'Compilando…' : 'Instalar LUT en Lumetri'}
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => void handleExportPresetAndLut()}
                >
                  <Download size={13} /> Exportar .prfpset + LUT
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="pg-val-row">
                <div className="pg-val-head">
                  <span className={`pg-val-dot ${status?.nativePluginInstalled ? 'ok' : 'warn'}`} />
                  <strong>
                    {status?.nativePluginInstalled
                      ? 'IntenzaColor.aex instalado en Adobe MediaCore'
                      : 'IntenzaColor.aex aún no instalado en MediaCore'}
                  </strong>
                </div>
                <span className="pg-hint-text" style={{ wordBreak: 'break-all' }}>
                  Carpeta MediaCore: {status?.mediaCorePluginDir || 'C:\\Program Files\\Adobe\\Common\\Plug-ins\\7.0\\MediaCore'}
                </span>
              </div>

              <div className="pg-val-row">
                <div className="pg-val-head">
                  <Cpu size={12} style={{ color: 'var(--intenza-yellow)' }} />
                  <strong>INTENZA Color Engine · C++17 + CUDA Mercury Playback Engine</strong>
                </div>
                <span className="pg-hint-text">
                  Comparte el 100% del motor fotoquímico/óptico CUDA de INTENZA Color: 14 perfiles Film/Print, 13 CSTs Log, Halación, Bloom, Grano PCG32 y Gate Weave en 32-bit float BGRA.
                </span>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%' }}
                onClick={() => void handleOpenNativePlugin()}
              >
                <FolderOpen size={13} />
                {status?.nativeInstallerAvailable
                  ? 'Instalar IntenzaColor.aex en Premiere Pro'
                  : 'Abrir guía de compilación SDK / carpeta MediaCore'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
