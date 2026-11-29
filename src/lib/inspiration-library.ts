import { sendRuntimeMessage } from "./runtime";
import { storageGet, storageSet } from "./storage";
import type {
  InspirationCaptureMode,
  InspirationConfig,
  InspirationFolder,
  InspirationFolderMeta,
  InspirationHostStatus,
  InspirationImageItem,
  InspirationListResult
} from "../types/inspiration";

export const INSPIRATION_CONFIG_KEY = "prompt-butler-inspiration-config";

export const defaultInspirationConfig: InspirationConfig = {
  configured: false,
  storageMode: "native",
  rootDir: "",
  captureMode: "confirm",
  folderMeta: {}
};

export function normalizeInspirationConfig(raw: Partial<InspirationConfig> | null | undefined): InspirationConfig {
  if (!raw || typeof raw !== "object") return { ...defaultInspirationConfig, folderMeta: {} };
  return {
    configured: Boolean(raw.configured),
    storageMode: raw.storageMode === "browser" ? "browser" : "native",
    rootDir: typeof raw.rootDir === "string" ? raw.rootDir : "",
    captureMode: raw.captureMode === "auto" || raw.captureMode === "off" ? raw.captureMode : "confirm",
    folderMeta: raw.folderMeta && typeof raw.folderMeta === "object" ? { ...raw.folderMeta } : {}
  };
}

export async function getInspirationConfig(): Promise<InspirationConfig> {
  const stored = await storageGet<Partial<InspirationConfig>>(INSPIRATION_CONFIG_KEY, defaultInspirationConfig);
  return normalizeInspirationConfig(stored);
}

export async function saveInspirationConfig(patch: Partial<InspirationConfig>): Promise<InspirationConfig> {
  const current = await getInspirationConfig();
  const next = normalizeInspirationConfig({
    ...current,
    ...patch,
    folderMeta: patch.folderMeta ?? current.folderMeta
  });
  await storageSet(INSPIRATION_CONFIG_KEY, next);
  return next;
}

export async function updateInspirationFolderMeta(folderName: string, meta: Partial<InspirationFolderMeta>): Promise<InspirationConfig> {
  const current = await getInspirationConfig();
  const nextMeta = {
    ...current.folderMeta,
    [folderName]: { ...(current.folderMeta[folderName] ?? {}), ...meta }
  };
  return saveInspirationConfig({ folderMeta: nextMeta });
}

export async function renameInspirationFolderMeta(oldName: string, newName: string): Promise<InspirationConfig> {
  const current = await getInspirationConfig();
  const nextMeta = { ...current.folderMeta };
  if (nextMeta[oldName]) {
    nextMeta[newName] = nextMeta[oldName];
    delete nextMeta[oldName];
  }
  return saveInspirationConfig({ folderMeta: nextMeta });
}

export async function reorderInspirationFolders(orderedNames: string[]): Promise<InspirationConfig> {
  const current = await getInspirationConfig();
  const nextMeta = { ...current.folderMeta };
  orderedNames.forEach((name, order) => {
    nextMeta[name] = { ...(nextMeta[name] ?? {}), order };
  });
  return saveInspirationConfig({ folderMeta: nextMeta });
}

export function sortInspirationFolders(folders: InspirationFolder[], folderMeta: Record<string, InspirationFolderMeta>): InspirationFolder[] {
  return [...folders]
    .map((folder, index) => ({
      ...folder,
      color: folderMeta[folder.name]?.color ?? folder.color ?? "blue",
      order: folderMeta[folder.name]?.order ?? folder.order ?? index + 1000
    }))
    .sort((left, right) => {
      const orderDiff = (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER);
      return orderDiff !== 0 ? orderDiff : left.name.localeCompare(right.name, "zh-CN");
    });
}

export function validateInspirationFolderName(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) throw new Error("请输入文件夹名称。");
  if (cleaned === "." || cleaned === ".." || /[\\/:*?"<>|]/.test(cleaned) || cleaned.endsWith(".")) {
    throw new Error("文件夹名称不能包含 \\ / : * ? \" < > | 或以小数点结尾。");
  }
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(cleaned)) {
    throw new Error("文件夹名称不能使用 Windows 系统保留名。");
  }
  return cleaned;
}

export function extractDroppedImageUrl(dataTransfer: DataTransfer): string | null {
  const html = dataTransfer.getData("text/html");
  if (html) {
    const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (match?.[1]) return match[1].replace(/&amp;/g, "&");
  }
  const uri = dataTransfer.getData("text/uri-list") || dataTransfer.getData("text/plain");
  if (uri) {
    const firstLine = uri.split(/\r?\n/).find((line) => line.trim() && !line.trim().startsWith("#"))?.trim();
    if (firstLine && (/^https?:\/\//i.test(firstLine) || /^data:image\//i.test(firstLine))) {
      return firstLine;
    }
  }
  return null;
}

export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片文件失败。"));
    reader.readAsDataURL(file);
  });
}

export async function pingInspirationHost(): Promise<InspirationHostStatus> {
  const res = await sendRuntimeMessage<{ ok: true; status: InspirationHostStatus }>({
    type: "inspiration:ping"
  });
  return res.status;
}

export async function pickInspirationFolder(initialPath?: string): Promise<{ path: string; cancelled: boolean }> {
  const res = await sendRuntimeMessage<{ ok: true; path: string; cancelled: boolean }>({
    type: "inspiration:pick-folder",
    payload: { initialPath }
  });
  return { path: res.path, cancelled: res.cancelled };
}

