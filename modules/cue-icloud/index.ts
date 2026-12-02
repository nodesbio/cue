import { requireOptionalNativeModule } from 'expo';

/** Outcome of one read from Cue's iCloud container. Mirrors CueICloudModule.swift. */
export type ICloudReadResult =
  | { status: 'ok'; text: string; current: boolean; modifiedAt?: number }
  | { status: 'no-account' } // no iCloud account / iCloud Drive off / Cue disabled
  | { status: 'missing' } // nothing written by the Mac yet
  | { status: 'downloading' } // iCloud knows the file but it isn't local yet
  | { status: 'error'; error: string }
  | { status: 'unsupported' }; // build without the native module (old binary, Android, tests)

interface NativeCueICloud {
  readDocument(name: string): Promise<ICloudReadResult>;
  startWatching(name: string): void;
  stopWatching(): void;
  addListener(event: 'onChange', fn: () => void): { remove(): void };
}

// Optional so an OTA update landing on a binary built before this module
// existed degrades to 'unsupported' instead of crashing at import.
const native = requireOptionalNativeModule<NativeCueICloud>('CueICloud');

export async function readICloudDocument(name: string): Promise<ICloudReadResult> {
  if (!native) return { status: 'unsupported' };
  return native.readDocument(name);
}

/**
 * Watch `name` in the container: iOS pulls newer versions from iCloud as they
 * land and `onChange` fires so the caller can re-read. Returns an unsubscribe.
 * Single watcher per app (one native query); a second call replaces the first.
 */
export function watchICloudDocument(name: string, onChange: () => void): () => void {
  if (!native) return () => {};
  const sub = native.addListener('onChange', onChange);
  native.startWatching(name);
  return () => {
    sub.remove();
    native.stopWatching();
  };
}
