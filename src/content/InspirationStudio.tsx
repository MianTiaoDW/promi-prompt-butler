import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import FolderFloat from "../components/FolderFloat/FolderFloat";
import { JellyState } from "../components/JellyState";
import { FolderColorPicker } from "./FolderColorPicker";
import { ImagePreviewModal } from "./ImagePreviewModal";
import { InspirationHoverPreview } from "./InspirationHoverPreview";
import {
  ArrowLeft,
  Camera,
  Check,
  CheckSquare,
  Copy,
  Download,
  FolderOpen,
  FolderPlus,
  ImagePlus,
  LoaderCircle,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  X
} from "../components/PromiIcons";
import { getFolderColor } from "../lib/folder-colors";
import { downloadSelfContainedNativeHostInstaller } from "../lib/native-host-installer";
import { moveOrderedId } from "../lib/prompt-organization";
import {
  CAPTURE_MODE_LABELS,
  createInspirationFolder,
  deleteInspirationFolder,
  deleteInspirationImages,
  extractDroppedImageUrl,
  fileToDataUrl,
  listInspirationAssets,
  loadInspirationImage,
  loadInspirationThumbnailsBatch,
  moveInspirationImages,
  openInspirationFolder,
  pickInspirationFolder,
  pingInspirationHost,
  renameInspirationFolder,
  reorderInspirationFolders,
  saveInspirationConfig,
  saveInspirationImage,
  sortInspirationFolders,
  updateInspirationFolderMeta,
  validateInspirationFolderName
} from "../lib/inspiration-library";
import {
  getMemoryListSnapshot,
  getMemoryPreview,
  getMemoryThumbsForScope,
  getScopeKey,
  readPersistedThumbs,
  setMemoryListSnapshot,
  setMemoryPreview,
  setMemoryThumb,
  writePersistedThumbs
} from "../lib/inspiration-cache";
import { showToast } from "../lib/toast";
import type {
  InspirationCaptureMode,
  InspirationConfig,
  InspirationFolder,
  InspirationHostStatus,
  InspirationImageItem
} from "../types/inspiration";

const INTERNAL_DRAG_MIME = "application/x-promi-inspiration-ids";
const FOLDER_DRAG_MIME = "application/x-promi-inspiration-folder";

interface InspirationStudioProps {
  config: InspirationConfig;
  onConfigChange: (next: InspirationConfig) => void;
  activeFolder: string | null;
  onActiveFolderChange: (folder: string | null) => void;
  refreshToken: number;
  onFoldersSync?: (folders: InspirationFolder[]) => void;
}

