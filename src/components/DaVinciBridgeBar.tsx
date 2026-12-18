import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  Download,
  History,
  Layers,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import {
  DaVinciBridgeApplyResult,
  DaVinciBridgeStatus,
  DaVinciSendMode,
  DaVinciSyncRecord,
} from '../types';
import { auditClipNodeStructure } from '../engine/nodeStructureAudit';

interface DaVinciBridgeBarProps {
  status: DaVinciBridgeStatus | null;
  isChecking: boolean;
  isSending: boolean;
  currentGradeHash: string;
  lastSyncedHash: string | null;
  lastResult: DaVinciBridgeApplyResult | null;
  history: DaVinciSyncRecord[];
  albumName: string;
  onPullActiveClip: () => void;
  /** Clears the clip/photo shown in the studio (undefined = nothing to clear) */
  onClearClip?: () => void;
  onRefreshStatus: () => void;
  onSend: (mode: DaVinciSendMode) => void;
  onRestorePrevious: () => void;
  onSwitchVersion?: (versionName: string) => void;
  onCaptureTemplate: () => void;
  isVerifyingClosedLoop?: boolean;
  closedLoopSummary?: {
    beforeDe: number;
    afterDe: number;
    improved: boolean;
    verdict: string;
    resolveVersion?: string | null;
    refinementSummary?: string | null;
    canAutoRefine?: boolean;
  } | null;
  onVerifyClosedLoop?: () => void;
  onAutoRefineClosedLoop?: () => void;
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
  onPullActiveClip,
  onClearClip,
  onRefreshStatus,
  onSend,
  onRestorePrevious,
  onSwitchVersion,
  onCaptureTemplate,
  isVerifyingClosedLoop = false,
  closedLoopSummary = null,
  onVerifyClosedLoop,
  onAutoRefineClosedLoop,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const nodeAudit = useMemo(() => auditClipNodeStructure(status), [status]);

