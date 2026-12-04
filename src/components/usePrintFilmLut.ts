import { useEffect, useRef, useState } from 'react';
import { parseCubeLutText } from '../engine/lutGenerator';
import { getRegisteredPrintFilmLut, registerPrintFilmLut } from '../engine/photochemicalEngine';
import { getPrintProfile } from '../engine/photochemicalProfiles';

export type PrintLutStatus = 'none' | 'loading' | 'ready' | 'missing';

// shortcut: Windows default Resolve LUT root, tried after the scanned library root (which may be another folder)
const DEFAULT_RESOLVE_LUT_ROOT = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT';

/**
 * Loads the official Resolve print LUT ("Film Looks/…") for a real print profile once and registers it in the
 * engine. Until it is ready the print stage is a bypass, so preview and exported LUTs never disagree.
 * `onReady` lets the caller force a recompile once the stage becomes live.
 */
export function usePrintFilmLut(profileId: string | null | undefined, libraryRoot: string | null | undefined, onReady: () => void): PrintLutStatus {
  const [status, setStatus] = useState<PrintLutStatus>('none');
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    const rel = profileId ? getPrintProfile(profileId).resolveFilmLut : undefined;
    if (!rel) {
      setStatus('none');
      return;
    }
    if (getRegisteredPrintFilmLut(rel)) {
      setStatus('ready');
      return;
    }
    let cancelled = false;
    setStatus('loading');
    const roots = [libraryRoot, DEFAULT_RESOLVE_LUT_ROOT].filter(Boolean) as string[];
    (async () => {
      try {
        let content: string | undefined;
        for (const root of roots) {
          const file = await window.electronAPI?.readLutTextByPath?.(`${root}\\${rel.replace(/\//g, '\\')}`);
          if (file?.content) {
            content = file.content;
            break;
          }
        }
        if (cancelled) return;
        if (!content) {
          setStatus('missing');
          return;
        }
        registerPrintFilmLut(rel, parseCubeLutText(content, rel).lut);
        setStatus('ready');
        onReadyRef.current();
      } catch {
        if (!cancelled) setStatus('missing');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profileId, libraryRoot]);

  return status;
}
