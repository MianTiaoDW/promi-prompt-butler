export type InspirationStorageMode = "native" | "browser";
export type InspirationCaptureMode = "confirm" | "auto" | "off";

export interface InspirationFolderMeta {
  color?: string;
  order?: number;
}

export interface InspirationConfig {
  configured: boolean;
  storageMode: InspirationStorageMode;
  rootDir: string;
  captureMode: InspirationCaptureMode;
  folderMeta: Record<string, InspirationFolderMeta>;
}

export interface InspirationFolder {
  name: string;
  count: number;
  color?: string;
  order?: number;
  updatedAt?: string;
}

export interface InspirationImageItem {
  id: string;
  name: string;
  folder: string;
  size: number;
  width: number;
  height: number;
  createdAt: string;
  modifiedAt: string;
  thumbnailUrl?: string;
}

export interface InspirationHostStatus {
  available: boolean;
  version?: number;
  capabilities: string[];
  defaultRootDir: string;
  message?: string;
}

export interface PendingClipboardCapture {
  hash: string;
  sequence: number;
  width: number;
  height: number;
  previewDataUrl: string;
  detectedAt: number;
}

export interface InspirationListResult {
  rootDir: string;
  folders: InspirationFolder[];
  images: InspirationImageItem[];
}
