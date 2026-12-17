/**
 * INTENZA Color — Node Structure Audit Engine (Commercial Pillar H)
 *
 * STRICTLY READ-ONLY inspector for DaVinci Resolve Studio node graphs and
 * cross-clip timeline consistency. NEVER mutates Resolve projects, clips, or grades.
 *
 * Detects:
 *  - Disabled / bypassed nodes
 *  - Duplicate LUT files or duplicate node labels
 *  - Complex / heavy node structures (>10 nodes or >=3 chained 3D LUTs)
 *  - Potentially redundant pass-through nodes (enabled, unlabeled, no LUT, no active CDL/tools)
 *  - Cross-clip timeline differences (divergent node counts, ungraded outliers, version drift)
 *  - Honest reporting of DaVinci Resolve Studio Scripting API limitations
 */
import { DaVinciBridgeStatus, TimelineFrameItem } from '../types';

export type AuditSeverity = 'info' | 'warning' | 'critical';

export type NodeAuditFindingCode =
  | 'DISABLED_NODE'
  | 'DUPLICATE_LUT'
  | 'DUPLICATE_LABEL'
  | 'COMPLEX_GRAPH'
  | 'CHAINED_LUTS'
  | 'REDUNDANT_PASSTHROUGH'
  | 'CONFLICT_DETECTED'
  | 'TIMELINE_NODE_MISMATCH'
  | 'TIMELINE_UNGRADED_CLIPS'
  | 'TIMELINE_VERSION_DRIFT';

export interface NodeAuditFinding {
  code: NodeAuditFindingCode;
  severity: AuditSeverity;
  title: string;
  detail: string;
  nodeIndices?: number[];
  clipNames?: string[];
}

export interface ClipNodeAuditReport {
  readOnly: true;
  auditedAt: string;
  projectName: string;
  timelineName: string;
  clipName: string;
  currentVersion: string | null;
  totalNodes: number;
  enabledNodes: number;
  disabledNodes: number;
  lutNodes: number;
  healthScore: number; // 0..100
  findings: NodeAuditFinding[];
  apiLimitations: string[];
}

export interface TimelineNodeAuditReport {
  readOnly: true;
  auditedAt: string;
  totalClips: number;
  gradedClips: number;
  ungradedClips: number;
  minNodes: number;
  maxNodes: number;
  medianNodes: number;
  distinctVersions: string[];
  consistencyScore: number; // 0..100
  findings: NodeAuditFinding[];
}

function normalizeStr(s: string | null | undefined): string {
  return (s ?? '').trim();
}

function isNeutralCdl(cdl: Record<string, unknown> | 'API_UNAVAILABLE' | undefined): boolean {
  if (!cdl || cdl === 'API_UNAVAILABLE') return true;
  const values = Object.values(cdl);
  if (values.length === 0) return true;
  return false;
}

/**
 * Strictly read-only audit of the currently active DaVinci Resolve clip's node graph.
 */
