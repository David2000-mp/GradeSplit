import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Download,
  GitBranch,
  History,
  Layers,
  Link2,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  AlertTriangle,
} from 'lucide-react';
import {
  DaVinciBridgeApplyResult,
  DaVinciBridgeStatus,
  DaVinciSendMode,
  DaVinciSyncRecord,
} from '../types';

interface DaVinciBridgeBarProps {
  status: DaVinciBridgeStatus | null;
  isChecking: boolean;
  isSending: boolean;
  currentGradeHash: string;
  lastSyncedHash: string | null;
  lastResult: DaVinciBridgeApplyResult | null;
  history: DaVinciSyncRecord[];
  albumName: string;
  autoFollowClip: boolean;
  onToggleAutoFollowClip: () => void;
  onPullActiveClip: () => void;
  onRefreshStatus: () => void;
  onSend: (mode: DaVinciSendMode) => void;
  onRestorePrevious: () => void;
  onCaptureTemplate: () => void;
}

export const DaVinciBridgeBar: React.FC<DaVinciBridgeBarProps> = ({
  status,
  isChecking,
  isSending,
  currentGradeHash,
  lastSyncedHash,
  lastResult,
  history,
  albumName,
  autoFollowClip,
  onToggleAutoFollowClip,
  onPullActiveClip,
  onRefreshStatus,
  onSend,
  onRestorePrevious,
  onCaptureTemplate,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen && !historyOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setHistoryOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [menuOpen, historyOpen]);

  const connected = Boolean(status?.connected);
  const procRunning = Boolean(status?.processRunning);
  const isSynced = Boolean(lastSyncedHash && lastSyncedHash === currentGradeHash);
  const hasPreviousVersion = Boolean(
    lastResult?.previousVersion || history.find((h) => h.previousVersion)?.previousVersion
  );

  const dotClass = connected ? 'ok' : procRunning ? 'warn' : 'off';

  // Explicit Mode & Verification Badges (Section 6)
  const modeChip =
    lastResult?.ok && lastResult.mode === 'apply_master_lut'
      ? { label: 'MASTER LUT — 1 nodo', cls: 'mode-master' }
      : status?.isModularGraph || (lastResult?.ok && lastResult.mode !== 'apply_master_lut')
        ? { label: `MODULAR DRX — ${status?.numNodes && status.numNodes >= 13 ? status.numNodes : 13} nodos`, cls: 'mode-modular' }
        : null;

  const stateChip = (() => {
    if (lastResult?.bridgeState === 'VERIFIED') return { label: 'VERIFIED', cls: 'synced' };
    if (lastResult?.bridgeState === 'APPLY_FAILED') return { label: 'APPLY FAILED', cls: 'err' };
    if (lastResult?.bridgeState === 'TEMPLATE_INVALID' || status?.templateState === 'TEMPLATE_INVALID') {
      return { label: 'TEMPLATE INVALID', cls: 'err' };
    }
    if (
      connected &&
      (lastResult?.bridgeState === 'TEMPLATE_REQUIRED' ||
        status?.templateState === 'TEMPLATE_REQUIRED' ||
        status?.hasTemplateDrx === false)
    ) {
      return { label: 'TEMPLATE REQUIRED', cls: 'dirty' };
    }
    if (lastSyncedHash) {
      return isSynced ? { label: 'VERIFIED', cls: 'synced' } : { label: 'Cambios sin enviar', cls: 'dirty' };
    }
    return null;
  })();

  const contextLabel = connected
    ? [
        status?.projectName || 'Sin proyecto',
        status?.timelineName || null,
        status?.clipName
          ? `${status.clipName} (${status.numNodes ?? 0} nodos${status.currentVersion ? ` · ${status.currentVersion}` : ''})`
          : 'Sin clip activo',
      ]
        .filter(Boolean)
        .join(' › ')
    : procRunning
      ? 'Resolve abierto · Activa External Scripting = Local'
      : 'DaVinci Resolve cerrado';

  return (
    <div className="dvr-bridge-wrap" ref={menuRef}>
      <div className="dvr-bridge-bar">
        <div className="dvr-bridge-left" title={[contextLabel, modeChip?.label, status?.diagnostic].filter(Boolean).join('\n')}>
          <span className={`dvr-dot ${dotClass}`} />
          <span className="dvr-bridge-title">Resolve</span>
          {stateChip && <span className={`dvr-sync-chip ${stateChip.cls}`}>{stateChip.label}</span>}
        </div>

        <div className="dvr-bridge-actions">
          <button
            className={`btn btn-sm dvr-sec-btn ${autoFollowClip ? 'active-follow' : ''}`}
            onClick={onToggleAutoFollowClip}
            title="Detectar y cargar automáticamente en GradeSplit el clip en el que estás en DaVinci Resolve"
          >
            <Link2 size={11} />
            {autoFollowClip ? 'Siguiendo clip' : 'Seguir clip'}
          </button>

          {connected && status?.clipFilePath && (
            <button
              className="btn btn-ghost btn-sm dvr-icon-btn"
              onClick={onPullActiveClip}
              disabled={isSending}
              title={`Cargar ahora el cuadro exacto del clip activo en DaVinci (${status.timecode || ''})`}
            >
              <Download size={11} />
            </button>
          )}

          <button
            className="btn btn-ghost btn-sm dvr-icon-btn"
            onClick={onRefreshStatus}
            disabled={isChecking || isSending}
            title="Comprobar conexión con DaVinci Resolve"
          >
            <RefreshCw size={11} className={isChecking ? 'spin-icon' : ''} />
          </button>

          {history.length > 0 && (
            <button
              className={`btn btn-ghost btn-sm dvr-icon-btn ${historyOpen ? 'active-btn' : ''}`}
              onClick={() => {
                setHistoryOpen((v) => !v);
                setMenuOpen(false);
              }}
              title={`Historial de envíos (${history.length})`}
            >
              <History size={11} />
            </button>
          )}

          {hasPreviousVersion && (
            <button
              className="btn btn-sm dvr-sec-btn"
              onClick={onRestorePrevious}
              disabled={isSending || !connected}
              title="Restaurar la versión anterior del clip en DaVinci Resolve"
            >
              <RotateCcw size={11} /> Restore
            </button>
          )}

          <div className="dvr-split-btn">
            <button
              className="btn btn-primary btn-sm dvr-send-main"
              onClick={() =>
                onSend(
                  status?.isModularGraph && lastSyncedHash ? 'update_modular' : 'send_modular'
                )
              }
              disabled={isSending}
              title="MODO B (Predeterminado): Envía los 13 nodos modulares separados a DaVinci Resolve protegiendo tu versión original"
            >
              <Send size={11} />
              {isSending
                ? 'Enviando…'
                : status?.isModularGraph && lastSyncedHash && !isSynced
                  ? 'UPDATE DAVINCI'
                  : 'SEND MODULAR POWERGRADE'}
            </button>
            <button
              className="btn btn-primary btn-sm dvr-send-caret"
              onClick={() => {
                setMenuOpen((v) => !v);
                setHistoryOpen(false);
              }}
              disabled={isSending}
              title="Modos de transferencia y gestión de plantilla 13 nodos"
            >
              <ChevronDown size={11} />
            </button>
          </div>
        </div>
      </div>

      {/* Inline confirmation / template assistant strip */}
      {lastResult && (
        <div className={`dvr-feedback ${lastResult.ok ? 'ok' : 'err'}`}>
          {lastResult.ok ? (
            <>
              <CheckCircle2 size={11} style={{ flexShrink: 0, color: 'var(--success)' }} />
              <span>
                {lastResult.mode === 'apply_master_lut' ? 'Master LUT aplicado' : 'PowerGrade Modular (13 nodos) verificado'} en{' '}
                <strong>{lastResult.clipName || 'clip'}</strong>
                {lastResult.activeVersion ? ` (${lastResult.activeVersion})` : ''} ·{' '}
                {lastResult.appliedNodes?.filter((n) => n.ok).length ?? 0}/{lastResult.appliedNodes?.length ?? 0} nodos OK
                {lastResult.powerGradeSaved ? ` · Guardado en ${lastResult.albumName}` : ''}
                {lastResult.warnings && lastResult.warnings.length > 0 ? ` — ${lastResult.warnings[0]}` : ''}
              </span>
            </>
          ) : (
            <>
              <AlertTriangle size={11} style={{ flexShrink: 0, color: 'var(--accent)' }} />
              <span style={{ flex: 1 }}>{lastResult.error || 'No se pudo conectar con DaVinci Resolve.'}</span>
              {lastResult.needsTemplate && connected && (
                <button
                  className="btn btn-primary btn-sm"
                  style={{ padding: '2px 8px', fontSize: 10 }}
                  onClick={onCaptureTemplate}
                  disabled={isSending}
                >
                  Capturar Plantilla 13 Nodos
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Action Menu Popup — Strict Mode Separation: Modular 13 Nodes vs Master LUT */}
      {menuOpen && (
        <div className="dvr-popover">
          <div className="dvr-pop-head">MODO B — MODULAR POWERGRADE (13 NODOS)</div>
          <button
            className="dvr-pop-item"
            onClick={() => {
              setMenuOpen(false);
              onSend('send_modular');
            }}
          >
            <Layers size={12} />
            <div>
              <strong>SEND MODULAR POWERGRADE</strong>
              <span>Aplica 13 nodos (01_INPUT_CST → 13_OUTPUT_CST) protegiendo versión original</span>
            </div>
          </button>

          <button
            className="dvr-pop-item"
            onClick={() => {
              setMenuOpen(false);
              onSend('update_modular');
            }}
          >
            <Send size={12} />
            <div>
              <strong>Update Grade (En sitio)</strong>
              <span>Actualiza los 13 nodos de la versión GS activa sin duplicar nodos</span>
            </div>
          </button>

          <button
            className="dvr-pop-item"
            onClick={() => {
              setMenuOpen(false);
              onSend('new_version_modular');
            }}
          >
            <GitBranch size={12} />
            <div>
              <strong>Send as New Version</strong>
              <span>Crea nueva versión local y aplica los 13 nodos separados</span>
            </div>
          </button>

          <button
            className="dvr-pop-item"
            onClick={() => {
              setMenuOpen(false);
              onSend('apply_powergrade');
            }}
          >
            <Layers size={12} />
            <div>
              <strong>Apply PowerGrade ({albumName || 'AUTOMATCH'})</strong>
              <span>Envía 13 nodos + guarda PowerGrade y .drx nativo en {albumName || 'AUTOMATCH'}</span>
            </div>
          </button>

          <div className="dvr-pop-sep" />
          <div className="dvr-pop-head">MODO A — MASTER LUT (1 NODO RÁPIDO)</div>

          <button
            className="dvr-pop-item"
            onClick={() => {
              setMenuOpen(false);
              onSend('apply_master_lut');
            }}
          >
            <Sparkles size={12} />
            <div>
              <strong>APPLY MASTER LUT</strong>
              <span>Transferencia rápida consolidada en 1 solo nodo</span>
            </div>
          </button>

          <div className="dvr-pop-sep" />

          <button
            className="dvr-pop-item"
            disabled={!connected}
            onClick={() => {
              setMenuOpen(false);
              onCaptureTemplate();
            }}
          >
            <Layers size={12} />
            <div>
              <strong>
                {status?.hasTemplateDrx ? '✓ Plantilla 13 Nodos lista (Recapturar)' : 'Capturar Plantilla 13 Nodos (.drx)'}
              </strong>
              <span>
                {status?.hasTemplateDrx
                  ? `Verificada (${status.templateMeta?.nodeCount ?? 13} nodos seriales)`
                  : 'Crea 13 nodos seriales (Alt+S) en Resolve y captúralos 1 sola vez'}
              </span>
            </div>
          </button>

          <button
            className="dvr-pop-item"
            disabled={!connected || !hasPreviousVersion}
            onClick={() => {
              setMenuOpen(false);
              onRestorePrevious();
            }}
          >
            <RotateCcw size={12} />
            <div>
              <strong>Restore Previous Grade</strong>
              <span>Vuelve a la versión anterior del clip en DaVinci</span>
            </div>
          </button>
        </div>
      )}

      {/* Sync Version History Popup */}
      {historyOpen && (
        <div className="dvr-popover dvr-history-pop">
          <div className="dvr-pop-head">Historial Live Bridge ({history.length})</div>
          {history.slice(0, 8).map((h) => (
            <div className="dvr-hist-row" key={h.id}>
              <div>
                <strong>{h.gradeName}</strong>
                <span>
                  {h.clipName || 'Clip'} · {h.appliedNodeCount} nodos ·{' '}
                  {h.activeVersion || h.mode}
                </span>
              </div>
              <span className="dvr-hist-time">
                {new Date(h.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
