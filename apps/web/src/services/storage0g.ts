import { sha256Hex } from '@quiet-monument/crypto-core';
import { idbGet, idbSet } from './idbStore.js';

export interface ZeroGMirrorResult {
  uri: string | null;
  status: 'mirrored' | 'pending';
  error?: string;
}

export interface ZeroGMirrorAdapter {
  readonly isSandbox: boolean;
  mirrorEncryptedRelic(bytes: Uint8Array): Promise<ZeroGMirrorResult>;
  fetchEncryptedRelic(uri: string): Promise<Uint8Array>;
}

const DEFAULT_MIRROR_TIMEOUT_MS = 8000;

export class LocalSandboxZeroGAdapter implements ZeroGMirrorAdapter {
  readonly isSandbox = true;
  private readonly timeoutMs: number;

  constructor(timeoutMs = DEFAULT_MIRROR_TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
  }

  async mirrorEncryptedRelic(bytes: Uint8Array): Promise<ZeroGMirrorResult> {
    let timerId: ReturnType<typeof setTimeout> | undefined;
    try {
      const mirrorWork = (async (): Promise<ZeroGMirrorResult> => {
        const hex = await sha256Hex(bytes);
        const uri = `0g://local-${hex.slice(0, 16)}`;
        await idbSet('zerog_blobs', uri, bytes);
        return { uri, status: 'mirrored' };
      })();

      const timeoutPromise = new Promise<ZeroGMirrorResult>((resolve) => {
        timerId = setTimeout(() => {
          resolve({
            uri: null,
            status: 'pending',
            error: '0G Storage mirror timed out; primary archive remains sealed.',
          });
        }, this.timeoutMs);
      });

      return await Promise.race([mirrorWork, timeoutPromise]);
    } catch (err) {
      return {
        uri: null,
        status: 'pending',
        error: err instanceof Error ? err.message : '0G mirror deferred.',
      };
    } finally {
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    }
  }

  async fetchEncryptedRelic(uri: string): Promise<Uint8Array> {
    const trimmed = uri.trim();
    if (trimmed.startsWith('0g://local-')) {
      const bytes = await idbGet<Uint8Array>('zerog_blobs', trimmed);
      if (bytes === null) {
        throw new Error(`Sandbox 0G mirror archive not found for "${trimmed}".`);
      }
      return bytes;
    }

    if (trimmed.startsWith('https://')) {
      const response = await fetch(trimmed, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) {
        throw new Error(`0G mirror gateway returned HTTP ${response.status}.`);
      }
      return new Uint8Array(await response.arrayBuffer());
    }

    throw new Error(`Cannot fetch 0G pointer "${trimmed}" without an HTTPS gateway.`);
  }
}

export const defaultZeroGMirror: ZeroGMirrorAdapter = new LocalSandboxZeroGAdapter();