  useEffect(() => {
    if (!menuOpen && !historyOpen && !auditOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setHistoryOpen(false);
        setAuditOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [menuOpen, historyOpen, auditOpen]);

  const connected = Boolean(status?.connected);
  const procRunning = Boolean(status?.processRunning);
  const isSynced = Boolean(lastSyncedHash && lastSyncedHash === currentGradeHash);
  // only sends to THIS clip count: history from other clips used to show a "restore" that targeted them
  const sameClip = (r: { clipUniqueId?: string | null; clipName?: string | null } | null | undefined) =>
    Boolean(r && status && (r.clipUniqueId ? r.clipUniqueId === status.clipUniqueId : r.clipName === status.clipName));
  const hasPreviousVersion = Boolean(
    (sameClip(lastResult) && lastResult?.previousVersion) || history.find((h) => sameClip(h) && h.previousVersion)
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
    if (lastResult?.bridgeState === 'VERIFIED') return { label: 'Enviado', cls: 'synced' };
    if (lastResult?.bridgeState === 'APPLY_FAILED') return { label: 'Error al enviar', cls: 'err' };
    if (lastResult?.bridgeState === 'TEMPLATE_INVALID' || status?.templateState === 'TEMPLATE_INVALID') {
      return { label: 'Plantilla inválida', cls: 'err' };
    }
    if (
      connected &&
      (lastResult?.bridgeState === 'TEMPLATE_REQUIRED' ||
        status?.templateState === 'TEMPLATE_REQUIRED' ||
        status?.hasTemplateDrx === false)
    ) {
      return { label: 'Falta plantilla', cls: 'dirty' };
    }
    if (lastSyncedHash) {
      return isSynced ? { label: 'Enviado', cls: 'synced' } : { label: 'Cambios sin enviar', cls: 'dirty' };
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
          {connected && onSwitchVersion && status?.versions && status.versions.length > 1 && (
            <select
              className="select-input"
              style={{
                height: 22,
                padding: '0 6px',
                fontSize: 10.5,
                maxWidth: 165,
                background: 'rgba(255,255,255,0.04)',
                borderColor: 'rgba(255,255,255,0.12)',
              }}
              value={status.currentVersion || ''}
              disabled={isSending}
              title="Cambiar la versión de color activa del clip en DaVinci Resolve"
              onChange={(e) => {
                if (e.target.value && e.target.value !== status.currentVersion) {
                  onSwitchVersion(e.target.value);
                }
              }}
            >
              {status.versions.map((ver) => (
                <option key={ver} value={ver}>
                  {ver}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="dvr-bridge-actions">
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

          {onClearClip && (
            <button
              className="btn btn-ghost btn-sm dvr-icon-btn"
              onClick={onClearClip}
              disabled={isSending}
              title="Quitar el clip o la foto cargada (con Seguir activo se vuelve a cargar el clip de DaVinci)"
            >
              <Trash2 size={11} />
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

          {connected && (
            <button
              className={`btn btn-ghost btn-sm dvr-icon-btn ${auditOpen ? 'active-btn' : ''}`}
              onClick={() => {
                setAuditOpen((v) => !v);
                setMenuOpen(false);
                setHistoryOpen(false);
              }}
              title={`Node Structure Audit (solo lectura) · Salud ${nodeAudit.healthScore}% · ${nodeAudit.findings.length} hallazgo(s)`}
            >
              <Activity
                size={11}
                style={{
                  color:
                    nodeAudit.findings.some((f) => f.severity === 'critical')
                      ? '#F04424'
                      : nodeAudit.findings.some((f) => f.severity === 'warning')
                        ? '#FFC400'
                        : '#7DBB91',
                }}
              />
            </button>
          )}

          {history.length > 0 && (
            <button
              className={`btn btn-ghost btn-sm dvr-icon-btn ${historyOpen ? 'active-btn' : ''}`}
              onClick={() => {
                setHistoryOpen((v) => !v);
                setMenuOpen(false);
                setAuditOpen(false);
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
              title="Vuelve a activar en Resolve la versión que tenía el clip antes de enviar"
            >
              <RotateCcw size={11} /> Volver a mi versión
            </button>
          )}

          {connected && onVerifyClosedLoop && (
            <button
              className="btn btn-sm dvr-sec-btn"
              onClick={onVerifyClosedLoop}
              disabled={isSending || isVerifyingClosedLoop}
              title="Re-captura el fotograma real renderizado en DaVinci Resolve y mide ΔE2000 Antes vs. Después (Closed-Loop Verify)"
            >
              <Sparkles size={11} style={{ color: '#FFC400' }} />
              {isVerifyingClosedLoop ? 'Verificando…' : 'Verificar ΔE₀₀'}
            </button>
          )}

          <div className="dvr-split-btn">
            <button
              className="btn btn-primary btn-sm dvr-send-main"
              onClick={() => onSend('send_modular')}
              disabled={isSending}
              title="Envía los 13 nodos a DaVinci Resolve en una versión nueva del clip (nunca sobrescribe tus versiones)"
            >
              <Send size={11} />
              {isSending ? 'Enviando…' : 'Enviar a Resolve'}
            </button>
            <button
              className="btn btn-primary btn-sm dvr-send-caret"
              onClick={() => {
                setMenuOpen((v) => !v);
                setHistoryOpen(false);
              }}
              disabled={isSending}
              title="Más opciones de envío y plantilla de 13 nodos"
            >
              <ChevronDown size={11} />
            </button>
          </div>
        </div>
      </div>

      {/* Closed-Loop Resolve Verify Inline Result Strip */}
      {closedLoopSummary && (
        <div
          className={`dvr-feedback ${closedLoopSummary.improved ? 'ok' : 'err'}`}
          title={closedLoopSummary.verdict}
        >
          <Sparkles size={11} style={{ flexShrink: 0, color: '#FFC400' }} />
          <span style={{ flex: 1 }}>
            <strong>Closed-Loop Resolve:</strong> ΔE₂₀₀₀ {closedLoopSummary.beforeDe.toFixed(2)} →{' '}
            <strong>{closedLoopSummary.afterDe.toFixed(2)}</strong>
            {closedLoopSummary.resolveVersion ? ` (${closedLoopSummary.resolveVersion})` : ''} ·{' '}
            {closedLoopSummary.verdict}
          </span>
          {closedLoopSummary.canAutoRefine && onAutoRefineClosedLoop && (
            <button
              type="button"
              className="btn btn-sm"
              style={{
                padding: '2px 8px',
                fontSize: 10,
                background: 'rgba(255, 196, 0, 0.16)',
                borderColor: 'rgba(255, 196, 0, 0.45)',
                color: '#FFC400',
              }}
              onClick={onAutoRefineClosedLoop}
              title={closedLoopSummary.refinementSummary || 'Aplica corrección residual acotada para acercar ΔE₂₀₀₀ en la siguiente versión'}
            >
              Auto-Refinar ΔE₀₀
            </button>
          )}
        </div>
      )}

      {/* Inline confirmation / template assistant strip */}
      {lastResult && (
        <div className={`dvr-feedback ${lastResult.ok ? 'ok' : 'err'}`}>
          {lastResult.ok ? (
            <>
              <CheckCircle2 size={11} style={{ flexShrink: 0, color: 'var(--success)' }} />
              {lastResult.mode ? (
                <span style={{ flex: 1 }}>
                  Enviado a <strong>{lastResult.clipName || 'clip'}</strong>
                  {lastResult.activeVersion ? (
                    <>
                      {' '}· nueva versión <strong>{lastResult.activeVersion}</strong>
                    </>
                  ) : null}
                  {lastResult.appliedNodes?.length
                    ? ` · ${lastResult.appliedNodes.filter((n) => n.ok).length}/${lastResult.appliedNodes.length} nodos`
                    : ''}
                  {lastResult.powerGradeSaved ? ` · guardado en ${lastResult.albumName}` : ''}
                </span>
              ) : (
                <span style={{ flex: 1 }}>
                  {lastResult.warnings?.[0] ?? 'Listo'}
                  {lastResult.activeVersion ? ` · activa: ${lastResult.activeVersion}` : ''}
                </span>
              )}
              {lastResult.mode && lastResult.previousVersion && lastResult.previousVersion !== lastResult.activeVersion && (
                <button
                  className="btn btn-sm"
                  style={{ padding: '2px 8px', fontSize: 10.5 }}
                  onClick={onRestorePrevious}
                  disabled={isSending || !connected}
                  title={`Activa de nuevo "${lastResult.previousVersion}" en Resolve (la versión nueva se conserva)`}
                >
                  Volver a {lastResult.previousVersion}
                </button>
              )}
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
                  Capturar plantilla de 13 nodos
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Action Menu Popup — Strict Mode Separation: Modular 13 Nodes vs Master LUT */}
      {menuOpen && (
        <div className="dvr-popover">
          <div className="dvr-pop-head">Enviar a Resolve (13 nodos)</div>
          <button
            className="dvr-pop-item"
            onClick={() => {
              setMenuOpen(false);
              onSend('send_modular');
            }}
          >
            <Layers size={12} />
            <div>
              <strong>Enviar a Resolve</strong>
              <span>Aplica los 13 nodos en una versión nueva del clip</span>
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
              <strong>Enviar y guardar PowerGrade</strong>
              <span>Además guarda el PowerGrade y su .drx en la galería {albumName || 'AUTOMATCH'}</span>
            </div>
          </button>

          <div className="dvr-pop-sep" />
          <div className="dvr-pop-head">Envío rápido (1 nodo)</div>

          <button
            className="dvr-pop-item"
            onClick={() => {
              setMenuOpen(false);
              onSend('apply_master_lut');
            }}
          >
            <Sparkles size={12} />
            <div>
              <strong>Enviar como LUT única</strong>
              <span>Todo el grade en un solo nodo, en una versión nueva</span>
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
              <strong>Volver a mi versión</strong>
              <span>Activa la versión que tenía el clip antes de enviar</span>
            </div>
          </button>
        </div>
      )}

      {/* Sync Version History Popup */}
      {historyOpen && (
        <div className="dvr-popover dvr-history-pop">
          <div className="dvr-pop-head">Historial de envíos ({history.length})</div>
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

      {/* Read-Only Node Structure Audit Popup */}
      {auditOpen && (
        <div className="dvr-popover dvr-history-pop" style={{ minWidth: 320, maxWidth: 380 }}>
          <div className="dvr-pop-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Node Structure Audit (Solo lectura)</span>
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                color: nodeAudit.healthScore >= 85 ? '#7DBB91' : nodeAudit.healthScore >= 65 ? '#FFC400' : '#F04424',
              }}
            >
              Salud {nodeAudit.healthScore}%
            </span>
          </div>
          <div style={{ padding: '6px 10px', fontSize: 10.5, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)' }}>
            <strong>{nodeAudit.clipName}</strong> · {nodeAudit.totalNodes} nodos ({nodeAudit.enabledNodes} activos, {nodeAudit.disabledNodes} apagados, {nodeAudit.lutNodes} con LUT)
          </div>
          {nodeAudit.findings.length === 0 ? (
            <div style={{ padding: '10px', fontSize: 11, color: '#7DBB91' }}>
              Sin anomalías estructurales detectadas en este grafo de nodos.
            </div>
          ) : (
            <div style={{ maxHeight: 220, overflowY: 'auto' }}>
              {nodeAudit.findings.map((f, idx) => (
                <div
                  key={`${f.code}-${idx}`}
                  style={{
                    padding: '7px 10px',
                    borderBottom: '1px solid rgba(255,255,255,0.06)',
                    fontSize: 10.5,
                  }}
                >
                  <div
                    style={{
                      fontWeight: 600,
                      color:
                        f.severity === 'critical'
                          ? '#F04424'
                          : f.severity === 'warning'
                            ? '#FFC400'
                            : 'var(--text-primary)',
                    }}
                  >
                    {f.title}
                  </div>
                  <div style={{ color: 'var(--text-muted)', marginTop: 2, lineHeight: 1.35 }}>
                    {f.detail}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div style={{ padding: '6px 10px', fontSize: 9.5, color: 'var(--text-muted)', lineHeight: 1.35 }}>
            {nodeAudit.apiLimitations[0]}
          </div>
        </div>
      )}
    </div>
  );
};
