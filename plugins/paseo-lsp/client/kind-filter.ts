import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSettings } from '@getpaseo/plugin/client';
import { symbolFilter } from '../shared/settings.ts';

// The kinds that the outline and both symbol dialogs hide, per host. The dialogs open from actions, which cannot read
// settings, so a mounted component keeps this store in step with the device settings through useKindFilterSync.
export type KindFilter = { get(): readonly number[]; set(hidden: readonly number[]): void; subscribe(listener: () => void): () => void };
const none: readonly number[] = [];
const filters = new Map<string, readonly number[]>(), unsaved = new Set<string>(), listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
export const getHiddenKinds = (hostId: string) => filters.get(hostId) ?? none;
export function setHiddenKinds(hostId: string, hidden: readonly number[]) { filters.set(hostId, hidden); unsaved.add(hostId); changed(); }
export function subscribeHiddenKinds(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export const kindFilter = (hostId: string): KindFilter => ({ get: () => getHiddenKinds(hostId), set: hidden => setHiddenKinds(hostId, hidden), subscribe: subscribeHiddenKinds });

const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((kind, index) => kind === b[index]);
// Loads the stored filter, and saves the latest change once the previous save has finished. A failed save, such as a
// conflict with another window, reloads the stored filter instead.
export function useKindFilterSync(hostId: string) {
  const settings = useSettings(symbolFilter);
  const local = useSyncExternalStore(subscribeHiddenKinds, () => getHiddenKinds(hostId));
  const saving = useRef(false);
  const [, rerun] = useState(0);
  useEffect(() => {
    if (saving.current || settings.saving || (settings.status !== 'ready' && settings.status !== 'invalid')) return;
    const stored = settings.status === 'ready' ? settings.values.hidden : none;
    if (!unsaved.has(hostId)) { if (!same(stored, local)) { filters.set(hostId, stored); changed(); } return; }
    if (same(stored, local)) { unsaved.delete(hostId); return; }
    saving.current = true;
    void settings.save({ hidden: [...local] }, settings.revision).then(saved => {
      saving.current = false;
      if (saved) rerun(count => count + 1); else { unsaved.delete(hostId); void settings.reload(); }
    });
  });
}
