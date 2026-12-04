import React, { useState } from 'react';
import {
  ArrowUpDown,
  Bookmark,
  BookmarkPlus,
  FolderOpen,
  FolderSync,
  MonitorDown,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { LoadedStill, SavedPreset } from '../types';

interface LeftSidebarProps {
  refStill: LoadedStill | null;
  finalStill: LoadedStill | null;
  gallery: LoadedStill[];
  presets: SavedPreset[];
  watchFolderPath: string | null;
  onSelectSlot: (slot: 'ref' | 'final') => void;
  onDropSlot: (slot: 'ref' | 'final', files: File[]) => void;
  onClearSlot: (slot: 'ref' | 'final') => void;
  onAssignFromGallery: (slot: 'ref' | 'final', still: LoadedStill) => void;
  onRemoveFromGallery: (id: string) => void;
  onClearGallery: () => void;
  onToggleWatchFolder: () => void;
  onSaveProject: () => void;
  onOpenProject: () => void;
  onSwap: () => void;
  onLoadDemo: () => void;
  onSavePreset: (name: string) => void;
  onApplyPreset: (preset: SavedPreset) => void;
  onDeletePreset: (id: string) => void;
  /** Pull the frame currently shown in DaVinci Resolve (with its grade) into a slot */
  onPullFromResolve?: (slot: 'ref' | 'final') => void;
  pullingSlot?: 'ref' | 'final' | null;
  followResolve?: boolean;
  onToggleFollowResolve?: () => void;
}

const StillSlotMinimal: React.FC<{
  slot: 'ref' | 'final';
  label: string;
  still: LoadedStill | null;
  onBrowse: () => void;
  onDropFiles: (files: File[]) => void;
  onClear: () => void;
  onPullFromResolve?: () => void;
  pulling?: boolean;
}> = ({ slot, label, still, onBrowse, onDropFiles, onClear, onPullFromResolve, pulling }) => {
  const [dragOver, setDragOver] = useState(false);

  return (
    <div
      className={`still-slot ${dragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) onDropFiles(files);
      }}
      onClick={onBrowse}
    >
      {!still ? (
        <div className="still-empty-clean">
          <Upload size={15} />
          <span>Arrastra o haz clic · {label}</span>
        </div>
      ) : (
        <div className="still-thumb-clean">
          <img src={still.thumbUrl} alt={still.name} />
          <div className="still-hover-actions" onClick={(e) => e.stopPropagation()}>
            <button className="still-mini-icon" onClick={onBrowse} title="Cambiar">
              <FolderOpen size={11} />
            </button>
            <button className="still-mini-icon" onClick={onClear} title="Quitar">
              <X size={11} />
            </button>
          </div>
        </div>
      )}

      <div className="still-caption-row">
        <span className={`still-caption-tag ${slot}`}>{label}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {still && (
            <span className="still-filename" title={`${still.name} (${still.width}×${still.height})`}>
              {still.name.replace(/\.[^.]+$/, '')}
            </span>
          )}
          {onPullFromResolve && (
            <button
              className="text-link-btn"
              style={{ flexShrink: 0, opacity: pulling ? 0.5 : 1 }}
              disabled={pulling}
              onClick={(e) => {
                e.stopPropagation();
                onPullFromResolve();
              }}
              title={`Traer el cuadro actual de DaVinci Resolve como ${label}`}
              aria-label={`Traer cuadro de Resolve como ${label}`}
            >
              <MonitorDown size={12} className={pulling ? 'spin-icon' : undefined} />
            </button>
          )}
          <button
            className="text-link-btn"
            style={{ fontSize: 10, flexShrink: 0 }}
            onClick={(e) => {
              e.stopPropagation();
              onBrowse();
            }}
          >
            {still ? 'Cambiar' : 'Subir'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  refStill,
  finalStill,
  gallery,
  presets,
  watchFolderPath,
  onSelectSlot,
  onDropSlot,
  onClearSlot,
  onAssignFromGallery,
  onRemoveFromGallery,
  onClearGallery,
  onToggleWatchFolder,
  onSaveProject,
  onOpenProject,
  onSwap,
  onLoadDemo,
  onSavePreset,
  onApplyPreset,
  onDeletePreset,
  onPullFromResolve,
  pullingSlot = null,
  followResolve = false,
  onToggleFollowResolve,
}) => {
  const [showPresets, setShowPresets] = useState(false);
  const [presetName, setPresetName] = useState('');

  const handleSave = () => {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    onSavePreset(trimmed);
    setPresetName('');
  };

  return (
    <aside className="left-sidebar">
      {/* Clean Borderless Reference & Final Slots */}
      <div>
        <div className="section-header">
          <span>Stills</span>
          <button
            className="text-link-btn"
            style={{ fontSize: 10 }}
            onClick={onSwap}
            disabled={!refStill && !finalStill}
            title="Intercambiar Referencia y Final"
          >
            <ArrowUpDown size={11} />
            Invertir
          </button>
        </div>

        {onToggleFollowResolve && (
          <button
            className={`follow-resolve-btn ${followResolve ? 'on' : ''}`}
            onClick={onToggleFollowResolve}
            aria-pressed={followResolve}
            title="Trae automáticamente como Final el cuadro que estás viendo en DaVinci Resolve (con su grade)"
          >
            <span className="follow-resolve-dot" />
            {followResolve ? 'Siguiendo Resolve' : 'Seguir Resolve'}
          </button>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <StillSlotMinimal
            slot="ref"
            label="Referencia"
            still={refStill}
            onBrowse={() => onSelectSlot('ref')}
            onDropFiles={(files) => onDropSlot('ref', files)}
            onClear={() => onClearSlot('ref')}
            onPullFromResolve={onPullFromResolve ? () => onPullFromResolve('ref') : undefined}
            pulling={pullingSlot === 'ref'}
          />
          <StillSlotMinimal
            slot="final"
            label="Final"
            still={finalStill}
            onBrowse={() => onSelectSlot('final')}
            onDropFiles={(files) => onDropSlot('final', files)}
            onClear={() => onClearSlot('final')}
            onPullFromResolve={onPullFromResolve ? () => onPullFromResolve('final') : undefined}
            pulling={pullingSlot === 'final'}
          />
        </div>
      </div>

      {/* Borderless Hover-Only Still Gallery */}
      {gallery.length > 0 && (
        <div className="gallery-box">
          <div className="section-header" style={{ marginBottom: 4 }}>
            <span>Galería ({gallery.length})</span>
            <button
              className="text-link-btn"
              style={{ fontSize: 10 }}
              onClick={onClearGallery}
              title="Vaciar toda la galería"
            >
              Vaciar
            </button>
          </div>
          <div className="gallery-grid">
            {gallery.map((st) => {
              const isRef = refStill?.id === st.id;
              const isFin = finalStill?.id === st.id;
              return (
                <div
                  key={st.id}
                  className={`gallery-thumb-card ${isRef ? 'is-ref' : ''} ${isFin ? 'is-fin' : ''}`}
                  title={st.name}
                  onClick={() => onAssignFromGallery('final', st)}
                >
                  <img src={st.thumbUrl} alt={st.name} />
                  <div className="gallery-hover-bar" onClick={(e) => e.stopPropagation()}>
                    <button
                      className={`gallery-pill ${isRef ? 'active' : ''}`}
                      onClick={() => onAssignFromGallery('ref', st)}
                    >
                      Ref
                    </button>
                    <button
                      className={`gallery-pill fin ${isFin ? 'active' : ''}`}
                      onClick={() => onAssignFromGallery('final', st)}
                    >
                      Fin
                    </button>
                    <button
                      className="gallery-del"
                      onClick={() => onRemoveFromGallery(st.id)}
                      title="Quitar"
                    >
                      ×
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Quiet Collapsible Footer */}
      <div className="sidebar-footer">
        {showPresets && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 4 }}>
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                type="text"
                className="text-input"
                placeholder="Nuevo preset..."
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSave();
                }}
              />
              <button
                className="btn btn-icon"
                onClick={handleSave}
                disabled={!presetName.trim()}
                title="Guardar preset"
              >
                <BookmarkPlus size={13} />
              </button>
            </div>
            {presets.length > 0 && (
              <div className="preset-list">
                {presets.map((p) => (
                  <div className="preset-item" key={p.id}>
                    <button className="preset-name-btn" onClick={() => onApplyPreset(p)}>
                      {p.name}
                    </button>
                    <button
                      className="btn btn-ghost btn-icon"
                      style={{ width: 20, height: 20 }}
                      onClick={() => onDeletePreset(p.id)}
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="sidebar-footer-icons">
          <button
            className={`btn btn-ghost btn-icon ${watchFolderPath ? 'active-ghost' : ''}`}
            style={{ color: watchFolderPath ? 'var(--accent)' : undefined }}
            onClick={onToggleWatchFolder}
            title={watchFolderPath ? `Watch activo: ${watchFolderPath}` : 'Watch Folder DaVinci'}
          >
            <FolderSync size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={onOpenProject}
            title="Abrir proyecto (.gradesplit)"
          >
            <FolderOpen size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={onSaveProject}
            title="Guardar proyecto (.gradesplit)"
          >
            <Save size={14} />
          </button>
          <button
            className={`btn btn-ghost btn-icon ${showPresets ? 'active-ghost' : ''}`}
            onClick={() => setShowPresets((v) => !v)}
            title="Presets guardados"
          >
            <Bookmark size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={onLoadDemo}
            title="Cargar ejemplo Log vs Graded"
          >
            <Sparkles size={14} />
          </button>
        </div>
      </div>
    </aside>
  );
};
