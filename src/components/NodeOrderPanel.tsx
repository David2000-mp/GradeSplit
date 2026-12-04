import React, { useMemo } from 'react';
import { AlertTriangle, Info, X } from 'lucide-react';
import { adviseNodeOrder, AdvisorNodeInput, ROLE_LABEL_ES } from '../engine/nodeOrderAdvisor';

/** Read-only advice on the node order of the clip's grade in DaVinci Resolve. Never changes anything. */
export const NodeOrderPanel: React.FC<{
  nodes: AdvisorNodeInput[] | undefined;
  clipName?: string | null;
  version?: string | null;
  loading?: boolean;
  onClose: () => void;
}> = ({ nodes, clipName, version, loading, onClose }) => {
  const advice = useMemo(() => (nodes && nodes.length > 0 ? adviseNodeOrder(nodes) : null), [nodes]);
  const byIndex = useMemo(() => new Map((advice?.nodes ?? []).map((n) => [n.index, n])), [advice]);
  const movedIdx = new Set(advice?.moves.map((m) => m.index));

  return (
    <div className="node-order-panel" role="region" aria-label="Revisión del orden de nodos">
      <div className="node-order-head">
        <span>
          Orden de nodos en Resolve{clipName ? ` · ${clipName.replace(/\.[^.]+$/, '')}` : ''}
          {version ? ` (${version})` : ''}
        </span>
        <button className="text-link-btn" onClick={onClose} aria-label="Cerrar revisión">
          <X size={12} />
        </button>
      </div>

      {!advice ? (
        <div className="node-order-empty">{loading ? 'Leyendo nodos de Resolve…' : 'Conecta Resolve y abre un clip en la página Color.'}</div>
      ) : (
        <>
          <div className="node-order-verdict">
            {advice.alreadyOptimal ? 'El orden ya sigue las buenas prácticas.' : `Orden recomendado (${advice.moves.length} cambio${advice.moves.length === 1 ? '' : 's'}):`}
          </div>
          <ol className="node-order-chain">
            {advice.recommended.map((idx) => {
              const n = byIndex.get(idx)!;
              return (
                <li
                  key={idx}
                  className={`${movedIdx.has(idx) ? 'moved' : ''} ${n.enabled ? '' : 'off'}`}
                  title={`Nodo ${idx} en Resolve · ${ROLE_LABEL_ES[n.role]}${n.empty ? ' · sin LUT ni herramientas detectables' : ''}`}
                >
                  <span className="node-order-idx">{idx}</span>
                  {n.label || `Nodo ${idx}`}
                </li>
              );
            })}
          </ol>

          {advice.moves.length > 0 && (
            <ul className="node-order-moves">
              {advice.moves.map((m) => (
                <li key={m.index} title={m.reason}>
                  Mueve <strong>{m.label}</strong> ({m.index}){' '}
                  {m.before ? <>antes de <strong>{m.before}</strong></> : m.after ? <>después de <strong>{m.after}</strong></> : 'al final'}
                </li>
              ))}
            </ul>
          )}

          {advice.issues.length > 0 && (
            <ul className="node-order-issues">
              {advice.issues.map((it, i) => (
                <li key={i} className={`sev-${it.severity}`}>
                  {it.severity === 'info' ? <Info size={11} /> : <AlertTriangle size={11} />}
                  <span>{it.text}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="node-order-foot">Solo lectura: no cambia valores ni mueve nodos. La API no expone curvas, ruedas ni parámetros del CST.</div>
        </>
      )}
    </div>
  );
};
