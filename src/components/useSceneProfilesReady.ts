import { useEffect, useState } from 'react';
import { LoadedStill } from '../types';
import { hasSceneProfiles, warmSceneProfiles } from '../engine/referenceMatcher';

/** True once every still has its scene/light profile cached (computed in background slices). */
export function useSceneProfilesReady(stills: LoadedStill[]): boolean {
  const key = stills.map((s) => s.id).join(',');
  const [readyKey, setReadyKey] = useState('');
  useEffect(() => {
    if (stills.every(hasSceneProfiles)) {
      setReadyKey(key);
      return;
    }
    return warmSceneProfiles(stills, () => setReadyKey(key));
    // key captures the identity of the still list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return readyKey === key;
}