export function auditClipNodeStructure(status: DaVinciBridgeStatus | null): ClipNodeAuditReport {
  const auditedAt = new Date().toISOString();
  const projectName = status?.projectName || 'Sin proyecto';
  const timelineName = status?.timelineName || 'Sin timeline';
  const clipName = status?.clipName || 'Sin clip activo';
  const currentVersion = status?.currentVersion ?? null;
  const apiLimitations = Array.isArray(status?.apiLimitations) ? [...status.apiLimitations] : [];

  if (!status || !status.connected) {
    return {
      readOnly: true,
      auditedAt,
      projectName,
      timelineName,
      clipName,
      currentVersion,
      totalNodes: 0,
      enabledNodes: 0,
      disabledNodes: 0,
      lutNodes: 0,
      healthScore: 100,
      findings: [],
      apiLimitations: [
        ...apiLimitations,
        'Conecta DaVinci Resolve Studio (External Scripting = Local) para auditar el grafo de nodos.',
      ],
    };
  }

  // Normalize node list from either rich `nodeDetails` or fallback arrays (`nodeLabels`, `nodeLuts`, `nodeEnabled`)
  const rawNodes =
    Array.isArray(status.nodeDetails) && status.nodeDetails.length > 0
      ? status.nodeDetails
      : Array.from({ length: status.numNodes ?? 0 }, (_, i) => ({
          index: i + 1,
          label: status.nodeLabels?.[i] ?? '',
          enabled: status.nodeEnabled?.[i] ?? true,
          lut: status.nodeLuts?.[i] ?? '',
          tools: 'API_UNAVAILABLE' as const,
          cdl: 'API_UNAVAILABLE' as const,
        }));

  const findings: NodeAuditFinding[] = [];
  const totalNodes = rawNodes.length;
  const disabledIndices: number[] = [];
  const lutByPath = new Map<string, number[]>();
  const labelCounts = new Map<string, number[]>();
  const lutIndices: number[] = [];
  const redundantIndices: number[] = [];

  for (const node of rawNodes) {
    if (node.enabled === false) {
      disabledIndices.push(node.index);
    }

    const lut = normalizeStr(node.lut);
    if (lut) {
      lutIndices.push(node.index);
      const key = lut.toLowerCase();
      const arr = lutByPath.get(key) ?? [];
      arr.push(node.index);
      lutByPath.set(key, arr);
    }

    const label = normalizeStr(node.label);
    if (label) {
      const key = label.toLowerCase();
      const arr = labelCounts.get(key) ?? [];
      arr.push(node.index);
      labelCounts.set(key, arr);
    }

    const hasTools = Array.isArray(node.tools) && node.tools.length > 0;
    const toolsReadable = node.tools !== 'API_UNAVAILABLE';
    const cdlReadable = node.cdl !== 'API_UNAVAILABLE';
    // Flag potentially redundant pass-through ONLY when Resolve exposes tools/CDL or when enabled + empty label + no LUT in large graphs
    if (
      node.enabled !== false &&
      !lut &&
      !hasTools &&
      ((toolsReadable && cdlReadable && isNeutralCdl(node.cdl)) || (!label && totalNodes > 1))
    ) {
      redundantIndices.push(node.index);
    }
  }

  // 1. Disabled nodes
  if (disabledIndices.length > 0) {
    findings.push({
      code: 'DISABLED_NODE',
      severity: disabledIndices.length >= 3 ? 'warning' : 'info',
      title: `${disabledIndices.length} nodo${disabledIndices.length > 1 ? 's' : ''} deshabilitado${disabledIndices.length > 1 ? 's' : ''}`,
      detail: `Los nodos #${disabledIndices.join(', #')} están apagados (bypass). Revisa si son pruebas antiguas antes de entregar el proyecto.`,
      nodeIndices: disabledIndices,
    });
  }

  // 2. Duplicate LUTs
  for (const [lutKey, indices] of lutByPath.entries()) {
    if (indices.length > 1) {
      const shortName = lutKey.split(/[\\/]/).pop() || lutKey;
      findings.push({
        code: 'DUPLICATE_LUT',
        severity: 'warning',
        title: `LUT duplicada en ${indices.length} nodos`,
        detail: `La LUT "${shortName}" aparece aplicada repetidamente en los nodos #${indices.join(', #')}. Esto puede doblar el contraste o provocar recorte.`,
        nodeIndices: indices,
      });
    }
  }

  // 3. Duplicate node labels
  for (const [labelKey, indices] of labelCounts.entries()) {
    if (indices.length > 1) {
      findings.push({
        code: 'DUPLICATE_LABEL',
        severity: 'info',
        title: `Etiqueta de nodo duplicada ("${labelKey}")`,
        detail: `Los nodos #${indices.join(', #')} comparten la misma etiqueta, lo que dificulta el mantenimiento en proyectos colaborativos.`,
        nodeIndices: indices,
      });
    }
  }

  // 4. Complex graph & chained 3D LUTs
  if (totalNodes > 10) {
    findings.push({
      code: 'COMPLEX_GRAPH',
      severity: totalNodes > 16 ? 'warning' : 'info',
      title: `Estructura compleja (${totalNodes} nodos)`,
      detail: `El clip contiene ${totalNodes} nodos. Verifica que la arquitectura siga un orden fijo (CST → Balance → Look → Acabado) para mantener rendimiento en tiempo real.`,
    });
  }

  if (lutIndices.length >= 3) {
    findings.push({
      code: 'CHAINED_LUTS',
      severity: 'warning',
      title: `${lutIndices.length} LUTs encadenadas en serie`,
      detail: `Nodos #${lutIndices.join(', #')} aplican LUTs simultáneamente. Encadenar 3 o más LUTs 3D incrementa el riesgo de banding y pérdida de latitud.`,
      nodeIndices: lutIndices,
    });
  }

  // 5. Potentially redundant pass-through nodes
  if (redundantIndices.length > 0) {
    findings.push({
      code: 'REDUNDANT_PASSTHROUGH',
      severity: 'info',
      title: `${redundantIndices.length} posible${redundantIndices.length > 1 ? 's' : ''} nodo${redundantIndices.length > 1 ? 's' : ''} redundante${redundantIndices.length > 1 ? 's' : ''}`,
      detail: `Nodos #${redundantIndices.join(', #')} no tienen LUT ni etiqueta visible. (Nota: la API de Resolve no expone ruedas primarias/curvas internas; confirma visualmente antes de eliminar.)`,
      nodeIndices: redundantIndices,
    });
  }

  // 6. Include upstream Resolve Color Management / Input LUT conflicts
  if (Array.isArray(status.conflicts)) {
    for (const c of status.conflicts) {
      findings.push({
        code: 'CONFLICT_DETECTED',
        severity: c.severity === 'critical' ? 'critical' : 'warning',
        title: `Conflicto de pipeline (${c.code})`,
        detail: c.message,
      });
    }
  }

  // Compute objective health score (penalize critical/warning findings cleanly)
  let penalty = 0;
  for (const f of findings) {
    if (f.severity === 'critical') penalty += 25;
    else if (f.severity === 'warning') penalty += 12;
    else penalty += 4;
  }
  const healthScore = Math.max(0, Math.min(100, 100 - penalty));

  return {
    readOnly: true,
    auditedAt,
    projectName,
    timelineName,
    clipName,
    currentVersion,
    totalNodes,
    enabledNodes: totalNodes - disabledIndices.length,
    disabledNodes: disabledIndices.length,
    lutNodes: lutIndices.length,
    healthScore,
    findings,
    apiLimitations:
      apiLimitations.length > 0
        ? apiLimitations
        : [
            'La API pública de scripting de DaVinci Resolve Studio no permite leer valores internos de Lift/Gamma/Gain, Curves ni Qualifiers; la auditoría inspecciona estructura, estado activo/bypass, etiquetas, LUTs y metadatos de color.',
          ],
  };
}

