import type { InspirationFolder, InspirationImageItem } from "../types/inspiration";

const THUMB_DB_NAME = "promi-inspiration-thumb-cache-v1";
const THUMB_DB_VERSION = 1;
const THUMB_STORE = "thumbs";
const MAX_PERSISTED_THUMBS = 600;

interface ListSnapshot {
  folders: InspirationFolder[];
  images: InspirationImageItem[];
}

interface PersistedThumbRow {
  cacheKey: string;
  dataUrl: string;
  touchedAt: number;
}

const memoryListCache = new Map<string, ListSnapshot>();
const memoryThumbByKey = new Map<string, string>();
const memoryThumbById = new Map<string, Record<string, string>>();
const memoryPreviewCache = new Map<string, string>();

let dbPromise: Promise<IDBDatabase> | null = null;

function openThumbDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === "undefined") return null;
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(THUMB_DB_NAME, THUMB_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(THUMB_STORE)) {
          db.createObjectStore(THUMB_STORE, { keyPath: "cacheKey" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error ?? new Error("Failed to open thumbnail cache DB"));
      };
    });
  }
  return dbPromise;
}

export function getScopeKey(storageMode: "native" | "browser", rootDir: string): string {
  return storageMode === "native" ? `native:${rootDir.trim().toLowerCase()}` : "browser:local";
}

export function buildThumbCacheKey(scopeKey: string, item: Pick<InspirationImageItem, "id" | "modifiedAt" | "size">): string {
  return `${scopeKey}|${item.id}|${item.modifiedAt}|${item.size}`;
}

export function getMemoryListSnapshot(scopeKey: string): ListSnapshot | null {
  return memoryListCache.get(scopeKey) ?? null;
}

export function setMemoryListSnapshot(scopeKey: string, snapshot: ListSnapshot): void {
  memoryListCache.set(scopeKey, snapshot);
}

export function getMemoryThumbsForScope(scopeKey: string): Record<string, string> {
  return { ...(memoryThumbById.get(scopeKey) ?? {}) };
}

export function getMemoryThumbByKey(cacheKey: string): string | undefined {
  return memoryThumbByKey.get(cacheKey);
}

export function setMemoryThumb(scopeKey: string, item: Pick<InspirationImageItem, "id" | "modifiedAt" | "size">, dataUrl: string): void {
  const key = buildThumbCacheKey(scopeKey, item);
  memoryThumbByKey.set(key, dataUrl);
  const byId = memoryThumbById.get(scopeKey) ?? {};
  byId[item.id] = dataUrl;
  memoryThumbById.set(scopeKey, byId);
}

export function getMemoryPreview(scopeKey: string, item: Pick<InspirationImageItem, "id" | "modifiedAt" | "size">): string | undefined {
  return memoryPreviewCache.get(buildThumbCacheKey(scopeKey, item));
}

export function setMemoryPreview(scopeKey: string, item: Pick<InspirationImageItem, "id" | "modifiedAt" | "size">, dataUrl: string): void {
  memoryPreviewCache.set(buildThumbCacheKey(scopeKey, item), dataUrl);
  if (memoryPreviewCache.size > 80) {
    const oldest = memoryPreviewCache.keys().next().value;
    if (oldest) memoryPreviewCache.delete(oldest);
  }
}

export async function readPersistedThumbs(
  scopeKey: string,
  items: InspirationImageItem[]
): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const missingFromRam: Array<{ id: string; cacheKey: string }> = [];

  for (const item of items) {
    const cacheKey = buildThumbCacheKey(scopeKey, item);
    const ramHit = memoryThumbByKey.get(cacheKey);
    if (ramHit) {
      found[item.id] = ramHit;
    } else {
      missingFromRam.push({ id: item.id, cacheKey });
    }
  }

  if (missingFromRam.length === 0) return found;

  try {
    const db = await openThumbDb();
    if (!db) return found;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(THUMB_STORE, "readonly");
      const store = tx.objectStore(THUMB_STORE);
      for (const entry of missingFromRam) {
        const req = store.get(entry.cacheKey);
        req.onsuccess = () => {
          const row = req.result as PersistedThumbRow | undefined;
          if (row?.dataUrl) {
            found[entry.id] = row.dataUrl;
            memoryThumbByKey.set(entry.cacheKey, row.dataUrl);
            const byId = memoryThumbById.get(scopeKey) ?? {};
            byId[entry.id] = row.dataUrl;
            memoryThumbById.set(scopeKey, byId);
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Cache read errors are non-fatal; native host will regenerate thumbnails.
  }

  return found;
}

export async function writePersistedThumbs(
  scopeKey: string,
  entries: Array<{ item: InspirationImageItem; dataUrl: string }>
): Promise<void> {
  if (entries.length === 0) return;
  const now = Date.now();
  for (const { item, dataUrl } of entries) {
    setMemoryThumb(scopeKey, item, dataUrl);
  }

  try {
    const db = await openThumbDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(THUMB_STORE, "readwrite");
      const store = tx.objectStore(THUMB_STORE);
      for (const { item, dataUrl } of entries) {
        store.put({
          cacheKey: buildThumbCacheKey(scopeKey, item),
          dataUrl,
          touchedAt: now
        } satisfies PersistedThumbRow);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });

    // Periodically cap persisted cache size so IndexedDB stays lightweight.
    const countTx = db.transaction(THUMB_STORE, "readonly");
    const countReq = countTx.objectStore(THUMB_STORE).count();
    countReq.onsuccess = () => {
      if (countReq.result <= MAX_PERSISTED_THUMBS) return;
      const pruneTx = db.transaction(THUMB_STORE, "readwrite");
      const store = pruneTx.objectStore(THUMB_STORE);
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const rows = (allReq.result as PersistedThumbRow[]).sort((a, b) => a.touchedAt - b.touchedAt);
        const excess = rows.length - Math.floor(MAX_PERSISTED_THUMBS * 0.85);
        for (let i = 0; i < excess; i++) {
          store.delete(rows[i].cacheKey);
        }
      };
    };
  } catch {
    // Ignore quota or private-mode IDB errors.
  }
}
