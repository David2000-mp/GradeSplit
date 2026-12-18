import React from 'react';
import {
  Bookmark,
  BookmarkPlus,
  ChevronDown,
  Copy,
  Download,
  Trash2,
  Upload,
} from 'lucide-react';
import type { PowerGradeComparison } from '../../engine/powerGradeIntelligence';

export interface SavedPowerGradeSummaryItem {
  id: string;
  name: string;
}

export interface PowerGradeIntelItem {
  score: number | null;
  traits: string[];
  diff: string;
}

interface SavedPowerGradesDrawerProps<T extends SavedPowerGradeSummaryItem> {
  savedPgs: T[];
  orderedPgs: T[];
  intelById: Map<string, PowerGradeIntelItem>;
  showSavedPgs: boolean;
  showPgCompare: boolean;
  comparePgAId: string;
  comparePgBId: string;
  pgPairComparison: PowerGradeComparison | null;
  onToggleOpen: () => void;
  onSaveCurrent: () => void;
  onTriggerImport: () => void;
  onExportJson: () => void;
  onToggleCompare: () => void;
  onChangeCompareA: (id: string) => void;
  onChangeCompareB: (id: string) => void;
  onLoadPreset: (preset: T) => void;
  onDuplicatePreset: (preset: T) => void;
  onDeletePreset: (id: string) => void;
}

function SavedPowerGradesDrawerInner<T extends SavedPowerGradeSummaryItem>({
  savedPgs,
  orderedPgs,
  intelById,
  showSavedPgs,
  showPgCompare,
  comparePgAId,
  comparePgBId,
  pgPairComparison,
  onToggleOpen,
  onSaveCurrent,
  onTriggerImport,
  onExportJson,
  onToggleCompare,
  onChangeCompareA,
  onChangeCompareB,
  onLoadPreset,
  onDuplicatePreset,
  onDeletePreset,
}: SavedPowerGradesDrawerProps<T>) {
  return (
    <div className="pg-saved-bar">
      <button type="button" className="pg-saved-toggle" onClick={onToggleOpen}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Bookmark size={12} style={{ color: 'var(--accent)' }} />
          Mis Presets / PowerGrades ({savedPgs.length})
        </span>
        <ChevronDown
          size={12}
          style={{ transform: showSavedPgs ? 'rotate(180deg)' : 'none' }}
        />
      </button>

      {showSavedPgs && (
        <div className="pg-saved-list">
          <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
            <button type="button" className="btn btn-sm" style={{ flex: 1 }} onClick={onSaveCurrent}>
              <BookmarkPlus size={11} /> Guardar
            </button>
            <button
              type="button"
              className="btn btn-sm btn-icon"
              onClick={onTriggerImport}
              title="Importar presets (.json)"
            >
              <Upload size={11} />
            </button>
            <button
              type="button"
              className="btn btn-sm btn-icon"
              disabled={savedPgs.length === 0}
              onClick={onExportJson}
              title="Exportar presets (.json)"
            >
              <Download size={11} />
            </button>
            {savedPgs.length >= 2 && (
              <button
                type="button"
                className={`btn btn-sm ${showPgCompare ? 'btn-active' : ''}`}
                style={{ padding: '2px 6px', fontSize: 10 }}
                onClick={onToggleCompare}
                title="Comparar 2 PowerGrades guardados lado a lado"
              >
                Comparar
              </button>
            )}
          </div>

          {showPgCompare && savedPgs.length >= 2 && (
            <div
              style={{
                padding: '6px 8px',
                marginBottom: 6,
                borderRadius: 6,
                border: '1px solid rgba(255, 196, 0, 0.28)',
                background: 'rgba(255, 196, 0, 0.05)',
                fontSize: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                <select
                  className="select-input"
                  style={{ fontSize: 10, padding: '2px 4px' }}
                  value={comparePgAId || savedPgs[0]?.id || ''}
                  onChange={(e) => onChangeCompareA(e.target.value)}
                >
                  {savedPgs.map((pg) => (
                    <option key={pg.id} value={pg.id}>
                      {pg.name}
                    </option>
                  ))}
                </select>
                <select
                  className="select-input"
                  style={{ fontSize: 10, padding: '2px 4px' }}
                  value={comparePgBId || savedPgs[1]?.id || ''}
                  onChange={(e) => onChangeCompareB(e.target.value)}
                >
                  {savedPgs.map((pg) => (
                    <option key={pg.id} value={pg.id}>
                      {pg.name}
                    </option>
                  ))}
                </select>
              </div>
              {pgPairComparison && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-muted)' }}>Similitud PowerGrade:</span>
                    <strong style={{ color: '#FFC400', fontFamily: 'var(--font-mono)' }}>
                      {pgPairComparison.similarityScore}%
                    </strong>
                  </div>
                  <div style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: 9.5 }}>
                    ΔTemp {pgPairComparison.warmthDelta >= 0 ? '+' : ''}
                    {pgPairComparison.warmthDelta} · ΔCon {pgPairComparison.contrastDelta >= 0 ? '+' : ''}
                    {pgPairComparison.contrastDelta} · ΔSat {pgPairComparison.saturationDelta >= 0 ? '+' : ''}
                    {pgPairComparison.saturationDelta} · ΔEV {pgPairComparison.exposureDelta >= 0 ? '+' : ''}
                    {pgPairComparison.exposureDelta}
                  </div>
                  <div style={{ color: 'var(--text-muted)', lineHeight: 1.35 }}>
                    {pgPairComparison.differences[0]}
                  </div>
                </>
              )}
            </div>
          )}

          {orderedPgs.map((p) => {
            const intel = intelById.get(p.id);
            return (
              <div
                className="pg-saved-item"
                key={p.id}
                title={intel ? `${intel.traits.join(' · ')} — ${intel.diff}` : p.name}
              >
                <button type="button" className="pg-saved-name" onClick={() => onLoadPreset(p)}>
                  <span>{p.name}</span>
                  {intel?.score !== null && intel?.score !== undefined && (
                    <span
                      style={{
                        marginLeft: 6,
                        fontSize: 9.5,
                        fontFamily: 'var(--font-mono)',
                        color:
                          intel.score >= 78
                            ? '#7DBB91'
                            : intel.score >= 60
                              ? '#FFC400'
                              : 'var(--text-muted)',
                      }}
                    >
                      {intel.score}%
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  style={{ padding: 3 }}
                  onClick={() => onDuplicatePreset(p)}
                  title="Duplicar"
                >
                  <Copy size={10} />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  style={{ padding: 3 }}
                  onClick={() => onDeletePreset(p.id)}
                  title="Eliminar"
                >
                  <Trash2 size={10} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export const SavedPowerGradesDrawer = React.memo(
  SavedPowerGradesDrawerInner
) as typeof SavedPowerGradesDrawerInner;
