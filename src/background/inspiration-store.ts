import { fetchImageAsDataUrl } from "./example-image-store";
import type { InspirationFolder, InspirationHostStatus, InspirationImageItem, InspirationListResult } from "../types/inspiration";

const NATIVE_HOST_NAME = "com.promptbutler.window";
const DB_NAME = "promi-inspiration-fallback-v1";
const DB_VERSION = 1;
const STORE_FOLDERS = "folders";
const STORE_IMAGES = "images";

interface BrowserFolderRow {
  name: string;
  updatedAt: string;
}

interface BrowserImageRow {
  id: string;
  name: string;
  folder: string;
  dataUrl: string;
  size: number;
  width: number;
  height: number;
  createdAt: string;
  modifiedAt: string;
}

function openFallbackDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
        db.createObjectStore(STORE_FOLDERS, { keyPath: "name" });
      }
      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        db.createObjectStore(STORE_IMAGES, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开灵感集本地数据库。"));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("数据库操作失败。"));
  });
}

function validateFolderName(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) throw new Error("文件夹名称不能为空。");
  if (cleaned === "." || cleaned === ".." || /[\\/:*?"<>|]/.test(cleaned) || cleaned.endsWith(".")) {
    throw new Error("文件夹名称不能包含 \\ / : * ? \" < > | 等特殊字符。");
  }
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(cleaned)) {
    throw new Error("文件夹名称不能使用系统保留名。");
  }
  return cleaned;
}

function sendNative<T extends { ok: boolean; message?: string }>(payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!chrome.runtime?.sendNativeMessage) {
      reject(new Error("当前环境不支持本地助手通信。"));
      return;
    }
    chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, payload, (response) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message || "未连接到 Windows 本地同步助手。"));
        return;
      }
      if (!response || typeof response !== "object") {
        reject(new Error("本地同步助手未返回有效数据。"));
        return;
      }
      if (!response.ok) {
        reject(new Error(response.message || "本地同步操作失败。"));
        return;
      }
      resolve(response as T);
    });
  });
}

export async function pingInspirationNativeHost(): Promise<InspirationHostStatus> {
  try {
    const res = await sendNative<{ ok: true; version?: number; capabilities?: string[]; defaultRootDir?: string }>({
      type: "inspiration:ping"
    });
    const caps = Array.isArray(res.capabilities) ? res.capabilities : [];
    if (!caps.includes("fs-sync")) {
      return {
        available: false,
        capabilities: caps,
        defaultRootDir: "",
        message: "本地置顶助手版本较旧，请重新运行安装脚本升级以启用灵感集本地同步。"
      };
    }
    return {
      available: true,
      version: res.version ?? 2,
      capabilities: caps,
      defaultRootDir: res.defaultRootDir || ""
    };
  } catch (error) {
    return {
      available: false,
      capabilities: [],
      defaultRootDir: "",
      message: error instanceof Error ? error.message : "未检测到 Windows 本地同步助手。"
    };
  }
}

export async function nativePickFolder(initialPath?: string) {
  return sendNative<{ ok: true; path: string; cancelled: boolean }>({
    type: "inspiration:pick-folder",
    initialPath: initialPath ?? ""
  });
}

export async function nativeOpenFolder(rootDir: string, folderName?: string) {
  return sendNative<{ ok: true; path: string }>({
    type: "inspiration:open-folder",
    rootDir,
    folderName: folderName ?? ""
  });
}

export async function nativeListAssets(rootDir: string): Promise<InspirationListResult> {
  const res = await sendNative<{ ok: true; rootDir: string; folders: InspirationFolder[]; images: InspirationImageItem[] }>({
    type: "inspiration:list",
    rootDir
  });
  return {
    rootDir: res.rootDir,
    folders: res.folders ?? [],
    images: res.images ?? []
  };
}

export async function nativeCreateFolder(rootDir: string, folderName: string) {
  return sendNative<{ ok: true; folderName: string }>({
    type: "inspiration:create-folder",
    rootDir,
    folderName: validateFolderName(folderName)
  });
}

