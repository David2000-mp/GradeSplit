import { useEffect } from 'react';
import type { ComparisonConfig, LoadedStill } from '../types';
import type { QCViewMode } from '../engine/qcViewEffects';
import { readGradeClipboardPacket, GradeAdjustmentPacket } from '../engine/gradeClipboard';
import type { StudioEditBridge } from '../components/PowerGradeStudio';
import type { PhotoEditBridge } from '../components/PhotoStudio';

interface UseAppShortcutsParams {
  workspaceView: 'viewer' | 'batch' | 'powergrade' | 'photo';
  studioEditBridgeRef: React.MutableRefObject<StudioEditBridge | null>;
  photoEditBridgeRef: React.MutableRefObject<PhotoEditBridge | null>;
  batchClips: LoadedStill[];
  selectedBatchClipId: string | null;
  sharedClipboard: GradeAdjustmentPacket | null;
  handleBatchUndo: () => void;
  handleBatchRedo: () => void;
  handleViewerUndo: () => void;
  handleViewerRedo: () => void;
  handleBatchCopyGrade: () => void;
  handleViewerCopyAdjustments: () => void;
  handleCopyClipboard: () => void;
  handleBatchPasteToTargets: (ids: string[]) => void;
  handleViewerPasteAdjustments: () => void;
  setShowBatchSelectivePaste: React.Dispatch<React.SetStateAction<boolean>>;
  setZenMode: React.Dispatch<React.SetStateAction<boolean>>;
  setQuickPeek: React.Dispatch<React.SetStateAction<'none' | 'ref' | 'final'>>;
  setShowScopes: React.Dispatch<React.SetStateAction<boolean>>;
  setQcViewMode: React.Dispatch<React.SetStateAction<QCViewMode>>;
  setProbeEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  setZoom: React.Dispatch<React.SetStateAction<number>>;
  setConfig: React.Dispatch<React.SetStateAction<ComparisonConfig>>;
  updateConfig: (patch: Partial<ComparisonConfig>) => void;
  showToast: (toast: { message: string; type: 'info' | 'success' | 'error' }, durationMs?: number) => void;
}

export function useAppShortcuts({
  workspaceView,
  studioEditBridgeRef,
  photoEditBridgeRef,
  batchClips,
  selectedBatchClipId,
  sharedClipboard,
  handleBatchUndo,
  handleBatchRedo,
  handleViewerUndo,
  handleViewerRedo,
  handleBatchCopyGrade,
  handleViewerCopyAdjustments,
  handleCopyClipboard,
  handleBatchPasteToTargets,
  handleViewerPasteAdjustments,
  setShowBatchSelectivePaste,
  setZenMode,
  setQuickPeek,
  setShowScopes,
  setQcViewMode,
  setProbeEnabled,
  setZoom,
  setConfig,
  updateConfig,
  showToast,
}: UseAppShortcutsParams): void {
  useEffect(() => {
    const isTyping = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      if (mod && !e.shiftKey && key === 'z') {
        e.preventDefault();
        if (workspaceView === 'powergrade') studioEditBridgeRef.current?.undo();
        else if (workspaceView === 'photo') photoEditBridgeRef.current?.undo();
        else if (workspaceView === 'batch') handleBatchUndo();
        else handleViewerUndo();
        return;
      }

      if ((mod && key === 'y') || (mod && e.shiftKey && key === 'z')) {
        e.preventDefault();
        if (workspaceView === 'powergrade') studioEditBridgeRef.current?.redo();
        else if (workspaceView === 'photo') photoEditBridgeRef.current?.redo();
        else if (workspaceView === 'batch') handleBatchRedo();
        else handleViewerRedo();
        return;
      }

      if (mod && key === 'c') {
        e.preventDefault();
        if (workspaceView === 'powergrade') {
          studioEditBridgeRef.current?.copyGrade();
        } else if (workspaceView === 'photo') {
          photoEditBridgeRef.current?.copyAdjustments();
        } else if (workspaceView === 'batch') {
          handleBatchCopyGrade();
        } else if (e.shiftKey) {
          handleViewerCopyAdjustments();
        } else {
          handleCopyClipboard();
        }
        return;
      }

      if (mod && key === 'v') {
        e.preventDefault();
        if (workspaceView === 'powergrade') {
          if (e.shiftKey) studioEditBridgeRef.current?.openSelectivePaste();
          else studioEditBridgeRef.current?.pasteGrade();
        } else if (workspaceView === 'photo') {
          if (e.shiftKey) photoEditBridgeRef.current?.openSelectivePaste();
          else photoEditBridgeRef.current?.pasteAdjustments();
        } else if (workspaceView === 'batch') {
          if (e.shiftKey) {
            if (!sharedClipboard && !readGradeClipboardPacket()) {
              showToast({ message: 'No hay ajustes copiados en el portapapeles.', type: 'info' }, 2600);
            } else {
              setShowBatchSelectivePaste(true);
            }
          } else {
            const ids = selectedBatchClipId ? [selectedBatchClipId] : batchClips.map((c) => c.id);
            handleBatchPasteToTargets(ids);
          }
        } else {
          handleViewerPasteAdjustments();
        }
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        setZenMode((prev) => !prev);
        return;
      }

      if (workspaceView !== 'viewer' || mod || e.altKey) return;

      if (key === 'a') {
        setQuickPeek('ref');
      } else if (key === 'b') {
        setQuickPeek('final');
      } else if (key === 's') {
        setShowScopes((prev) => !prev);
      } else if (key === 'f') {
        setQcViewMode((prev) => (prev === 'false-color' ? 'normal' : 'false-color'));
      } else if (key === 'm') {
        setQcViewMode((prev) => (prev === 'mono' ? 'normal' : 'mono'));
      } else if (key === 'i') {
        setProbeEnabled((prev) => !prev);
      } else if (key === 'r') {
        updateConfig({ splitPosition: 0.5 });
      } else if (key === '0') {
        setZoom(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        setConfig((prev) => ({
          ...prev,
          splitPosition: Math.max(0, +(prev.splitPosition - (e.shiftKey ? 0.05 : 0.01)).toFixed(3)),
        }));
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        setConfig((prev) => ({
          ...prev,
          splitPosition: Math.min(1, +(prev.splitPosition + (e.shiftKey ? 0.05 : 0.01)).toFixed(3)),
        }));
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key === 'a' || key === 'b') setQuickPeek('none');
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    batchClips,
    handleBatchCopyGrade,
    handleBatchPasteToTargets,
    handleBatchRedo,
    handleBatchUndo,
    handleCopyClipboard,
    handleViewerCopyAdjustments,
    handleViewerPasteAdjustments,
    handleViewerRedo,
    handleViewerUndo,
    photoEditBridgeRef,
    selectedBatchClipId,
    setConfig,
    setProbeEnabled,
    setQcViewMode,
    setQuickPeek,
    setShowBatchSelectivePaste,
    setShowScopes,
    setZenMode,
    setZoom,
    sharedClipboard,
    showToast,
    studioEditBridgeRef,
    updateConfig,
    workspaceView,
  ]);
}
