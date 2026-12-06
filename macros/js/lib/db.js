// Minimal promise wrapper around IndexedDB. Everything lives on the device; nothing is sent anywhere.

const DB_NAME = 'macros-app';
const DB_VERSION = 1;
// store name -> keyPath
export const STORES = { kv: 'key', foods: 'id', entries: 'id', weights: 'date', programs: 'id', goals: 'id', metrics: 'date' };

let dbp = null;

export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, keyPath] of Object.entries(STORES)) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database is open in another tab'));
  });
  return dbp;
}

function tx(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
    result = fn(t);
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function getAll(store) { const db = await openDb(); return reqP(db.transaction(store).objectStore(store).getAll()); }
export async function put(store, value) { const db = await openDb(); return tx(db, store, 'readwrite', (t) => { t.objectStore(store).put(value); }); }
export async function bulkPut(store, values) {
  const db = await openDb();
  return tx(db, store, 'readwrite', (t) => { const s = t.objectStore(store); for (const v of values) s.put(v); });
}
export async function del(store, key) { const db = await openDb(); return tx(db, store, 'readwrite', (t) => { t.objectStore(store).delete(key); }); }
export async function bulkDel(store, keys) {
  const db = await openDb();
  return tx(db, store, 'readwrite', (t) => { const s = t.objectStore(store); for (const k of keys) s.delete(k); });
}
export async function clear(store) { const db = await openDb(); return tx(db, store, 'readwrite', (t) => { t.objectStore(store).clear(); }); }
export async function kvSet(key, value) { return put('kv', { key, value }); }

/** Ask the browser not to evict our data under storage pressure. */
export async function requestPersistence() {
  try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch { /* ignore */ }
  return false;
}
