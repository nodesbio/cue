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
}

// Optional so an OTA update landing on a binary built before this module
// existed degrades to 'unsupported' instead of crashing at import.
const native = requireOptionalNativeModule<NativeCueICloud>('CueICloud');

export async function readICloudDocument(name: string): Promise<ICloudReadResult> {
  if (!native) return { status: 'unsupported' };
  return native.readDocument(name);
}
