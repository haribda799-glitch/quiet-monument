import { sha256Hex } from '@quiet-monument/crypto-core';
import { idbGet, idbSet } from './idbStore.js';

export interface ArweaveStorageAdapter {
  readonly isSandbox: boolean;
  uploadEncryptedRelic(bytes: Uint8Array): Promise<{ uri: string; txId: string }>;
  fetchEncryptedRelic(uri: string): Promise<Uint8Array>;
}

const ARWEAVE_GATEWAY_BASE = 'https://arweave.net/';
const TX_ID_REGEX = /^[A-Za-z0-9_-]{32,64}$/;

export class LocalSandboxArweaveAdapter implements ArweaveStorageAdapter {
  readonly isSandbox = true;

  async uploadEncryptedRelic(bytes: Uint8Array): Promise<{ uri: string; txId: string }> {
    const hex = await sha256Hex(bytes);
    const txId = `local-${hex.slice(0, 16)}`;
    const uri = `ar://${txId}`;
    await idbSet('arweave_blobs', uri, bytes);
    return { uri, txId };
  }

  async fetchEncryptedRelic(uri: string): Promise<Uint8Array> {
    const trimmed = uri.trim();
    if (trimmed.startsWith('ar://local-')) {
      const localBytes = await idbGet<Uint8Array>('arweave_blobs', trimmed);
      if (localBytes === null) {
        throw new Error(`Sandbox Arweave archive not found for "${trimmed}".`);
      }
      return localBytes;
    }

    let endpoint: string;
    if (trimmed.startsWith('ar://')) {
      const txId = trimmed.slice('ar://'.length).replace(/^\/+/, '');
      if (!TX_ID_REGEX.test(txId)) {
        throw new Error(`Invalid Arweave transaction pointer "${trimmed}".`);
      }
      endpoint = `${ARWEAVE_GATEWAY_BASE}${txId}`;
    } else if (trimmed.startsWith('https://')) {
      endpoint = trimmed;
    } else {
      throw new Error(`Unsupported Arweave URI "${trimmed}".`);
    }

    const response = await fetch(endpoint, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) {
      throw new Error(`Arweave gateway returned HTTP ${response.status}.`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}

export const defaultArweaveStorage: ArweaveStorageAdapter = new LocalSandboxArweaveAdapter();
