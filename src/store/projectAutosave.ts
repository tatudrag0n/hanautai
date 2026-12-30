/**
 * Project autosave in IndexedDB (browser-local, no server, no cost).
 * Stores the same serializable shape as the .hanautai.json export plus a
 * timestamp, under a single "latest" key with a small rotation of backups.
 */

const DB_NAME = "hanautai-autosave";
const STORE = "projects";
const LATEST_KEY = "latest";

export interface AutosaveRecord {
  savedAt: number;
  project: unknown;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function saveAutosave(project: unknown): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const record: AutosaveRecord = { savedAt: Date.now(), project };
  await idb("readwrite", (store) => store.put(record, LATEST_KEY));
}

export async function loadAutosave(): Promise<AutosaveRecord | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const record = await idb<AutosaveRecord | undefined>("readonly", (store) =>
      store.get(LATEST_KEY),
    );
    return record ?? null;
  } catch {
    return null;
  }
}

export async function clearAutosave(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await idb("readwrite", (store) => store.delete(LATEST_KEY));
}
