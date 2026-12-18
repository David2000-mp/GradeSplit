/**
 * INTENZA Color — Sanitized Commercial Support Diagnostics Bundle
 *
 * Exports a technical JSON snapshot for customer support without leaking private
 * local usernames, absolute user paths, or sensitive project file names.
 */
import type { DaVinciBridgeStatus } from '../types';
import type { TimelineOperationRun } from './timelineOperationLog';
import { summarizeTimelineRun } from './timelineOperationLog';

export interface SupportDiagnosticsBundle {
  schema: 'intenza-support-diagnostics-v1';
  generatedAt: string;
  product: 'INTENZA Color';
  vendor: 'INTENZA — Independent Creative Software';
  softwareVersion: string;
  runtime: {
    userAgent: string;
    platform: string;
    language: string;
    hardwareConcurrency: number | null;
    screen: { width: number; height: number; dpr: number } | null;
    webgl2Available: boolean;
    webglRenderer: string | null;
  };
  daVinciResolve: {
    connected: boolean;
    processRunning: boolean;
    version: string | null;
    hasTemplateDrx: boolean;
    numNodes: number | null;
    conflictCount: number;
    apiLimitationsCount: number;
  };
  premierePro: {
    installed: boolean;
    cepConnected: boolean;
  };
  workspace: {
    activeView: string;
    hasReference: boolean;
    hasFinalClip: boolean;
    batchRefCount: number;
    batchClipCount: number;
    excludedClipCount: number;
    lastTimelineRun: ReturnType<typeof summarizeTimelineRun> | null;
  };
}

/** Strips Windows/POSIX user home directory segments from any diagnostic string */
export function sanitizePathForSupport(raw: string): string {
  return String(raw || '')
    .replace(/[A-Za-z]:\\Users\\[^\\]+/gi, '<USER_HOME>')
    .replace(/\/Users\/[^/]+/g, '<USER_HOME>')
    .replace(/\/home\/[^/]+/g, '<USER_HOME>');
}

function probeWebGl2(): { available: boolean; renderer: string | null } {
  try {
    if (typeof document === 'undefined') return { available: false, renderer: null };
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return { available: false, renderer: null };
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : null;
    c.width = 0;
    c.height = 0;
    return { available: true, renderer };
  } catch {
    return { available: false, renderer: null };
  }
}

export function buildSupportDiagnosticsBundle(params: {
  softwareVersion: string;
  activeView: string;
  hasReference: boolean;
  hasFinalClip: boolean;
  batchRefCount: number;
  batchClipCount: number;
  excludedClipCount: number;
  resolveStatus: DaVinciBridgeStatus | null;
  premiereInstalled: boolean;
  premiereCepConnected: boolean;
  timelineRun: TimelineOperationRun | null;
}): SupportDiagnosticsBundle {
  const gl = probeWebGl2();
  const hasNav = typeof navigator !== 'undefined';
  const hasWin = typeof window !== 'undefined';

  return {
    schema: 'intenza-support-diagnostics-v1',
    generatedAt: new Date().toISOString(),
    product: 'INTENZA Color',
    vendor: 'INTENZA — Independent Creative Software',
    softwareVersion: params.softwareVersion,
    runtime: {
      userAgent: hasNav ? sanitizePathForSupport(navigator.userAgent) : 'node',
      platform: hasNav ? navigator.platform || 'unknown' : process.platform,
      language: hasNav ? navigator.language || 'es' : 'es',
      hardwareConcurrency: hasNav ? navigator.hardwareConcurrency ?? null : null,
      screen: hasWin
        ? {
            width: window.screen?.width ?? 0,
            height: window.screen?.height ?? 0,
            dpr: window.devicePixelRatio ?? 1,
          }
        : null,
      webgl2Available: gl.available,
      webglRenderer: gl.renderer,
    },
    daVinciResolve: {
      connected: Boolean(params.resolveStatus?.connected),
      processRunning: Boolean(params.resolveStatus?.processRunning),
      version: params.resolveStatus?.version ?? null,
      hasTemplateDrx: Boolean(params.resolveStatus?.hasTemplateDrx),
      numNodes: params.resolveStatus?.numNodes ?? null,
      conflictCount: params.resolveStatus?.conflicts?.length ?? 0,
      apiLimitationsCount: params.resolveStatus?.apiLimitations?.length ?? 0,
    },
    premierePro: {
      installed: params.premiereInstalled,
      cepConnected: params.premiereCepConnected,
    },
    workspace: {
      activeView: params.activeView,
      hasReference: params.hasReference,
      hasFinalClip: params.hasFinalClip,
      batchRefCount: params.batchRefCount,
      batchClipCount: params.batchClipCount,
      excludedClipCount: params.excludedClipCount,
      lastTimelineRun: params.timelineRun ? summarizeTimelineRun(params.timelineRun) : null,
    },
  };
}