export async function nativeRenameFolder(rootDir: string, oldName: string, newName: string) {
  return sendNative<{ ok: true; folderName: string }>({
    type: "inspiration:rename-folder",
    rootDir,
    oldName: validateFolderName(oldName),
    newName: validateFolderName(newName)
  });
}

export async function nativeDeleteFolder(rootDir: string, folderName: string) {
  return sendNative<{ ok: true; recycled: boolean }>({
    type: "inspiration:delete-folder",
    rootDir,
    folderName: validateFolderName(folderName)
  });
}

export async function nativeSaveImage(payload: {
  rootDir: string;
  folderName?: string;
  dataUrl?: string;
  sourceUrl?: string;
  fileName?: string;
  prefix?: string;
}) {
  const dataUrl = payload.dataUrl || (payload.sourceUrl ? await fetchImageAsDataUrl(payload.sourceUrl) : "");
  if (!dataUrl) throw new Error("缺少图片内容。");
  return sendNative<{ ok: true; item: InspirationImageItem; thumbnailUrl?: string }>({
    type: "inspiration:save-image",
    rootDir: payload.rootDir,
    folderName: payload.folderName ?? "",
    dataUrl,
    fileName: payload.fileName ?? "",
    prefix: payload.prefix ?? "灵感"
  });
}

export async function nativeMoveImages(rootDir: string, relativePaths: string[], targetFolder: string) {
  return sendNative<{ ok: true; moved: Array<{ from: string; to: string }> }>({
    type: "inspiration:move-images",
    rootDir,
    relativePaths,
    targetFolder
  });
}

export async function nativeDeleteImages(rootDir: string, relativePaths: string[]) {
  return sendNative<{ ok: true; deleted: number; recycled: boolean }>({
    type: "inspiration:delete-images",
    rootDir,
    relativePaths
  });
}

export async function nativeGetThumbnail(rootDir: string, relativePath: string, maxSize = 280) {
  const res = await sendNative<{ ok: true; dataUrl: string }>({
    type: "inspiration:thumbnail",
    rootDir,
    relativePath,
    maxSize
  });
  return res.dataUrl;
}

export async function nativeGetThumbnailsBatch(rootDir: string, relativePaths: string[], maxSize = 260): Promise<Record<string, string>> {
  if (relativePaths.length === 0) return {};
  try {
    const res = await sendNative<{ ok: true; thumbnails?: Record<string, string> }>({
      type: "inspiration:thumbnails-batch",
      rootDir,
      relativePaths,
      maxSize
    });
    return res.thumbnails ?? {};
  } catch {
    // Graceful fallback for older v2 native hosts that don't yet support batch thumbnails.
    const out: Record<string, string> = {};
    for (const rel of relativePaths.slice(0, 6)) {
      try {
        out[rel] = await nativeGetThumbnail(rootDir, rel, maxSize);
      } catch {
        // Ignore single failures.
      }
    }
    return out;
  }
}

export async function nativeReadImage(rootDir: string, relativePath: string, maxDimension = 0) {
  const first = await sendNative<{
    ok: true;
    mimeType: string;
    width: number;
    height: number;
    chunkIndex: number;
    totalChunks: number;
    chunk: string;
  }>({
    type: "inspiration:read-image",
    rootDir,
    relativePath,
    maxDimension,
    chunkIndex: 0
  });
  const parts = [first.chunk];
  for (let i = 1; i < first.totalChunks; i++) {
    const next = await sendNative<{ ok: true; chunk: string }>({
      type: "inspiration:read-image",
      rootDir,
      relativePath,
      maxDimension,
      chunkIndex: i
    });
    parts.push(next.chunk);
  }
  return {
    dataUrl: `data:${first.mimeType};base64,${parts.join("")}`,
    width: first.width,
    height: first.height
  };
}

export async function nativeClipboardCheck(payload: {
  lastSequence?: number;
  lastHash?: string;
  seedOnly?: boolean;
  autoCommitRootDir?: string;
  autoCommitFolder?: string;
}) {
  return sendNative<{
    ok: true;
    sequence: number;
    changed: boolean;
    hasImage: boolean;
    hash?: string;
    width?: number;
    height?: number;
    committed?: boolean;
    item?: InspirationImageItem;
    previewDataUrl?: string;
  }>({
    type: "inspiration:clipboard-check",
    ...payload
  });
}

