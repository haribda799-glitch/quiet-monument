const DB_NAME = 'quiet_monument_sandbox_v1';
const DB_VERSION = 1;

export type SandboxStoreName =
  | 'drafts'
  | 'arweave_blobs'
  | 'zerog_blobs'
  | 'chain_records'
  | 'chain_meta';

const ALL_STORES: readonly SandboxStoreName[] = [
  'drafts',
  'arweave_blobs',
  'zerog_blobs',
  'chain_records',
  'chain_meta',
];

const memoryFallback = new Map<SandboxStoreName, Map<string, unknown>>();

function getMemoryStore(name: SandboxStoreName): Map<string, unknown> {
  let map = memoryFallback.get(name);
  if (map === undefined) {
    map = new Map<string, unknown>();
    memoryFallback.set(name, map);
  }
  return map;
}

export function resetSandboxMemoryStores(): void {
  for (const name of ALL_STORES) {
    getMemoryStore(name).clear();
  }
}

export function tightCopyBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function cloneStoredValue<T>(value: T): T {
  if (value instanceof Uint8Array) {
    return tightCopyBytes(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneStoredValue(item)) as unknown as T;
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneStoredValue(v);
    }
    return out as T;
  }
  return value;
}

function hasIndexedDb(): boolean {
  return typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB !== undefined;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openSandboxDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) {
    return Promise.resolve(null);
  }
  if (dbPromise !== null) {
    return dbPromise;
  }

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        for (const storeName of ALL_STORES) {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName);
          }
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

export async function idbGet<T>(storeName: SandboxStoreName, key: string): Promise<T | null> {
  const db = await openSandboxDb();
  if (db === null) {
    const mem = getMemoryStore(storeName);
    if (!mem.has(key)) {
      return null;
    }
    return cloneStoredValue(mem.get(key) as T);
  }

  return new Promise<T | null>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => {
      resolve(req.result === undefined ? null : (req.result as T));
    };
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB read failed in ${storeName}.`));
  });
}

export async function idbSet<T>(storeName: SandboxStoreName, key: string, value: T): Promise<void> {
  const cloned = cloneStoredValue(value);
  const db = await openSandboxDb();
  if (db === null) {
    getMemoryStore(storeName).set(key, cloned);
    return;
  }

  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(cloned, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB write failed in ${storeName}.`));
  });
}

export async function idbDelete(storeName: SandboxStoreName, key: string): Promise<void> {
  const db = await openSandboxDb();
  if (db === null) {
    getMemoryStore(storeName).delete(key);
    return;
  }

  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB delete failed in ${storeName}.`));
  });
}

export async function idbGetAll<T>(storeName: SandboxStoreName): Promise<T[]> {
  const db = await openSandboxDb();
  if (db === null) {
    return Array.from(getMemoryStore(storeName).values()).map((val) => cloneStoredValue(val as T));
  }

  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB list failed in ${storeName}.`));
  });
}
