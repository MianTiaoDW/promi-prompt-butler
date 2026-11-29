import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Camera, Check, X } from "../components/PromiIcons";
import type { InspirationFolder, PendingClipboardCapture } from "../types/inspiration";

const AUTO_DISMISS_MS = 5200;

export function ClipboardCaptureBar({
  capture,
  folders,
  defaultFolder,
  busy,
  onSave,
  onDismiss
}: {
  capture: PendingClipboardCapture | null;
  folders: InspirationFolder[];
  defaultFolder: string;
  busy: boolean;
  onSave: (folderName: string) => void;
  onDismiss: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const [targetFolder, setTargetFolder] = useState(defaultFolder);
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(AUTO_DISMISS_MS);
  const startedAtRef = useRef(0);

  useEffect(() => {
    setTargetFolder(defaultFolder);
  }, [defaultFolder, capture?.hash]);

  useEffect(() => {
    if (!capture) return;
    remainingRef.current = AUTO_DISMISS_MS;
    setPaused(false);
  }, [capture?.hash, capture?.detectedAt]);

  useEffect(() => {
    if (!capture || paused || busy) return;
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismiss();
    }, Math.max(400, remainingRef.current));
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(400, remainingRef.current - (Date.now() - startedAtRef.current));
    };
  }, [busy, capture, onDismiss, paused]);

  return (
    <AnimatePresence>
      {capture ? (
        <motion.aside
          key={capture.hash}
          role="status"
          aria-live="polite"
          className="clipboard-capture-bar"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.96 }}
          transition={{ duration: reduceMotion ? 0.08 : 0.18, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="clipboard-capture-thumb">
            <img src={capture.previewDataUrl} alt="刚截取的图片预览" />
          </div>
          <div className="clipboard-capture-body">
            <div className="clipboard-capture-title">
              <Camera className="h-3.5 w-3.5 text-[#0467fb]" />
              <span>检测到新截图</span>
              {capture.width > 0 && capture.height > 0 ? (
                <small>{capture.width}×{capture.height}</small>
              ) : null}
            </div>
            <div className="clipboard-capture-controls">
              {folders.length > 0 ? (
                <select
                  aria-label="选择收入位置"
                  className="clipboard-capture-select"
                  value={targetFolder}
                  disabled={busy}
                  onChange={(event) => setTargetFolder(event.target.value)}
                >
                  <option value="">散图（根目录）</option>
                  {folders.map((folder) => (
                    <option key={folder.name} value={folder.name}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              ) : null}
              <button
                type="button"
                className="clipboard-capture-confirm"
                disabled={busy}
                onClick={() => onSave(targetFolder)}
              >
                <Check className="h-3.5 w-3.5" />
                {busy ? "保存中…" : targetFolder ? `收入「${targetFolder}」` : "收入灵感集"}
              </button>
            </div>
          </div>
          <button
            type="button"
            className="clipboard-capture-dismiss"
            aria-label="忽略此次截图"
            title="忽略（不保存）"
            disabled={busy}
            onClick={onDismiss}
          >
            <X className="h-3.5 w-3.5" />
          </button>
          {!paused && !busy && !reduceMotion ? (
            <motion.div
              key={`progress-${capture.hash}-${capture.detectedAt}`}
              className="clipboard-capture-progress"
              initial={{ scaleX: 1 }}
              animate={{ scaleX: 0 }}
              transition={{ duration: AUTO_DISMISS_MS / 1000, ease: "linear" }}
            />
          ) : null}
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