export async function nativeClipboardCommit(payload: { rootDir: string; folderName?: string; hash: string }) {
  return sendNative<{ ok: true; item: InspirationImageItem; thumbnailUrl?: string }>({
    type: "inspiration:clipboard-commit",
    rootDir: payload.rootDir,
    folderName: payload.folderName ?? "",
    hash: payload.hash
  });
}

// Browser-local IndexedDB fallback (used before installing Windows Native Host or on macOS).
export async function browserListAssets(): Promise<InspirationListResult> {
  const db = await openFallbackDb();
  const tx = db.transaction([STORE_FOLDERS, STORE_IMAGES], "readonly");
  const [folderRows, imageRows] = await Promise.all([
    idbRequest<BrowserFolderRow[]>(tx.objectStore(STORE_FOLDERS).getAll()),
    idbRequest<BrowserImageRow[]>(tx.objectStore(STORE_IMAGES).getAll())
  ]);
  const counts = new Map<string, number>();
  for (const img of imageRows) {
    if (img.folder) counts.set(img.folder, (counts.get(img.folder) ?? 0) + 1);
  }
  const folders: InspirationFolder[] = folderRows.map((row) => ({
    name: row.name,
    count: counts.get(row.name) ?? 0,
    updatedAt: row.updatedAt
  }));
  const images: InspirationImageItem[] = imageRows
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    .map((row) => ({
      id: row.id,
      name: row.name,
      folder: row.folder,
      size: row.size,
      width: row.width,
      height: row.height,
      createdAt: row.createdAt,
      modifiedAt: row.modifiedAt,
      thumbnailUrl: row.dataUrl
    }));
  return { rootDir: "", folders, images };
}

export async function browserCreateFolder(folderName: string) {
  const safe = validateFolderName(folderName);
  const db = await openFallbackDb();
  const tx = db.transaction(STORE_FOLDERS, "readwrite");
  const store = tx.objectStore(STORE_FOLDERS);
  const existing = await idbRequest<BrowserFolderRow | undefined>(store.get(safe));
  if (existing) throw new Error(`已存在同名文件夹：${safe}`);
  await idbRequest(store.put({ name: safe, updatedAt: new Date().toISOString() }));
  return { folderName: safe };
}

export async function browserRenameFolder(oldName: string, newName: string) {
  const safeOld = validateFolderName(oldName);
  const safeNew = validateFolderName(newName);
  if (safeOld === safeNew) return { folderName: safeNew };
  const db = await openFallbackDb();
  const tx = db.transaction([STORE_FOLDERS, STORE_IMAGES], "readwrite");
  const folderStore = tx.objectStore(STORE_FOLDERS);
  const imageStore = tx.objectStore(STORE_IMAGES);
  const current = await idbRequest<BrowserFolderRow | undefined>(folderStore.get(safeOld));
  if (!current) throw new Error(`未找到文件夹：${safeOld}`);
  const dup = await idbRequest<BrowserFolderRow | undefined>(folderStore.get(safeNew));
  if (dup) throw new Error(`已存在同名文件夹：${safeNew}`);
  await idbRequest(folderStore.delete(safeOld));
  await idbRequest(folderStore.put({ name: safeNew, updatedAt: new Date().toISOString() }));
  const images = await idbRequest<BrowserImageRow[]>(imageStore.getAll());
  for (const img of images) {
    if (img.folder === safeOld) {
      await idbRequest(imageStore.put({ ...img, folder: safeNew }));
    }
  }
  return { folderName: safeNew };
}

export async function browserDeleteFolder(folderName: string) {
  const safe = validateFolderName(folderName);
  const db = await openFallbackDb();
  const tx = db.transaction([STORE_FOLDERS, STORE_IMAGES], "readwrite");
  await idbRequest(tx.objectStore(STORE_FOLDERS).delete(safe));
  const imageStore = tx.objectStore(STORE_IMAGES);
  const images = await idbRequest<BrowserImageRow[]>(imageStore.getAll());
  for (const img of images) {
    if (img.folder === safe) {
      await idbRequest(imageStore.delete(img.id));
    }
  }
  return { recycled: false };
}

