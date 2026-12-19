/**
 * BlobStore over IndexedDB (ring 3). Two object stores, so the list of what is stored can be
 * read without reading the data. Used from a window or a worker.
 */
import type { BlobStore } from "../../core/src/platform.ts";

const DATA = "data", META = "meta";

export function openBlobs(factory: any, name: string): Promise<BlobStore> {
  return new Promise((resolve, reject) => {
    const open = factory.open(name, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(DATA);
      open.result.createObjectStore(META);
    };
    open.onerror = () => reject(open.error ?? new Error("storage did not open"));
    open.onblocked = () => reject(new Error("storage is held by another tab"));
    open.onsuccess = () => {
      const db = open.result;
      // Another tab wants to delete or upgrade it: let go, later calls reject.
      db.onversionchange = () => db.close();
      resolve(storeOver(db));
    };
  });
}

function storeOver(db: any): BlobStore {
  // What is stored can be made again, so a write need not wait for the disk.
  const write = (names: string[], work: (t: any) => void): Promise<void> => new Promise((resolve, reject) => {
    const t = db.transaction(names, "readwrite", { durability: "relaxed" });
    t.oncomplete = () => resolve();
    t.onabort = t.onerror = () => reject(t.error ?? new Error("storage write failed"));
    work(t);
  });
  return {
    entries: () => new Promise((resolve, reject) => {
      const s = db.transaction(META).objectStore(META);
      const keys = s.getAllKeys(), values = s.getAll();
      values.onsuccess = () => resolve(keys.result.map((key: unknown, i: number) => ({ key: String(key), bytes: Number(values.result[i]?.b), used: Number(values.result[i]?.u) })));
      keys.onerror = values.onerror = () => reject(values.error ?? keys.error);
    }),
    get: (keys) => new Promise((resolve, reject) => {
      const t = db.transaction(DATA), s = t.objectStore(DATA);
      const out: (ArrayBuffer | null)[] = keys.map(() => null);
      keys.forEach((k, i) => {
        const r = s.get(k);
        r.onsuccess = () => { if (r.result instanceof ArrayBuffer) out[i] = r.result; };
      });
      t.oncomplete = () => resolve(out);
      t.onabort = t.onerror = () => reject(t.error ?? new Error("storage read failed"));
    }),
    put: (items) => write([DATA, META], (t) => {
      for (const i of items) {
        t.objectStore(DATA).put(i.data, i.key);
        t.objectStore(META).put({ b: i.data.byteLength, u: i.used }, i.key);
      }
    }),
    touch: (items) => write([META], (t) => { for (const i of items) t.objectStore(META).put({ b: i.bytes, u: i.used }, i.key); }),
    remove: (keys) => write([DATA, META], (t) => { for (const k of keys) { t.objectStore(DATA).delete(k); t.objectStore(META).delete(k); } }),
    clear: () => write([DATA, META], (t) => { t.objectStore(DATA).clear(); t.objectStore(META).clear(); }),
    close: () => db.close(),
  };
}