function InspirationFolderCard({
  folder,
  disabled,
  isDropHover,
  dropBadgeText,
  onOpen,
  onRename,
  onHover,
  labelEditor
}: {
  folder: InspirationFolder;
  disabled: boolean;
  isDropHover: boolean;
  dropBadgeText?: string;
  onOpen: () => void;
  onRename: () => void;
  onHover: (open: boolean) => void;
  labelEditor?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(146);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(96, el.clientWidth)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const color = getFolderColor(folder.color);
  return (
    <div className={`collection-folder inspiration-folder-card ${isDropHover ? "is-drop-hover" : ""}`} ref={ref}>
      <FolderFloat
        width={width}
        height={Math.round(width * 0.74)}
        spread={Math.min(width / 2 - 10, 110)}
        lift={24}
        tilt={4}
        physics={false}
        label={folder.name}
        labelEditor={labelEditor}
        sublabel={`${folder.count} 张`}
        items={[]}
        folderColor={color.back}
        frontColor={color.front}
        labelColor={color.ink}
        itemColor="var(--bg-elevated)"
        itemTextColor="var(--text-primary)"
        disabled={disabled}
        onOpenFolder={onOpen}
        onRename={onRename}
        onOpenChange={onHover}
      />
      {isDropHover && dropBadgeText ? (
        <span className="inspiration-folder-drop-pill">{dropBadgeText}</span>
      ) : null}
    </div>
  );
}

export function InspirationStudio({
  config,
  onConfigChange,
  activeFolder,
  onActiveFolderChange,
  refreshToken,
  onFoldersSync
}: InspirationStudioProps) {
  const reduceMotion = useReducedMotion();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const scopeKey = useMemo(() => getScopeKey(config.storageMode, config.rootDir), [config.rootDir, config.storageMode]);
  const [hostStatus, setHostStatus] = useState<InspirationHostStatus | null>(null);
  const [checkingHost, setCheckingHost] = useState(false);
  const [setupPathDraft, setSetupPathDraft] = useState(config.rootDir);
  const [showPathSettings, setShowPathSettings] = useState(false);
  const [savingSetup, setSavingSetup] = useState(false);

  const [rawFolders, setRawFolders] = useState<InspirationFolder[]>(() => getMemoryListSnapshot(scopeKey)?.folders ?? []);
  const [images, setImages] = useState<InspirationImageItem[]>(() => getMemoryListSnapshot(scopeKey)?.images ?? []);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [thumbMap, setThumbMap] = useState<Record<string, string>>(() => getMemoryThumbsForScope(scopeKey));

  const folders = useMemo(
    () => sortInspirationFolders(rawFolders, config.folderMeta),
    [config.folderMeta, rawFolders]
  );

  // Sync RAM cache immediately when switching storage scope (e.g. changing rootDir).
  useEffect(() => {
    const snapshot = getMemoryListSnapshot(scopeKey);
    if (snapshot) {
      setRawFolders(snapshot.folders);
      setImages(snapshot.images);
    }
    const cachedThumbs = getMemoryThumbsForScope(scopeKey);
    if (Object.keys(cachedThumbs).length > 0) {
      setThumbMap((prev) => ({ ...cachedThumbs, ...prev }));
    }
  }, [scopeKey]);

  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [folderNameDraft, setFolderNameDraft] = useState("");
  const [folderColorDraft, setFolderColorDraft] = useState("blue");
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const cancelRenameRef = useRef(false);
  const [hoveredFolder, setHoveredFolder] = useState<string | null>(null);
  const [openColorMenu, setOpenColorMenu] = useState<string | null>(null);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchMoveTarget, setBatchMoveTarget] = useState("");

  const [draggingIds, setDraggingIds] = useState<string[]>([]);
  const [dropFolderTarget, setDropFolderTarget] = useState<string | null>(null);
  const [draggingFolder, setDraggingFolder] = useState<string | null>(null);
  const [dropFolderSortTarget, setDropFolderSortTarget] = useState<string | null>(null);
  const folderDragOrderRef = useRef<string[]>([]);
  const folderDragEndedAtRef = useRef(0);
  const folderSortingRef = useRef(false);
  const folderDroppingRef = useRef(false);
  const [dropBackToRoot, setDropBackToRoot] = useState(false);
  const [isExternalDragOver, setIsExternalDragOver] = useState(false);
  const externalDragDepthRef = useRef(0);

  const finishFolderDrag = () => {
    if (folderDroppingRef.current) return;
    setDraggingFolder(null);
    setDropFolderSortTarget(null);
    folderDragOrderRef.current = [];
  };

  const previewFolders = useMemo(() => {
    if (!draggingFolder || !dropFolderSortTarget) return folders;
    const byName = new Map(folders.map((folder) => [folder.name, folder]));
    const originalNames = folderDragOrderRef.current.length
      ? folderDragOrderRef.current
      : folders.map((folder) => folder.name);
    const previewNames = moveOrderedId(originalNames, draggingFolder, dropFolderSortTarget);
    return [
      ...previewNames.filter((name) => byName.has(name)).map((name) => byName.get(name)!),
      ...folders.filter((folder) => !originalNames.includes(folder.name))
    ];
  }, [draggingFolder, dropFolderSortTarget, folders]);

  const moveInspirationFolderOrder = async (sourceName: string, targetName: string) => {
    if (sourceName === targetName || folderSortingRef.current) return;
    folderSortingRef.current = true;
    try {
      const baseNames = folderDragOrderRef.current.length
        ? folderDragOrderRef.current
        : folders.map((folder) => folder.name);
      const nextNames = moveOrderedId(baseNames, sourceName, targetName);
      const nextConfig = await reorderInspirationFolders(nextNames);
      const nextFolders = sortInspirationFolders(rawFolders, nextConfig.folderMeta);
      setRawFolders(nextFolders);
      onFoldersSync?.(nextFolders);
      onConfigChange(nextConfig);
      showToast("文件夹顺序已保存");
    } catch {
      showToast("保存文件夹顺序失败，请重试", "error");
    } finally {
      folderSortingRef.current = false;
    }
  };

  const [hoverPreview, setHoverPreview] = useState<{ item: InspirationImageItem; rect: DOMRect; url: string | null } | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const hoveredIdRef = useRef<string | null>(null);

  const [lightboxImage, setLightboxImage] = useState<{ id: string; url: string; alt: string } | null>(null);
  const [busyMessage, setBusyMessage] = useState("");
  const [downloadingInstaller, setDownloadingInstaller] = useState(false);

  const extensionId = typeof chrome !== "undefined" && chrome.runtime?.id ? chrome.runtime.id : "<你的扩展ID>";
  const installCommand = `powershell -ExecutionPolicy Bypass -File scripts/install-native-host.ps1 -ExtensionId ${extensionId}`;

  const handleDownloadInstaller = async () => {
    if (downloadingInstaller) return;
    setDownloadingInstaller(true);
    try {
      const filename = await downloadSelfContainedNativeHostInstaller(
        typeof chrome !== "undefined" && chrome.runtime?.id ? chrome.runtime.id : undefined
      );
      showToast(`已下载 ${filename}，打开压缩包双击 Install-Promi-Helper.cmd 即可安装`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "下载安装程序失败，请重试", "error");
    } finally {
      setDownloadingInstaller(false);
    }
  };

  const checkHost = useCallback(async (notify = false) => {
    setCheckingHost(true);
    try {
      const status = await pingInspirationHost();
      setHostStatus(status);
      setSetupPathDraft((current) => current || status.defaultRootDir || "");
      if (notify) {
        if (status.available) {
          showToast("已成功连接到本机同步助手！");
        } else {
          showToast(`仍未检测到本机助手：${status.message || "请确认已运行安装程序并重新加载扩展"}`, "error");
        }
      }
      return status;
    } finally {
      setCheckingHost(false);
    }
  }, []);

  useEffect(() => {
    if (!config.configured || showPathSettings || config.storageMode === "browser") {
      void checkHost();
    }
  }, [checkHost, config.configured, config.storageMode, showPathSettings]);

  useEffect(() => {
    if (config.rootDir) setSetupPathDraft(config.rootDir);
  }, [config.rootDir]);

  const refreshAssets = useCallback(async (targetConfig = config) => {
    if (!targetConfig.configured) return;
    const targetScope = getScopeKey(targetConfig.storageMode, targetConfig.rootDir);
    setLoading(true);
    setLoadError("");
    try {
      const listed = await listInspirationAssets(targetConfig);
      setRawFolders(listed.folders);
      setImages(listed.images);
      setMemoryListSnapshot(targetScope, { folders: listed.folders, images: listed.images });
      onFoldersSync?.(listed.folders);
      setSelectedIds((current) => {
        const valid = new Set(listed.images.map((item) => item.id));
        return current.filter((id) => valid.has(id));
      });
      if (activeFolder && !listed.folders.some((f) => f.name === activeFolder)) {
        onActiveFolderChange(null);
      }
      const inlineThumbs: Record<string, string> = {};
      for (const img of listed.images) {
        if (img.thumbnailUrl) {
          inlineThumbs[img.id] = img.thumbnailUrl;
          setMemoryThumb(targetScope, img, img.thumbnailUrl);
        }
      }
      const persistedThumbs = await readPersistedThumbs(targetScope, listed.images);
      const merged = { ...persistedThumbs, ...inlineThumbs };
      if (Object.keys(merged).length > 0) {
        setThumbMap((prev) => ({ ...prev, ...merged }));
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "读取灵感集目录失败，请检查本地路径与同步助手。");
    } finally {
      setLoading(false);
    }
  }, [activeFolder, config, onActiveFolderChange, onFoldersSync]);

  useEffect(() => {
    if (config.configured) {
      void refreshAssets(config);
    }
  }, [config.configured, config.rootDir, config.storageMode, refreshToken, refreshAssets]);

  const visibleImages = useMemo(
    () => images.filter((img) => img.folder === (activeFolder ?? "")),
    [activeFolder, images]
  );

  const backgroundImages = useMemo(
    () => images.filter((img) => img.folder !== (activeFolder ?? "")),
    [activeFolder, images]
  );

  // Batch-load uncached thumbnails: visible images first, then silently pre-warm subfolder images into RAM + IndexedDB.
  useEffect(() => {
    if (!config.configured || config.storageMode !== "native" || images.length === 0) return;

    let cancelled = false;
    const loadMissingList = async (targets: InspirationImageItem[]) => {
      const hydrated = await readPersistedThumbs(scopeKey, targets);
      if (cancelled) return;
      if (Object.keys(hydrated).length > 0) {
        setThumbMap((prev) => ({ ...prev, ...hydrated }));
      }

      const missing = targets.filter((item) => !item.thumbnailUrl && !hydrated[item.id]);
      if (missing.length === 0) return;

      const byId = new Map(missing.map((item) => [item.id, item]));
      let queue = missing.map((item) => item.id);
      const BATCH_SIZE = 14;

      while (!cancelled && queue.length > 0) {
        const slice = queue.slice(0, BATCH_SIZE);
        try {
          const batch = await loadInspirationThumbnailsBatch(config, slice, 260);
          if (cancelled) return;
          const entries: Array<{ item: InspirationImageItem; dataUrl: string }> = [];
          const returnedIds = new Set<string>();
          for (const [id, dataUrl] of Object.entries(batch)) {
            const item = byId.get(id);
            if (item && dataUrl) {
              entries.push({ item, dataUrl });
              returnedIds.add(id);
            }
          }
          if (entries.length > 0) {
            const patch: Record<string, string> = {};
            for (const { item, dataUrl } of entries) patch[item.id] = dataUrl;
            setThumbMap((prev) => ({ ...prev, ...patch }));
            void writePersistedThumbs(scopeKey, entries);
          }
          if (returnedIds.size === 0) {
            queue = queue.slice(BATCH_SIZE);
          } else {
            queue = queue.filter((id) => !returnedIds.has(id));
          }
        } catch {
          queue = queue.slice(BATCH_SIZE);
        }
      }
    };

    void (async () => {
      await loadMissingList(visibleImages);
      if (!cancelled && backgroundImages.length > 0) {
        // Silently pre-warm subfolder thumbnails so entering any folder displays instantaneously.
        await loadMissingList(backgroundImages.slice(0, 60));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [backgroundImages, config, images.length, scopeKey, visibleImages]);

  useEffect(() => () => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
  }, []);

  const clearHoverPreview = useCallback(() => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    hoveredIdRef.current = null;
    setHoverPreview(null);
  }, []);

  const handleTileMouseEnter = (item: InspirationImageItem, event: MouseEvent<HTMLElement>) => {
    if (draggingIds.length > 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    hoveredIdRef.current = item.id;
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      if (hoveredIdRef.current !== item.id) return;
      const cached = getMemoryPreview(scopeKey, item);
      const fallbackThumb = item.thumbnailUrl || thumbMap[item.id] || null;
      setHoverPreview({ item, rect, url: cached || fallbackThumb });
      if (!cached && config.storageMode === "native") {
        void loadInspirationImage(config, item.id, 1080)
          .then((loaded) => {
            setMemoryPreview(scopeKey, item, loaded.dataUrl);
            if (hoveredIdRef.current === item.id) {
              setHoverPreview((prev) => (prev && prev.item.id === item.id ? { ...prev, url: loaded.dataUrl } : prev));
            }
          })
          .catch(() => {});
      }
    }, 180);
  };

  const openLightbox = async (item: InspirationImageItem) => {
    clearHoverPreview();
    const fallbackUrl = getMemoryPreview(scopeKey, item) || item.thumbnailUrl || thumbMap[item.id];
    if (fallbackUrl) {
      setLightboxImage({ id: item.id, url: fallbackUrl, alt: item.name });
    }
    if (config.storageMode === "native") {
      try {
        const full = await loadInspirationImage(config, item.id, 0);
        setMemoryPreview(scopeKey, item, full.dataUrl);
        setLightboxImage({ id: item.id, url: full.dataUrl, alt: item.name });
      } catch {
        if (!fallbackUrl) showToast("读取原图失败，请重试", "error");
      }
    }
  };

  const handlePickNativeDir = async () => {
    try {
      const picked = await pickInspirationFolder(setupPathDraft || hostStatus?.defaultRootDir || "");
      if (!picked.cancelled && picked.path) {
        setSetupPathDraft(picked.path);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "无法打开文件夹选择器，请确认已安装本地同步助手。", "error");
    }
  };

  const handleSaveNativeSetup = async () => {
    const trimmed = setupPathDraft.trim();
    if (!trimmed) {
      showToast("请先选择或填写本地存储文件夹路径", "error");
      return;
    }
    setSavingSetup(true);
    try {
      const next = await saveInspirationConfig({
        configured: true,
        storageMode: "native",
        rootDir: trimmed,
        captureMode: config.captureMode === "off" ? "confirm" : config.captureMode
      });
      await listInspirationAssets(next);
      onConfigChange(next);
      setShowPathSettings(false);
      showToast("本地存储路径已保存并完成同步");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "保存路径失败，请检查路径或本地同步助手。", "error");
    } finally {
      setSavingSetup(false);
    }
  };

  const handleUseBrowserFallback = async () => {
    setSavingSetup(true);
    try {
      const next = await saveInspirationConfig({
        configured: true,
        storageMode: "browser",
        rootDir: "",
        captureMode: "off"
      });
      onConfigChange(next);
      setShowPathSettings(false);
      showToast("已开启浏览器本地灵感空间");
    } finally {
      setSavingSetup(false);
    }
  };

  const ingestImages = useCallback(
    async (
      sources: Array<{ dataUrl?: string; sourceUrl?: string; fileName?: string; prefix?: string }>,
      targetFolder = activeFolder ?? ""
    ) => {
      if (!config.configured || sources.length === 0) return;
      setBusyMessage(`正在收藏 ${sources.length} 张图片…`);
      let savedCount = 0;
      let lastError = "";
      try {
        for (const src of sources) {
          try {
            const res = await saveInspirationImage(config, {
              folderName: targetFolder,
              dataUrl: src.dataUrl,
              sourceUrl: src.sourceUrl,
              fileName: src.fileName,
              prefix: src.prefix
            });
            savedCount++;
            if (res.thumbnailUrl) {
              setThumbMap((prev) => ({ ...prev, [res.item.id]: res.thumbnailUrl! }));
              void writePersistedThumbs(scopeKey, [{ item: res.item, dataUrl: res.thumbnailUrl }]);
            }
          } catch (error) {
            lastError = error instanceof Error ? error.message : "保存图片失败";
          }
        }
        if (savedCount > 0) {
          await refreshAssets(config);
          showToast(
            targetFolder
              ? `已收入 ${savedCount} 张图片到「${targetFolder}」`
              : `已收入 ${savedCount} 张图片到灵感集`
          );
        } else if (lastError) {
          showToast(lastError, "error");
        }
      } finally {
        setBusyMessage("");
      }
    },
    [activeFolder, config, refreshAssets]
  );

  const handleExternalDrop = async (event: DragEvent<HTMLElement>, explicitFolder?: string) => {
    if (
      event.dataTransfer.types.includes(INTERNAL_DRAG_MIME) ||
      event.dataTransfer.types.includes(FOLDER_DRAG_MIME)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    externalDragDepthRef.current = 0;
    setIsExternalDragOver(false);
    setDropFolderTarget(null);

    const files = Array.from(event.dataTransfer.files || []).filter((file) =>
      file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)
    );
    if (files.length > 0) {
      const prepared = await Promise.all(
        files.map(async (file) => ({
          dataUrl: await fileToDataUrl(file),
          fileName: file.name
        }))
      );
      await ingestImages(prepared, explicitFolder ?? activeFolder ?? "");
      return;
    }

    const droppedUrl = extractDroppedImageUrl(event.dataTransfer);
    if (droppedUrl) {
      await ingestImages(
        [droppedUrl.startsWith("data:image/") ? { dataUrl: droppedUrl } : { sourceUrl: droppedUrl }],
        explicitFolder ?? activeFolder ?? ""
      );
      return;
    }

    showToast("未识别到可收藏的图片文件或图片链接", "error");
  };

  // Support Ctrl+V direct image paste while viewing InspirationStudio.
  useEffect(() => {
    if (!config.configured) return;
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const items = Array.from(event.clipboardData?.items || []);
      const imageFiles = items
        .filter((item) => item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
      if (imageFiles.length === 0) return;
      event.preventDefault();
      void Promise.all(
        imageFiles.map(async (file) => ({
          dataUrl: await fileToDataUrl(file),
          fileName: file.name && file.name !== "image.png" ? file.name : "",
          prefix: "截图"
        }))
      ).then((prepared) => ingestImages(prepared, activeFolder ?? ""));
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [activeFolder, config.configured, ingestImages]);

  const handleCreateFolder = async () => {
    try {
      const safeName = validateInspirationFolderName(folderNameDraft);
      await createInspirationFolder(config, safeName);
      const nextConfig = await updateInspirationFolderMeta(safeName, {
        color: folderColorDraft,
        order: folders.length
      });
      onConfigChange(nextConfig);
      setIsCreatingFolder(false);
      setFolderNameDraft("");
      setFolderColorDraft("blue");
      await refreshAssets(nextConfig);
      showToast(
        config.storageMode === "native"
          ? `已新建文件夹「${safeName}」并同步到本地目录`
          : `已新建文件夹「${safeName}」`
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "新建文件夹失败", "error");
    }
  };

  const handleRenameFolder = async (oldName: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === oldName) {
      setRenamingFolder(null);
      setRenameDraft("");
      return;
    }
    try {
      const renamed = await renameInspirationFolder(config, oldName, trimmed);
      const nextMeta = { ...config.folderMeta };
      if (nextMeta[oldName]) {
        nextMeta[renamed] = nextMeta[oldName];
        delete nextMeta[oldName];
      }
      const nextConfig = { ...config, folderMeta: nextMeta };
      onConfigChange(nextConfig);
      if (activeFolder === oldName) onActiveFolderChange(renamed);
      setRenamingFolder(null);
      setRenameDraft("");
      await refreshAssets(nextConfig);
      showToast(`文件夹已重命名为「${renamed}」`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "重命名文件夹失败", "error");
    }
  };

  const handleDeleteFolder = async (folderName: string) => {
    try {
      const res = await deleteInspirationFolder(config, folderName);
      const nextMeta = { ...config.folderMeta };
      delete nextMeta[folderName];
      const nextConfig = { ...config, folderMeta: nextMeta };
      onConfigChange(nextConfig);
      if (activeFolder === folderName) onActiveFolderChange(null);
      await refreshAssets(nextConfig);
      showToast(res.recycled ? `文件夹「${folderName}」已移入回收站` : `已删除文件夹「${folderName}」`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "删除文件夹失败", "error");
    }
  };

  const handleMoveIds = async (ids: string[], targetFolder: string) => {
    if (ids.length === 0) return;
    clearHoverPreview();
    setBusyMessage(`正在移动 ${ids.length} 张图片…`);
    try {
      await moveInspirationImages(config, ids, targetFolder);
      setSelectedIds([]);
      setSelectionMode(false);
      await refreshAssets(config);
      showToast(
        targetFolder
          ? `已将 ${ids.length} 张图片移入「${targetFolder}」`
          : `已将 ${ids.length} 张图片移回散图区`
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "移动图片失败", "error");
    } finally {
      setBusyMessage("");
    }
  };

  const handleDeleteIds = async (ids: string[]) => {
    if (ids.length === 0) return;
    clearHoverPreview();
    try {
      const res = await deleteInspirationImages(config, ids);
      setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
      if (ids.length === selectedIds.length) setSelectionMode(false);
      await refreshAssets(config);
      showToast(res.recycled ? `已将 ${res.deleted || ids.length} 张图片移入回收站` : `已删除 ${res.deleted || ids.length} 张图片`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "删除图片失败", "error");
    }
  };

  const toggleCaptureMode = async (mode: InspirationCaptureMode) => {
    const next = await saveInspirationConfig({ captureMode: mode });
    onConfigChange(next);
    showToast(
      mode === "auto"
        ? "已开启连拍自动收图：截图后将自动保存到当前灵感集"
        : mode === "confirm"
          ? "已切换为轻确认收图：截图后弹出 5 秒确认条"
          : "已暂停截图监听"
    );
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  };

  const portalTarget = rootRef.current?.closest(".fluxora-shell") ?? null;

  const setupPanel = (isModal: boolean) => (
    <section className={`inspiration-setup-card ${isModal ? "aurora-shell" : "glass-card"}`}>
      <div className="inspiration-setup-header">
        <div>
          <h3>{config.configured ? "灵感集本地存储设置" : "首次使用：设置灵感集存储位置"}</h3>
          <p>
            收藏的图片和新建的文件夹都会实时同步到你选定的本机文件夹；删除图片或文件夹时会先移入 Windows 回收站，安全可找回。
          </p>
        </div>
        {isModal ? (
          <button type="button" className="icon-button h-8 w-8" aria-label="关闭存储设置" onClick={() => setShowPathSettings(false)}>
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      <div className="inspiration-setup-field">
        <label htmlFor="inspiration-root-path">本地存储文件夹路径</label>
        <div className="inspiration-path-row">
          <input
            id="inspiration-root-path"
            className="form-field px-3 py-2.5 text-sm"
            value={setupPathDraft}
            onChange={(event) => setSetupPathDraft(event.target.value)}
            placeholder={hostStatus?.defaultRootDir || "例如：C:\\Users\\你的用户名\\Documents\\Promi灵感收藏集"}
          />
          <button
            type="button"
            className="ghost-button shrink-0 px-3 py-2.5 text-xs"
            disabled={savingSetup || !hostStatus?.available}
            title={hostStatus?.available ? "打开系统文件夹选择框" : "请先安装或升级本地同步助手"}
            onClick={() => void handlePickNativeDir()}
          >
            <FolderOpen className="h-4 w-4" />选择文件夹
          </button>
        </div>
      </div>

      {hostStatus && !hostStatus.available ? (
        <div className="inspiration-host-notice">
          <div className="inspiration-host-notice-title">需要安装或升级 Windows 本地同步助手</div>
          <p>
            {hostStatus.message || "安装后即可启用真实磁盘文件夹同步、移入回收站，以及微信 / QQ / 系统截图监听。"}
          </p>
          <p className="text-[11.5px] opacity-85">
            当前扩展 ID：<code>{extensionId}</code>。安装包已自动写入此 ID：① 下载 ZIP → ② 打开并双击 Install-Promi-Helper.cmd（不要用其他电脑的包）→ ③ 回到这里点「重新检测助手」。
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="gradient-button px-3.5 py-1.5 text-xs min-h-[34px]"
              disabled={downloadingInstaller}
              onClick={() => void handleDownloadInstaller()}
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingInstaller ? "打包安装程序中…" : "一键下载安装程序 (.zip)"}
            </button>
            <button type="button" className="ghost-button px-3 py-1.5 text-xs" disabled={checkingHost} onClick={() => void checkHost(true)}>
              <RefreshCw className={`h-3.5 w-3.5 ${checkingHost ? "animate-spin" : ""}`} />
              {checkingHost ? "检测中…" : "重新检测助手"}
            </button>
            <button type="button" className="ghost-button px-3 py-1.5 text-xs" disabled={savingSetup} onClick={() => void handleUseBrowserFallback()}>
              先用浏览器内置空间体验
            </button>
          </div>
          <details className="mt-2.5 text-xs">
            <summary className="cursor-pointer select-none text-white/60">开发者方式：查看本地终端命令</summary>
            <div className="inspiration-host-command mt-2">
              <code>{installCommand}</code>
              <button
                type="button"
                className="ghost-button shrink-0 px-2.5 py-1.5 text-xs"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(installCommand);
                    showToast("安装命令已复制");
                  } catch {
                    showToast("复制失败，请手动选中复制");
                  }
                }}
              >
                <Copy className="h-3.5 w-3.5" />复制命令
              </button>
            </div>
          </details>
        </div>
      ) : null}

      <div className="inspiration-setup-actions">
        {hostStatus?.available ? (
          <button
            type="button"
            className="ghost-button mr-auto px-3 py-2 text-xs"
            disabled={downloadingInstaller}
            title="下载免填扩展 ID 的单文件安装程序，方便换机或重新安装助手"
            onClick={() => void handleDownloadInstaller()}
          >
            <Download className="h-3.5 w-3.5" />
            {downloadingInstaller ? "生成中…" : "下载/更新本机助手"}
          </button>
        ) : null}
        {isModal ? (
          <button type="button" className="ghost-button px-4 py-2 text-xs" onClick={() => setShowPathSettings(false)}>
            取消
          </button>
        ) : null}
        <button
          type="button"
          className="gradient-button px-4 py-2 text-xs"
          disabled={savingSetup || !setupPathDraft.trim()}
          onClick={() => void handleSaveNativeSetup()}
        >
          <Check className="h-4 w-4" />
          {savingSetup ? "保存中…" : "保存路径并启用"}
        </button>
      </div>
    </section>
  );

  if (!config.configured) {
    return (
      <div ref={rootRef} className="inspiration-studio">
        {setupPanel(false)}
      </div>
    );
  }

  const settingsModal = showPathSettings ? (
    <div className="inspiration-modal-backdrop" onMouseDown={() => setShowPathSettings(false)}>
      <div className="w-full max-w-[460px]" onMouseDown={(event) => event.stopPropagation()}>
        {setupPanel(true)}
      </div>
    </div>
  ) : null;

  return (
    <div
      ref={rootRef}
      className={`inspiration-studio ${isExternalDragOver ? "is-external-drag" : ""}`}
      onDragEnter={(event) => {
        if (
          event.dataTransfer.types.includes(INTERNAL_DRAG_MIME) ||
          event.dataTransfer.types.includes(FOLDER_DRAG_MIME)
        ) {
          return;
        }
        externalDragDepthRef.current += 1;
        setIsExternalDragOver(true);
      }}
      onDragOver={(event) => {
        if (
          event.dataTransfer.types.includes(INTERNAL_DRAG_MIME) ||
          event.dataTransfer.types.includes(FOLDER_DRAG_MIME)
        ) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (
          event.dataTransfer.types.includes(INTERNAL_DRAG_MIME) ||
          event.dataTransfer.types.includes(FOLDER_DRAG_MIME)
        ) {
          return;
        }
        externalDragDepthRef.current = Math.max(0, externalDragDepthRef.current - 1);
        if (externalDragDepthRef.current === 0) setIsExternalDragOver(false);
      }}
      onDrop={(event) => void handleExternalDrop(event)}
    >
      <header className="inspiration-toolbar">
        <div className="inspiration-toolbar-left">
          {activeFolder ? (
            <button
              type="button"
              className={`ghost-button inspiration-back-btn px-3 py-1.5 text-xs ${dropBackToRoot ? "is-drop-hover" : ""}`}
              onClick={() => {
                onActiveFolderChange(null);
                setSelectedIds([]);
                setSelectionMode(false);
              }}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropBackToRoot(true);
              }}
              onDragLeave={() => setDropBackToRoot(false)}
              onDrop={(event) => {
                const raw = event.dataTransfer.getData(INTERNAL_DRAG_MIME);
                setDropBackToRoot(false);
                if (!raw) return;
                event.preventDefault();
                event.stopPropagation();
                try {
                  const ids = JSON.parse(raw) as string[];
                  void handleMoveIds(ids, "");
                } catch {}
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {dropBackToRoot ? "松手移出到散图" : "返回灵感集"}
            </button>
          ) : null}
          <div className="min-w-0">
            <h2 className="inspiration-heading">
              {activeFolder ? activeFolder : "灵感集"}
              <span className="inspiration-count">
                {activeFolder ? `${visibleImages.length} 张` : `${folders.length} 夹 · ${visibleImages.length} 散图`}
              </span>
            </h2>
          </div>
        </div>

        <div className="inspiration-toolbar-actions">
          {config.storageMode === "native" ? (
            <div className="inspiration-capture-switch" role="group" aria-label="截图捕获模式">
              <button
                type="button"
                className={config.captureMode === "confirm" ? "is-active" : ""}
                title="截完图后底部弹出 5 秒确认条，防止误收聊天截图"
                onClick={() => void toggleCaptureMode("confirm")}
              >
                轻确认
              </button>
              <button
                type="button"
                className={config.captureMode === "auto" ? "is-active is-auto" : ""}
                title="刷素材专用：截完图免确认自动直存当前灵感集"
                onClick={() => void toggleCaptureMode(config.captureMode === "auto" ? "confirm" : "auto")}
              >
                <span className="inspiration-live-dot" />
                连拍
              </button>
              <button
                type="button"
                className={config.captureMode === "off" ? "is-active" : ""}
                title="暂停自动监听剪贴板截图"
                onClick={() => void toggleCaptureMode("off")}
              >
                关闭
              </button>
            </div>
          ) : null}

          <button
            type="button"
            className={`icon-button inspiration-icon-btn ${selectionMode ? "icon-button-active" : ""}`}
            aria-label={selectionMode ? "退出批量选择" : "批量选择图片"}
            aria-pressed={selectionMode}
            title={selectionMode ? "退出批量选择" : "批量选择并拖拽整理"}
            onClick={() => {
              setSelectionMode((prev) => {
                if (prev) setSelectedIds([]);
                return !prev;
              });
            }}
          >
            <CheckSquare className="h-4 w-4" />
          </button>

          {!activeFolder ? (
            <button
              type="button"
              className="icon-button inspiration-icon-btn"
              aria-label="新建灵感文件夹"
              title="新建文件夹（本地同步创建）"
              onClick={() => {
                setIsCreatingFolder((prev) => !prev);
                setFolderNameDraft("");
                setFolderColorDraft("blue");
              }}
            >
              <FolderPlus className="h-4 w-4" />
            </button>
          ) : null}

          <button
            type="button"
            className="icon-button inspiration-icon-btn"
            aria-label="添加本地图片"
            title="从本地选择图片添加（也可直接拖入或 Ctrl+V 粘贴）"
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus className="h-4 w-4" />
          </button>

          {config.storageMode === "native" ? (
            <button
              type="button"
              className="icon-button inspiration-icon-btn"
              aria-label="在资源管理器中打开目录"
              title={`在电脑中打开：${config.rootDir}`}
              onClick={() =>
                void openInspirationFolder(config.rootDir, activeFolder ?? "").catch((error) =>
                  showToast(error instanceof Error ? error.message : "无法打开文件夹", "error")
                )
              }
            >
              <FolderOpen className="h-4 w-4" />
            </button>
          ) : null}

          <button
            type="button"
            className="icon-button inspiration-icon-btn"
            aria-label="刷新灵感集"
            title="同步最新本地文件"
            disabled={loading}
            onClick={() => void refreshAssets(config)}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            className="icon-button inspiration-icon-btn"
            aria-label="灵感集存储设置"
            title="修改本地存储路径"
            onClick={() => setShowPathSettings(true)}
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
        multiple
        className="hidden"
        onChange={async (event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = "";
          if (files.length === 0) return;
          const prepared = await Promise.all(
            files.map(async (file) => ({ dataUrl: await fileToDataUrl(file), fileName: file.name }))
          );
          await ingestImages(prepared, activeFolder ?? "");
        }}
      />

      <div className="inspiration-path-strip">
        <span className="truncate" title={config.storageMode === "native" ? config.rootDir : "浏览器内置本地空间"}>
          {config.storageMode === "native" ? `本地同步目录：${config.rootDir}` : "浏览器内置空间（可在右上角齿轮切换为本机文件夹同步）"}
        </span>
        {config.storageMode === "native" ? (
          <span className="inspiration-mode-pill">
            <Camera className="h-3 w-3" />
            {CAPTURE_MODE_LABELS[config.captureMode]}
          </span>
        ) : null}
      </div>

      {loadError ? (
        <div role="alert" className="inspiration-error-banner">
          <span>{loadError}</span>
          <button type="button" className="ghost-button px-2.5 py-1 text-xs" onClick={() => setShowPathSettings(true)}>
            检查设置
          </button>
        </div>
      ) : null}

      {busyMessage ? (
        <div className="inspiration-busy-banner">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          <span>{busyMessage}</span>
        </div>
      ) : null}

      {isCreatingFolder && !activeFolder ? (
        <div data-enter-confirm className="prompt-folder-create-row">
          <input
            className="folder-create-input"
            aria-label="新建灵感文件夹名称"
            value={folderNameDraft}
            onChange={(event) => setFolderNameDraft(event.target.value)}
            placeholder="输入文件夹名称（如：张三、分镜参考）"
            autoFocus
          />
          <FolderColorPicker value={folderColorDraft} onChange={setFolderColorDraft} />
          <button
            type="button"
            className="folder-create-confirm"
            aria-label="确认新建灵感文件夹"
            data-enter-submit
            onClick={() => void handleCreateFolder()}
            disabled={!folderNameDraft.trim()}
          >
            <Check className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="folder-create-cancel"
            aria-label="取消新建灵感文件夹"
            onClick={() => {
              setIsCreatingFolder(false);
              setFolderNameDraft("");
            }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {selectedIds.length > 0 ? (
        <div className="inspiration-batch-bar">
          <span>已选中 <strong>{selectedIds.length}</strong> 张（可直接拖动到文件夹）</span>
          <div className="inspiration-batch-actions">
            {folders.length > 0 || activeFolder ? (
              <>
                <select
                  aria-label="批量移入目标文件夹"
                  className="inspiration-batch-select"
                  value={batchMoveTarget}
                  onChange={(event) => setBatchMoveTarget(event.target.value)}
                >
                  <option value="">{activeFolder ? "移回散图（根目录）" : "选择目标文件夹…"}</option>
                  {folders
                    .filter((folder) => folder.name !== activeFolder)
                    .map((folder) => (
                      <option key={folder.name} value={folder.name}>
                        {folder.name}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="gradient-button px-3 py-1.5 text-xs min-h-[30px]"
                  disabled={!activeFolder && !batchMoveTarget}
                  onClick={() => {
                    void handleMoveIds(selectedIds, batchMoveTarget);
                    setBatchMoveTarget("");
                  }}
                >
                  移动
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="ghost-button inspiration-batch-delete px-2.5 py-1.5 text-xs"
              onClick={() => void handleDeleteIds(selectedIds)}
            >
              <Trash2 className="h-3.5 w-3.5" />移入回收站
            </button>
            <button
              type="button"
              className="ghost-button px-2.5 py-1.5 text-xs"
              onClick={() => {
                setSelectedIds([]);
                setSelectionMode(false);
              }}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {!activeFolder && folders.length > 0 ? (
        <section className="inspiration-folders-section" aria-label="置顶文件夹">
          <div className="inspiration-section-label">
            <span>文件夹（默认置顶）</span>
            <small>支持拖动文件夹排序，也可将散图拖入</small>
          </div>
          <div className="prompt-folder-grid folder-float-grid">
            {previewFolders.map((folder, index) => {
              const isRenaming = renamingFolder === folder.name;
              const isImageDropTarget = !draggingFolder && dropFolderTarget === folder.name;
              const isFolderDragging = draggingFolder === folder.name;
              const isFolderDropTarget = Boolean(dropFolderSortTarget && draggingFolder === folder.name);
              const isFolderSortPreview = Boolean(
                draggingFolder && draggingFolder !== folder.name && folders[index]?.name !== folder.name
              );
              const dropCount = draggingIds.length;
              return (
                <motion.article
                  key={folder.name}
                  draggable={!isRenaming}
                  onDragStartCapture={(event) => {
                    if ((event.target as HTMLElement).closest(".collection-folder-actions")) {
                      event.preventDefault();
                      return;
                    }
                    event.stopPropagation();
                    clearHoverPreview();
                    event.dataTransfer.setData(FOLDER_DRAG_MIME, folder.name);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setDragImage(event.currentTarget, 24, 24);
                    folderDragOrderRef.current = folders.map((item) => item.name);
                    setDraggingFolder(folder.name);
                  }}
                  onDragEndCapture={() => {
                    folderDragEndedAtRef.current = Date.now();
                    finishFolderDrag();
                  }}
                  layout={reduceMotion ? false : "position"}
                  initial={false}
                  animate={{
                    scale: !reduceMotion
                      ? isFolderDragging
                        ? 1.045
                        : isImageDropTarget
                          ? 1.05
                          : 1
                      : 1,
                    rotate: !reduceMotion && isFolderDragging ? -1.5 : 0
                  }}
                  transition={{ type: "spring", stiffness: 420, damping: 23, mass: 0.8 }}
                  className={`${hoveredFolder === folder.name && !draggingFolder ? "is-hovered" : ""} ${isFolderDragging ? "is-dragging" : ""} ${isFolderDropTarget ? "is-drop-target" : ""} ${isFolderSortPreview ? "is-sort-preview" : ""} ${isImageDropTarget ? "is-folder-drop-active" : ""}`}
                  onDragOver={(event) => {
                    if (event.dataTransfer.types.includes(FOLDER_DRAG_MIME)) {
                      event.preventDefault();
                      event.stopPropagation();
                      event.dataTransfer.dropEffect = "move";
                      if (folder.name !== draggingFolder) setDropFolderSortTarget(folder.name);
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    event.dataTransfer.dropEffect = event.dataTransfer.types.includes(INTERNAL_DRAG_MIME) ? "move" : "copy";
                    if (dropFolderTarget !== folder.name) setDropFolderTarget(folder.name);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setDropFolderTarget((curr) => (curr === folder.name ? null : curr));
                    }
                  }}
                  onDrop={(event) => {
                    setDropFolderTarget(null);
                    const sourceFolder = event.dataTransfer.getData(FOLDER_DRAG_MIME);
                    if (sourceFolder) {
                      event.preventDefault();
                      event.stopPropagation();
                      const targetFolder = dropFolderSortTarget ?? folder.name;
                      folderDroppingRef.current = true;
                      void moveInspirationFolderOrder(sourceFolder, targetFolder).finally(() => {
                        folderDroppingRef.current = false;
                        finishFolderDrag();
                      });
                      return;
                    }
                    if (event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) {
                      event.preventDefault();
                      event.stopPropagation();
                      try {
                        const ids = JSON.parse(event.dataTransfer.getData(INTERNAL_DRAG_MIME)) as string[];
                        void handleMoveIds(ids, folder.name);
                      } catch {}
                      return;
                    }
                    void handleExternalDrop(event, folder.name);
                  }}
                >
                  <InspirationFolderCard
                    folder={folder}
                    disabled={Boolean(draggingFolder) || isRenaming}
                    isDropHover={isImageDropTarget}
                    dropBadgeText={dropCount > 1 ? `移入 ${dropCount} 张` : `放入「${folder.name}」`}
                    onOpen={() => {
                      if (!isRenaming && !draggingFolder && Date.now() - folderDragEndedAtRef.current > 250) {
                        clearHoverPreview();
                        onActiveFolderChange(folder.name);
                        setSelectedIds([]);
                        setSelectionMode(false);
                      }
                    }}
                    onRename={() => {
                      cancelRenameRef.current = false;
                      setRenamingFolder(folder.name);
                      setRenameDraft(folder.name);
                    }}
                    onHover={(open) => setHoveredFolder((curr) => (open ? folder.name : curr === folder.name ? null : curr))}
                    labelEditor={
                      isRenaming ? (
                        <input
                          className="folder-title-input"
                          value={renameDraft}
                          aria-label="文件夹名称"
                          autoFocus
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onBlur={() => {
                            if (!cancelRenameRef.current) void handleRenameFolder(folder.name);
                          }}
                          onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                            if (event.key === "Enter") {
                              event.preventDefault();
                              event.stopPropagation();
                              event.currentTarget.blur();
                            }
                            if (event.key === "Escape") {
                              event.preventDefault();
                              event.stopPropagation();
                              cancelRenameRef.current = true;
                              setRenamingFolder(null);
                              setRenameDraft("");
                            }
                          }}
                        />
                      ) : undefined
                    }
                  />
                  {!isRenaming ? (
                    <div className="collection-folder-actions">
                      <details
                        className="folder-color-menu"
                        open={openColorMenu === folder.name}
                        onToggle={(event) => {
                          const isOpen = (event.currentTarget as HTMLDetailsElement).open;
                          setOpenColorMenu(isOpen ? folder.name : null);
                        }}
                      >
                        <summary aria-label={`修改 ${folder.name} 颜色`} title="修改颜色">
                          <span className="folder-color-dot" style={{ backgroundColor: getFolderColor(folder.color).front }} />
                        </summary>
                        <div className="folder-color-popover">
                          <span>选择颜色</span>
                          <FolderColorPicker
                            value={folder.color}
                            onChange={async (nextColor) => {
                              const nextConfig = await updateInspirationFolderMeta(folder.name, { color: nextColor });
                              onConfigChange(nextConfig);
                              setOpenColorMenu(null);
                            }}
                          />
                        </div>
                      </details>
                      <button
                        type="button"
                        onClick={() => void handleDeleteFolder(folder.name)}
                        title={config.storageMode === "native" ? "移入回收站" : "删除文件夹"}
                        aria-label={`删除灵感文件夹 ${folder.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : null}
                </motion.article>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="inspiration-images-section" aria-label={activeFolder ? `${activeFolder}中的图片` : "灵感散图"}>
        {!activeFolder && (folders.length > 0 || visibleImages.length > 0) ? (
          <div className="inspiration-section-label">
            <span>散图</span>
            <small>悬停浮现原比例预览，点击查看大图</small>
          </div>
        ) : null}

        {visibleImages.length > 0 ? (
          <div className="inspiration-image-grid">
            {visibleImages.map((item) => {
              const isSelected = selectedIds.includes(item.id);
              const isDragging = draggingIds.includes(item.id);
              const thumbUrl = item.thumbnailUrl || thumbMap[item.id];
              return (
                <article
                  key={item.id}
                  draggable
                  className={`inspiration-image-tile ${isSelected ? "is-selected" : ""} ${isDragging ? "is-dragging" : ""}`}
                  data-inspiration-id={item.id}
                  onMouseEnter={(event) => handleTileMouseEnter(item, event)}
                  onMouseLeave={clearHoverPreview}
                  onDragStart={(event) => {
                    clearHoverPreview();
                    const dragBatch = isSelected && selectedIds.length > 0 ? selectedIds : [item.id];
                    setDraggingIds(dragBatch);
                    event.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(dragBatch));
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    setDraggingIds([]);
                    setDropFolderTarget(null);
                    setDropBackToRoot(false);
                  }}
                >
                  <button
                    type="button"
                    className="inspiration-tile-trigger"
                    aria-label={`查看灵感图 ${item.name}`}
                    onClick={() => {
                      if (selectionMode) {
                        toggleSelect(item.id);
                      } else {
                        void openLightbox(item);
                      }
                    }}
                  >
                    {thumbUrl ? (
                      <img src={thumbUrl} alt={item.name} loading="lazy" decoding="async" />
                    ) : (
                      <span className="inspiration-tile-skeleton">
                        <LoaderCircle className="h-4 w-4 animate-spin" />
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    className={`inspiration-tile-select ${isSelected || selectionMode ? "is-visible" : ""}`}
                    aria-label={isSelected ? `取消选择 ${item.name}` : `选择 ${item.name}`}
                    aria-pressed={isSelected}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleSelect(item.id);
                    }}
                  >
                    {isSelected ? <Check className="h-3 w-3" /> : null}
                  </button>

                  <button
                    type="button"
                    className="inspiration-tile-delete"
                    aria-label={`删除灵感图 ${item.name}`}
                    title={config.storageMode === "native" ? "移入回收站" : "删除图片"}
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleDeleteIds([item.id]);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="prompt-asset-empty inspiration-empty-drop">
            <JellyState
              expression="searching"
              message={
                activeFolder
                  ? `「${activeFolder}」里还没有图片，可以把图片拖进来或直接截图收藏。`
                  : "把喜欢的提示词截图或参考图拖到这里、按 Ctrl+V 粘贴，或直接用微信 / QQ 截图即可收藏。"
              }
            />
            <button type="button" className="ghost-button mt-2 px-3.5 py-2 text-xs" onClick={() => fileInputRef.current?.click()}>
              <Plus className="h-3.5 w-3.5" />添加图片
            </button>
          </div>
        )}
      </section>

      {isExternalDragOver ? (
        <div className="inspiration-drop-overlay" aria-hidden="true">
          <div className="inspiration-drop-overlay-card">
            <ImagePlus className="h-7 w-7 text-[#0467fb]" />
            <strong>{activeFolder ? `松手即可放入「${activeFolder}」` : "松手即可收入灵感集"}</strong>
            <span>支持从网页或桌面拖入单张 / 多张图片</span>
          </div>
        </div>
      ) : null}

      <InspirationHoverPreview
        item={hoverPreview?.item ?? null}
        imageUrl={hoverPreview?.url ?? null}
        anchorRect={hoverPreview?.rect ?? null}
        portalTarget={portalTarget}
      />

      <ImagePreviewModal image={lightboxImage} onClose={() => setLightboxImage(null)} />
      {settingsModal && portalTarget ? createPortal(settingsModal, portalTarget) : settingsModal}
    </div>
  );
}