export async function browserSaveImage(payload: {
  folderName?: string;
  dataUrl?: string;
  sourceUrl?: string;
  fileName?: string;
  width?: number;
  height?: number;
}) {
  const dataUrl = payload.dataUrl || (payload.sourceUrl ? await fetchImageAsDataUrl(payload.sourceUrl) : "");
  if (!dataUrl) throw new Error("缺少图片内容。");
  const folder = payload.folderName ? validateFolderName(payload.folderName) : "";
  const now = new Date().toISOString();
  const id = `browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const name = payload.fileName?.trim() || `灵感_${now.slice(0, 19).replace(/:/g, "").replace(/-/g, "").replace("T", "_")}.png`;
  const row: BrowserImageRow = {
    id,
    name,
    folder,
    dataUrl,
    size: Math.round((dataUrl.length * 3) / 4),
    width: payload.width ?? 0,
    height: payload.height ?? 0,
    createdAt: now,
    modifiedAt: now
  };
  const db = await openFallbackDb();
  const tx = db.transaction([STORE_FOLDERS, STORE_IMAGES], "readwrite");
  if (folder) {
    const existing = await idbRequest<BrowserFolderRow | undefined>(tx.objectStore(STORE_FOLDERS).get(folder));
    if (!existing) {
      await idbRequest(tx.objectStore(STORE_FOLDERS).put({ name: folder, updatedAt: now }));
    }
  }
  await idbRequest(tx.objectStore(STORE_IMAGES).put(row));
  const item: InspirationImageItem = {
    id: row.id,
    name: row.name,
    folder: row.folder,
    size: row.size,
    width: row.width,
    height: row.height,
    createdAt: row.createdAt,
    modifiedAt: row.modifiedAt,
    thumbnailUrl: row.dataUrl
  };
  return { item, thumbnailUrl: row.dataUrl };
}

export async function browserMoveImages(ids: string[], targetFolder: string) {
  const safeTarget = targetFolder ? validateFolderName(targetFolder) : "";
  const db = await openFallbackDb();
  const tx = db.transaction([STORE_FOLDERS, STORE_IMAGES], "readwrite");
  const imageStore = tx.objectStore(STORE_IMAGES);
  if (safeTarget) {
    const existing = await idbRequest<BrowserFolderRow | undefined>(tx.objectStore(STORE_FOLDERS).get(safeTarget));
    if (!existing) {
      await idbRequest(tx.objectStore(STORE_FOLDERS).put({ name: safeTarget, updatedAt: new Date().toISOString() }));
    }
  }
  const moved: Array<{ from: string; to: string }> = [];
  for (const id of ids) {
    const row = await idbRequest<BrowserImageRow | undefined>(imageStore.get(id));
    if (!row || row.folder === safeTarget) continue;
    await idbRequest(imageStore.put({ ...row, folder: safeTarget, modifiedAt: new Date().toISOString() }));
    moved.push({ from: id, to: id });
  }
  return { moved };
}

export async function browserDeleteImages(ids: string[]) {
  const db = await openFallbackDb();
  const tx = db.transaction(STORE_IMAGES, "readwrite");
  const store = tx.objectStore(STORE_IMAGES);
  let deleted = 0;
  for (const id of ids) {
    const existing = await idbRequest<BrowserImageRow | undefined>(store.get(id));
    if (existing) {
      await idbRequest(store.delete(id));
      deleted++;
    }
  }
  return { deleted, recycled: false };
}

export async function browserReadImage(id: string) {
  const db = await openFallbackDb();
  const tx = db.transaction(STORE_IMAGES, "readonly");
  const row = await idbRequest<BrowserImageRow | undefined>(tx.objectStore(STORE_IMAGES).get(id));
  if (!row) throw new Error("图片不存在。");
  return { dataUrl: row.dataUrl, width: row.width, height: row.height };
}
