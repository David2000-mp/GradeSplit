import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: Array<{ title: string; rows: Array<{ keys: string; desc: string }> }> = [
  {
    title: 'Visor y Comparación',
    rows: [
      { keys: 'A', desc: 'Ver Referencia al 100 % (mantener o alternar)' },
      { keys: 'B', desc: 'Ver Final al 100 %' },
      { keys: 'R', desc: 'Centrar división (Wipe) al 50 %' },
      { keys: '← / →', desc: 'Ajuste fino de la línea divisoria' },
      { keys: 'Ctrl + C', desc: 'Copiar imagen comparativa (PNG) al portapapeles' },
    ],
  },
  {
    title: 'Control de Calidad y Vista',
    rows: [
      { keys: 'S', desc: 'Mostrar / ocultar Scopes DaVinci (Parade, Waveform, Vectorscopio)' },
      { keys: 'F', desc: 'Alternar vista False Color (IRE)' },
      { keys: 'M', desc: 'Alternar vista Monocromo (Luminancia)' },
      { keys: 'Tab', desc: 'Modo Cine (ocultar paneles laterales)' },
      { keys: '?', desc: 'Abrir guía de atajos de teclado' },
    ],
  },
  {
    title: 'Edición, Historial y Portapapeles de Ajustes',
    rows: [
      { keys: 'Ctrl + Z', desc: 'Deshacer última modificación (Visor, PowerGrade y Lote)' },
      { keys: 'Ctrl + Shift + Z / Ctrl + Y', desc: 'Rehacer modificación' },
      { keys: 'Ctrl + C (PowerGrade / Lote)', desc: 'Copiar ajustes de color al portapapeles compartido' },
      { keys: 'Ctrl + Shift + C (Visor)', desc: 'Copiar ajustes de color desde el Visor' },
      { keys: 'Ctrl + V', desc: 'Pegar ajustes con protección automática de espacio de color y Foto↔Video' },
      { keys: 'Ctrl + Shift + V', desc: 'Pegado selectivo: elegir módulos de color a aplicar' },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ open, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="intenza-modal-backdrop" onMouseDown={onClose} role="dialog" aria-modal="true" aria-label="Atajos de teclado">
      <div className="intenza-modal-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="intenza-modal-header">
          <div className="intenza-modal-title">
            <Keyboard size={14} style={{ color: 'var(--intenza-yellow)' }} />
            <span>Atajos de teclado — INTENZA Color</span>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} title="Cerrar (Esc)">
            <X size={14} />
          </button>
        </div>

        <div className="intenza-modal-body">
          {SHORTCUT_GROUPS.map((g) => (
            <div key={g.title} className="shortcut-group">
              <div className="shortcut-group-title">{g.title}</div>
              {g.rows.map((r) => (
                <div key={r.keys + r.desc} className="shortcut-row">
                  <span className="shortcut-desc">{r.desc}</span>
                  <kbd className="shortcut-kbd">{r.keys}</kbd>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