export async function openInspirationFolder(rootDir: string, folderName?: string): Promise<void> {
  await sendRuntimeMessage<{ ok: true }>({
    type: "inspiration:open-folder",
    payload: { rootDir, folderName }
  });
}

export async function listInspirationAssets(config: InspirationConfig): Promise<InspirationListResult> {
  const res = await sendRuntimeMessage<{ ok: true } & InspirationListResult>({
    type: "inspiration:list",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir }
  });
  return {
    rootDir: res.rootDir,
    folders: sortInspirationFolders(res.folders ?? [], config.folderMeta),
    images: res.images ?? []
  };
}

export async function createInspirationFolder(config: InspirationConfig, folderName: string): Promise<string> {
  const safe = validateInspirationFolderName(folderName);
  const res = await sendRuntimeMessage<{ ok: true; folderName: string }>({
    type: "inspiration:create-folder",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, folderName: safe }
  });
  return res.folderName;
}

export async function renameInspirationFolder(config: InspirationConfig, oldName: string, newName: string): Promise<string> {
  const safeNew = validateInspirationFolderName(newName);
  const res = await sendRuntimeMessage<{ ok: true; folderName: string }>({
    type: "inspiration:rename-folder",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, oldName, newName: safeNew }
  });
  await renameInspirationFolderMeta(oldName, res.folderName);
  return res.folderName;
}

export async function deleteInspirationFolder(config: InspirationConfig, folderName: string): Promise<{ recycled: boolean }> {
  const res = await sendRuntimeMessage<{ ok: true; recycled: boolean }>({
    type: "inspiration:delete-folder",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, folderName }
  });
  const current = await getInspirationConfig();
  if (current.folderMeta[folderName]) {
    const nextMeta = { ...current.folderMeta };
    delete nextMeta[folderName];
    await saveInspirationConfig({ folderMeta: nextMeta });
  }
  return { recycled: Boolean(res.recycled) };
}

export async function saveInspirationImage(
  config: InspirationConfig,
  payload: { folderName?: string; dataUrl?: string; sourceUrl?: string; fileName?: string; prefix?: string }
): Promise<{ item: InspirationImageItem; thumbnailUrl?: string }> {
  const res = await sendRuntimeMessage<{ ok: true; item: InspirationImageItem; thumbnailUrl?: string }>({
    type: "inspiration:save-image",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, ...payload }
  });
  return { item: res.item, thumbnailUrl: res.thumbnailUrl };
}

export async function moveInspirationImages(
  config: InspirationConfig,
  relativePaths: string[],
  targetFolder: string
): Promise<Array<{ from: string; to: string }>> {
  const res = await sendRuntimeMessage<{ ok: true; moved: Array<{ from: string; to: string }> }>({
    type: "inspiration:move-images",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, relativePaths, targetFolder }
  });
  return res.moved ?? [];
}

export async function deleteInspirationImages(
  config: InspirationConfig,
  relativePaths: string[]
): Promise<{ deleted: number; recycled: boolean }> {
  const res = await sendRuntimeMessage<{ ok: true; deleted: number; recycled: boolean }>({
    type: "inspiration:delete-images",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, relativePaths }
  });
  return { deleted: res.deleted ?? 0, recycled: Boolean(res.recycled) };
}

export async function loadInspirationThumbnail(config: InspirationConfig, relativePath: string, maxSize = 280): Promise<string> {
  const res = await sendRuntimeMessage<{ ok: true; dataUrl: string }>({
    type: "inspiration:thumbnail",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, relativePath, maxSize }
  });
  return res.dataUrl;
}

export async function loadInspirationThumbnailsBatch(
  config: InspirationConfig,
  relativePaths: string[],
  maxSize = 260
): Promise<Record<string, string>> {
  if (relativePaths.length === 0) return {};
  const res = await sendRuntimeMessage<{ ok: true; thumbnails?: Record<string, string> }>({
    type: "inspiration:thumbnails-batch",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, relativePaths, maxSize }
  });
  return res.thumbnails ?? {};
}

export async function loadInspirationImage(
  config: InspirationConfig,
  relativePath: string,
  maxDimension = 0
): Promise<{ dataUrl: string; width: number; height: number }> {
  const res = await sendRuntimeMessage<{ ok: true; dataUrl: string; width: number; height: number }>({
    type: "inspiration:read-image",
    payload: { storageMode: config.storageMode, rootDir: config.rootDir, relativePath, maxDimension }
  });
  return { dataUrl: res.dataUrl, width: res.width, height: res.height };
}

export async function checkInspirationClipboard(payload: {
  lastSequence?: number;
  lastHash?: string;
  seedOnly?: boolean;
  autoCommitRootDir?: string;
  autoCommitFolder?: string;
}) {
  return sendRuntimeMessage<{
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
    payload
  });
}

export async function commitInspirationClipboard(config: InspirationConfig, hash: string, folderName = "") {
  return sendRuntimeMessage<{ ok: true; item: InspirationImageItem; thumbnailUrl?: string }>({
    type: "inspiration:clipboard-commit",
    payload: { rootDir: config.rootDir, folderName, hash }
  });
}

export const CAPTURE_MODE_LABELS: Record<InspirationCaptureMode, string> = {
  confirm: "轻确认收图",
  auto: "连拍自动收图",
  off: "暂停监听"
};
