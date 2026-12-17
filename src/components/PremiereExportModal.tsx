import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCopy,
  Cpu,
  Download,
  Film,
  FolderOpen,
  Play,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  buildPremiereLumetriPresetXml,
  PremiereEnvironmentStatus,
  PremiereLutSlot,
  PremiereProjectClip,
  sanitizePremiereName,
} from '../engine/premiereBridgeEngine';

interface PremiereExportModalProps {
  open: boolean;
  defaultName: string;
  hasActiveGrade: boolean;
  hasSpatialOptics: boolean;
  lumetriSliders?: {
    exposure?: number;
    contrast?: number;
    highlights?: number;
    shadows?: number;
    temperature?: number;
    tint?: number;
    saturation?: number;
  };
  compileCubeText: (cubeSize: 33 | 65) => string | null;
  onLoadVideoByPath?: (filePath: string) => void;
  onOpenVideoDialog?: () => void;
  onClose: () => void;
  onNotify?: (message: string, type?: 'success' | 'info' | 'error') => void;
}

function fmtSizeMb(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(0)} MB`;
}

export const PremiereExportModal: React.FC<PremiereExportModalProps> = ({
  open,
  defaultName,
  hasActiveGrade,
  hasSpatialOptics,
  lumetriSliders,
  compileCubeText,
  onLoadVideoByPath,
  onOpenVideoDialog,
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

  // Live Premiere Pro project clips (.prproj reader)
  const [projectClips, setProjectClips] = useState<PremiereProjectClip[]>([]);
  const [clipsProjectName, setClipsProjectName] = useState<string | null>(null);
  const [siblingProjects, setSiblingProjects] = useState<Array<{ name: string; filePath: string }>>([]);
  const [selectedPrprojPath, setSelectedPrprojPath] = useState<string>('');
  const [loadingClips, setLoadingClips] = useState(false);
  const [installingCep, setInstallingCep] = useState(false);
  const [appliedLiveCep, setAppliedLiveCep] = useState(false);
  const [syncEditableSliders, setSyncEditableSliders] = useState(false);

  const refreshStatusAndClips = async () => {
    setChecking(true);
    setLoadingClips(true);
    try {
      const [st, clipRes] = await Promise.all([
        window.electronAPI?.getPremiereStatus?.() ?? Promise.resolve(null),
        window.electronAPI?.getPremiereProjectClips?.() ?? Promise.resolve(null),
      ]);
      if (st) setStatus(st);
      if (clipRes) {
        setProjectClips(clipRes.clips ?? []);
        setClipsProjectName(clipRes.projectName ?? null);
        setSiblingProjects(clipRes.siblingProjects ?? []);
        setSelectedPrprojPath(clipRes.projectPath ?? '');
      }
    } finally {
      setChecking(false);
      setLoadingClips(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setPresetName(defaultName || 'INTENZA_Look');
    setLastInstalledPath(null);
    void refreshStatusAndClips();
  }, [open, defaultName]);

  const handleSelectSiblingPrproj = async (prprojPath: string) => {
    setSelectedPrprojPath(prprojPath);
    if (!prprojPath || !window.electronAPI?.readPremierePrprojClips) return;
    setLoadingClips(true);
    try {
      const res = await window.electronAPI.readPremierePrprojClips(prprojPath);
      if (res?.ok) {
        setProjectClips(res.clips ?? []);
        setClipsProjectName(res.projectName ?? null);
      }
    } finally {
      setLoadingClips(false);
    }
  };

  if (!open) return null;

  const copyPathToClipboard = async (filePath: string) => {
    if (window.electronAPI?.writeClipboardText) {
      await window.electronAPI.writeClipboardText(filePath);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(filePath);
    }
    onNotify?.('Ruta .cube copiada. En Premiere: Lumetri → Creativo → Look → Examinar → Ctrl+V.', 'success');
  };

  const handleInstallLutToLumetri = async () => {
    if (busy) return;
    if (!hasActiveGrade) {
      onNotify?.('Primero carga un clip de Premiere o un video para generar tu look.', 'info');
      return;
    }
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
          intensity: lutIntensity,
          lumetriSliders: syncEditableSliders ? lumetriSliders : undefined,
        });
        if (!res.ok) {
          onNotify?.(res.error || 'No se pudo instalar la LUT en Lumetri.', 'error');
          return;
        }
        setLastInstalledPath(res.filePath ?? null);
        setAppliedLiveCep(Boolean(res.appliedLiveViaCep));
        onNotify?.(
          res.appliedLiveViaCep
            ? `Look enviado y aplicado EN VIVO en Premiere Pro (${fileName}).`
            : `LUT instalada en Adobe Lumetri y ruta copiada al portapapeles. Pégala (Ctrl+V) en Lumetri → Examinar para aplicarla sin reiniciar Premiere.`,
          'success'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportPresetAndLut = async () => {
    if (busy) return;
    if (!hasActiveGrade) {
      onNotify?.('Primero carga un clip de Premiere o un video para exportar el preset.', 'info');
      return;
    }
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

  const handleInstallCep = async () => {
    if (installingCep || !window.electronAPI?.installPremiereCepExtension) return;
    setInstallingCep(true);
    try {
      const res = await window.electronAPI.installPremiereCepExtension();
      if (res.ok) {
        onNotify?.(res.message || 'Extensión CEP instalada en Adobe Premiere Pro.', 'success');
        await refreshStatusAndClips();
      } else {
        onNotify?.(res.error || 'No se pudo instalar la extensión CEP.', 'error');
      }
    } finally {
      setInstallingCep(false);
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
      <div className="modal-card" style={{ maxWidth: 540, maxHeight: '88vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <Film size={14} style={{ color: '#a78bfa' }} />
            Adobe Premiere Pro — Puente y Lumetri
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => void refreshStatusAndClips()}
              title="Volver a detectar Adobe Premiere Pro y recargar clips"
            >
              <RefreshCw size={12} className={checking ? 'spin' : ''} />
            </button>
            <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ gap: 10, overflowY: 'auto' }}>
          <div className="seg-group" style={{ width: '100%' }}>
            <button
              type="button"
              className={`seg-btn ${tab === 'lumetri' ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 11 }}
              onClick={() => setTab('lumetri')}
            >
              Nivel 1 · Clips &amp; Lumetri (.cube / .prfpset)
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
                    ? status?.userCreativeLutDir || '%APPDATA%\\Adobe\\Common\\LUTs\\Creative'
                    : status?.userTechnicalLutDir || '%APPDATA%\\Adobe\\Common\\LUTs\\Technical'}
                </span>
              </div>

              {/* CEP Live Bridge Panel Status & 1-Click Installer */}
              <div
                className="pg-val-row"
                style={{
                  borderColor: status?.cepConnected ? 'rgba(54,211,124,0.35)' : 'rgba(167,139,250,0.32)',
                  background: status?.cepConnected ? 'rgba(54,211,124,0.06)' : 'rgba(167,139,250,0.05)',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div className="pg-val-head">
                    <span className={`pg-val-dot ${status?.cepConnected ? 'ok' : status?.cepInstalled ? 'warn' : 'off'}`} />
                    <strong style={{ fontSize: 11 }}>
                      {status?.cepConnected
                        ? `Puente CEP en vivo conectado${status.liveSequenceName ? ` · ${status.liveSequenceName}` : ''}`
                        : status?.cepInstalled
                          ? 'Extensión CEP instalada (abre Ventana → Extensiones → INTENZA Color en Premiere)'
                          : 'Puente en vivo dentro de Premiere Pro (Extensión CEP)'}
                    </strong>
                  </div>
                  {!status?.cepConnected && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ height: 24, fontSize: 10.5, padding: '0 9px', flexShrink: 0 }}
                      disabled={installingCep}
                      onClick={() => void handleInstallCep()}
                    >
                      {installingCep ? 'Instalando…' : status?.cepInstalled ? 'Reinstalar CEP' : 'Instalar en Premiere (1 clic)'}
                    </button>
                  )}
                </div>
                {status?.cepConnected && status.liveClipFilePath && onLoadVideoByPath ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span className="pg-hint-text" style={{ color: '#c4f5d6' }}>
                      Clip en cabezal: <strong>{status.liveClipName || 'Clip'}</strong> ({Number(status.livePlayheadSec || 0).toFixed(1)}s)
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ height: 24, fontSize: 10.5, padding: '0 9px' }}
                      onClick={() => onLoadVideoByPath(status.liveClipFilePath!)}
                    >
                      <Play size={10} /> Jalar clip del timeline
                    </button>
                  </div>
                ) : (
                  <span className="pg-hint-text">
                    {status?.cepConnected
                      ? 'Al pulsar "Instalar LUT en Lumetri", el color se enviará y aplicará automáticamente al clip activo en Premiere.'
                      : 'Instala el panel "INTENZA Color" dentro de Adobe Premiere Pro para jalar clips del timeline y aplicar Lumetri en 1 clic sin reiniciar.'}
                  </span>
                )}
              </div>

              {/* Live Project Clips from open Adobe Premiere Pro .prproj */}
              <div className="pg-val-row" style={{ gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <strong style={{ fontSize: 11 }}>
                    1. Jalar clip desde Premiere {clipsProjectName ? `(${clipsProjectName})` : ''}
                  </strong>
                  <div style={{ display: 'flex', gap: 5 }}>
                    {siblingProjects.length > 1 && (
                      <select
                        className="select-input"
                        style={{ height: 24, fontSize: 10.5, padding: '0 6px', maxWidth: 160 }}
                        value={selectedPrprojPath}
                        onChange={(e) => void handleSelectSiblingPrproj(e.target.value)}
                        title="Cambiar proyecto .prproj de la carpeta"
                      >
                        {siblingProjects.map((sp) => (
                          <option key={sp.filePath} value={sp.filePath}>
                            {sp.name}.prproj
                          </option>
                        ))}
                      </select>
                    )}
                    {onOpenVideoDialog && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ height: 24, fontSize: 10.5, padding: '0 8px' }}
                        onClick={onOpenVideoDialog}
                      >
                        <FolderOpen size={11} /> Abrir video…
                      </button>
                    )}
                  </div>
                </div>

                {loadingClips ? (
                  <span className="pg-hint-text">Leyendo clips del proyecto .prproj…</span>
                ) : projectClips.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 148, overflowY: 'auto' }}>
                    {projectClips.map((c) => (
                      <div
                        key={c.filePath}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '4px 7px',
                          borderRadius: 6,
                          background: 'rgba(255,255,255,0.03)',
                          border: '1px solid rgba(255,255,255,0.07)',
                        }}
                      >
                        <Film size={11} style={{ color: '#a78bfa', flexShrink: 0 }} />
                        <span
                          style={{
                            flex: 1,
                            fontSize: 11,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={c.filePath}
                        >
                          {c.name}
                        </span>
                        <span style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}>
                          {fmtSizeMb(c.size)}
                        </span>
                        {onLoadVideoByPath && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            style={{ height: 22, fontSize: 10, padding: '0 8px' }}
                            onClick={() => onLoadVideoByPath(c.filePath)}
                          >
                            <Play size={10} /> Cargar
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <span className="pg-hint-text">
                    {status?.premiereRunning
                      ? 'Guarda tu proyecto en Premiere (Ctrl+S) para listar sus clips aquí, elige otro .prproj arriba, o abre cualquier video con "Abrir video…".'
                      : 'Abre un proyecto en Premiere Pro o usa "Abrir video…" para cargar un clip de tu PC.'}
                  </span>
                )}
              </div>

              {/* Step 2: Export / Send Look to Lumetri */}
              <div className="field-row">
                <span className="field-label-row">2. Nombre del Look / Preset para Lumetri</span>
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
                    <option value="technical">Technical / Input (CST Log→709)</option>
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

              {status?.cepConnected && (
                <label className="paste-attr-row" style={{ cursor: 'pointer', padding: '6px 8px' }}>
                  <input
                    type="checkbox"
                    checked={syncEditableSliders}
                    onChange={(e) => setSyncEditableSliders(e.target.checked)}
                  />
                  <span className="paste-attr-info">
                    <strong>Sincronizar sliders editables en Lumetri</strong>
                    <span>Envía también Exposición, Contraste, Sombras, Altas, Temp/Tinte y Saturación como controles editables en Premiere.</span>
                  </span>
                </label>
              )}

              {!hasActiveGrade && (
                <div className="ps-look-warning">
                  <span>
                    Carga primero un clip arriba (desde Premiere o desde disco) para activar la exportación de LUT / preset Lumetri.
                  </span>
                </div>
              )}

              {hasSpatialOptics && (
                <div className="ps-look-warning">
                  <span>
                    Nota: Lumetri aplica el 100% de tu color (Film Engine, Print, Match, CST), pero efectos espaciales GPU (Halación, Bloom, Grano PCG32) requieren el <strong>Plugin Nativo .aex (Nivel 2)</strong>.
                  </span>
                </div>
              )}

              {lastInstalledPath && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'rgba(140, 227, 167, 0.08)',
                    border: '1px solid rgba(140, 227, 167, 0.28)',
                    fontSize: 10.5,
                    color: '#a7f3c0',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <CheckCircle2 size={13} style={{ flexShrink: 0 }} />
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {appliedLiveCep ? 'Enviado EN VIVO a Premiere Pro: ' : 'Instalado y ruta copiada: '}
                      {lastInstalledPath}
                    </span>
                  </div>
                  <div style={{ color: 'var(--text-secondary)', fontSize: 10.5, lineHeight: 1.4 }}>
                    <strong>Sin reiniciar Premiere:</strong> abre <strong>Color de Lumetri → {lutSlot === 'creative' ? 'Creativo → Look' : 'Corrección básica → LUT de entrada'} → Examinar…</strong>, pega (<code>Ctrl+V</code>) y pulsa <code>Enter</code>.
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="text-link"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      onClick={() => void copyPathToClipboard(lastInstalledPath)}
                    >
                      <ClipboardCopy size={11} /> Copiar ruta .cube
                    </button>
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => window.electronAPI?.showInFolder(lastInstalledPath)}
                    >
                      Abrir carpeta
                    </button>
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  disabled={busy || !hasActiveGrade}
                  onClick={() => void handleInstallLutToLumetri()}
                >
                  <Sparkles size={13} /> {busy ? 'Compilando…' : 'Instalar LUT en Lumetri'}
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ flex: 1 }}
                  disabled={busy || !hasActiveGrade}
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
