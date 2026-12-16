import React, { useState } from 'react';
import {
  Camera,
  ClipboardCopy,
  ClipboardPaste,
  Eye,
  EyeOff,
  History,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { HistoryEntry, SnapshotItem } from '../engine/editHistoryEngine';

interface HistorySnapshotsPanelProps<T> {
  mediaLabel: string;
  entries: HistoryEntry<T>[];
  currentIndex: number;
  canUndo: boolean;
  canRedo: boolean;
  snapshots: SnapshotItem<T>[];
  comparingSnapshotId: string | null;
  hasClipboard: boolean;
  clipboardSourceLabel?: string | null;
  onUndo: () => void;
  onRedo: () => void;
  onJumpToIndex: (index: number) => void;
  onSaveSnapshot: (name: string) => void;
  onToggleCompareSnapshot: (snap: SnapshotItem<T>) => void;
  onRestoreSnapshot: (snap: SnapshotItem<T>) => void;
  onDeleteSnapshot: (snapshotId: string) => void;
  onCopyGrade: () => void;
  onPasteGrade: () => void;
  onOpenSelectivePaste: () => void;
}

function fmtTime(ts: number): string {
  try {
    const d = new Date(ts);
    return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

export function HistorySnapshotsPanel<T>({
  mediaLabel,
  entries,
  currentIndex,
  canUndo,
  canRedo,
  snapshots,
  comparingSnapshotId,
  hasClipboard,
  clipboardSourceLabel,
  onUndo,
  onRedo,
  onJumpToIndex,
  onSaveSnapshot,
  onToggleCompareSnapshot,
  onRestoreSnapshot,
  onDeleteSnapshot,
  onCopyGrade,
  onPasteGrade,
  onOpenSelectivePaste,
}: HistorySnapshotsPanelProps<T>) {
  const [snapName, setSnapName] = useState('');

  const handleCreate = () => {
    onSaveSnapshot(snapName.trim() || `Instantánea ${snapshots.length + 1}`);
    setSnapName('');
  };

  return (
    <div className="hist-panel">
      {/* Quick Edit Action Bar */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Edición rápida</span>
          <span className="pg-space-chip" title={mediaLabel}>
            {mediaLabel.length > 22 ? `${mediaLabel.slice(0, 21)}…` : mediaLabel}
          </span>
        </div>

        <div className="hist-actions-grid">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canUndo}
            onClick={onUndo}
            title="Deshacer (Ctrl+Z)"
          >
            <Undo2 size={12} /> Deshacer
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canRedo}
            onClick={onRedo}
            title="Rehacer (Ctrl+Shift+Z / Ctrl+Y)"
          >
            <Redo2 size={12} /> Rehacer
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onCopyGrade}
            title="Copiar ajustes de color (Ctrl+C)"
          >
            <ClipboardCopy size={12} /> Copiar
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!hasClipboard}
            onClick={onPasteGrade}
            title={
              clipboardSourceLabel
                ? `Pegar ajustes desde "${clipboardSourceLabel}" (Ctrl+V)`
                : 'Pegar ajustes (Ctrl+V)'
            }
          >
            <ClipboardPaste size={12} /> Pegar
          </button>
        </div>

        {hasClipboard && (
          <button
            type="button"
            className="btn btn-ghost btn-sm hist-selective-btn"
            onClick={onOpenSelectivePaste}
            title="Elegir qué módulos aplicar (Ctrl+Shift+V)"
          >
            <SlidersHorizontal size={11} />
            <span>Pegado selectivo…</span>
            <kbd className="hist-kbd">Ctrl+Shift+V</kbd>
          </button>
        )}
      </div>

      {/* Snapshots (Instantáneas) */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>
            <Camera size={11} style={{ verticalAlign: -1, marginRight: 5 }} />
            Instantáneas ({snapshots.length})
          </span>
        </div>

        <div className="hist-snap-form">
          <input
            type="text"
            className="text-input"
            placeholder="Nombre de instantánea…"
            value={snapName}
            onChange={(e) => setSnapName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleCreate();
              }
            }}
          />
          <button type="button" className="btn btn-primary btn-sm" onClick={handleCreate}>
            Guardar
          </button>
        </div>

        {comparingSnapshotId && (
          <div className="hist-compare-banner">
            <span>Comparando instantánea (tu trabajo actual está intacto)</span>
            <button
              type="button"
              className="text-link active-accent"
              onClick={() => {
                const activeSnap = snapshots.find((s) => s.id === comparingSnapshotId);
                if (activeSnap) onToggleCompareSnapshot(activeSnap);
              }}
            >
              Volver
            </button>
          </div>
        )}

        {snapshots.length === 0 ? (
          <div className="hist-empty">
            Guarda instantáneas para comparar versiones de tu etalonaje sin perder el estado actual.
          </div>
        ) : (
          <div className="hist-snap-list">
            {snapshots.map((snap) => {
              const isComparing = comparingSnapshotId === snap.id;
              return (
                <div key={snap.id} className={`hist-snap-item ${isComparing ? 'comparing' : ''}`}>
                  <div className="hist-snap-meta">
                    <span className="hist-snap-name">{snap.name}</span>
                    <span className="hist-snap-time">{fmtTime(snap.createdAt)}</span>
                  </div>
                  <div className="hist-snap-btns">
                    <button
                      type="button"
                      className={`btn btn-ghost btn-icon btn-xs ${isComparing ? 'active-ghost' : ''}`}
                      onClick={() => onToggleCompareSnapshot(snap)}
                      title={isComparing ? 'Dejar de comparar' : 'Comparar sin perder tu edición actual'}
                    >
                      {isComparing ? <EyeOff size={12} /> : <Eye size={12} />}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-xs"
                      onClick={() => onRestoreSnapshot(snap)}
                      title="Restaurar esta instantánea (se registra en el historial)"
                    >
                      <RotateCcw size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-xs"
                      onClick={() => onDeleteSnapshot(snap.id)}
                      title="Eliminar instantánea"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Navigable Modification History */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>
            <History size={11} style={{ verticalAlign: -1, marginRight: 5 }} />
            Historial ({entries.length})
          </span>
          <span className="hist-pos">
            {entries.length > 0 ? `${currentIndex + 1} / ${entries.length}` : '0 / 0'}
          </span>
        </div>

        <div className="hist-timeline-list" role="listbox" aria-label="Historial de modificaciones">
          {[...entries].reverse().map((entry, revIdx) => {
            const realIdx = entries.length - 1 - revIdx;
            const isCurrent = realIdx === currentIndex;
            const isFuture = realIdx > currentIndex;
            return (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={isCurrent}
                className={`hist-entry-row ${isCurrent ? 'current' : ''} ${isFuture ? 'future' : ''}`}
                onClick={() => onJumpToIndex(realIdx)}
              >
                <span className="hist-entry-idx">{realIdx + 1}</span>
                <span className="hist-entry-label">{entry.label}</span>
                <span className="hist-entry-time">{fmtTime(entry.timestamp)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