/**
 * Strictly read-only cross-clip audit across all clips captured from a Resolve timeline.
 */
export function auditTimelineNodeConsistency(items: TimelineFrameItem[]): TimelineNodeAuditReport {
  const auditedAt = new Date().toISOString();
  if (items.length === 0) {
    return {
      readOnly: true,
      auditedAt,
      totalClips: 0,
      gradedClips: 0,
      ungradedClips: 0,
      minNodes: 0,
      maxNodes: 0,
      medianNodes: 0,
      distinctVersions: [],
      consistencyScore: 100,
      findings: [],
    };
  }

  const counts = items.map((i) => Math.max(0, i.numNodes || 0)).sort((a, b) => a - b);
  const minNodes = counts[0];
  const maxNodes = counts[counts.length - 1];
  const medianNodes = counts[Math.floor(counts.length / 2)];
  const gradedClips = items.filter((i) => i.hasGrade).length;
  const ungradedList = items.filter((i) => !i.hasGrade);
  const versionsSet = new Set<string>();
  for (const item of items) {
    if (item.version && item.version.trim()) versionsSet.add(item.version.trim());
  }
  const distinctVersions = Array.from(versionsSet);

  const findings: NodeAuditFinding[] = [];

  if (ungradedList.length > 0 && gradedClips > 0) {
    findings.push({
      code: 'TIMELINE_UNGRADED_CLIPS',
      severity: 'warning',
      title: `${ungradedList.length} clip${ungradedList.length > 1 ? 's' : ''} sin corrección en timeline`,
      detail: `Se detectaron ${ungradedList.length} clips sin grade activo frente a ${gradedClips} clips ya corregidos.`,
      clipNames: ungradedList.map((c) => c.name || `Clip #${c.index + 1}`),
    });
  }

  if (maxNodes - minNodes >= 4 && items.length >= 2) {
    const outliers = items
      .filter((c) => Math.abs((c.numNodes || 0) - medianNodes) >= 3)
      .map((c) => `${c.name || `Clip #${c.index + 1}`} (${c.numNodes} nodos)`);
    findings.push({
      code: 'TIMELINE_NODE_MISMATCH',
      severity: 'info',
      title: `Diferencia estructural entre clips (${minNodes}–${maxNodes} nodos)`,
      detail: `La mediana de la línea de tiempo es ${medianNodes} nodos, pero existen clips con estructuras distintas.`,
      clipNames: outliers,
    });
  }

  if (distinctVersions.length >= 3) {
    findings.push({
      code: 'TIMELINE_VERSION_DRIFT',
      severity: 'info',
      title: `${distinctVersions.length} versiones de color activas distintas`,
      detail: `La timeline mezcla versiones activas (${distinctVersions.slice(0, 5).join(', ')}). Revisa antes de exportar el máster.`,
    });
  }

  let penalty = 0;
  for (const f of findings) {
    penalty += f.severity === 'critical' ? 25 : f.severity === 'warning' ? 15 : 6;
  }

  return {
    readOnly: true,
    auditedAt,
    totalClips: items.length,
    gradedClips,
    ungradedClips: ungradedList.length,
    minNodes,
    maxNodes,
    medianNodes,
    distinctVersions,
    consistencyScore: Math.max(0, Math.min(100, 100 - penalty)),
    findings,
  };
}
