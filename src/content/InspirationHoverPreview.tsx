import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { InspirationImageItem } from "../types/inspiration";

interface InspirationHoverPreviewProps {
  item: InspirationImageItem | null;
  imageUrl: string | null;
  anchorRect: DOMRect | null;
  portalTarget?: Element | null;
}

export function InspirationHoverPreview({ item, imageUrl, anchorRect, portalTarget }: InspirationHoverPreviewProps) {
  const reduceMotion = useReducedMotion();

  if (!item || !anchorRect) return null;

  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;
  const padding = 14;
  const maxW = Math.min(360, viewportW - padding * 2);
  const maxH = Math.min(420, viewportH - padding * 2 - 48);

  const ratio = item.width > 0 && item.height > 0 ? item.width / item.height : 1;
  let previewW = maxW;
  let previewH = previewW / ratio;
  if (previewH > maxH) {
    previewH = maxH;
    previewW = previewH * ratio;
  }
  previewW = Math.max(180, Math.min(maxW, Math.round(previewW)));
  previewH = Math.max(140, Math.min(maxH, Math.round(previewH)));
  const cardH = previewH + 40;

  // Prefer floating cleanly beside or above/below the hovered tile without covering the cursor.
  let left = anchorRect.left + anchorRect.width / 2 - previewW / 2;
  left = Math.max(padding, Math.min(viewportW - previewW - padding, left));

  const spaceAbove = anchorRect.top - padding - 10;
  const spaceBelow = viewportH - anchorRect.bottom - padding - 10;
  let top: number;
  if (spaceAbove >= cardH) {
    top = anchorRect.top - cardH - 10;
  } else if (spaceBelow >= cardH) {
    top = anchorRect.bottom + 10;
  } else if (spaceBelow >= spaceAbove) {
    top = Math.min(viewportH - cardH - padding, anchorRect.bottom + 8);
  } else {
    top = Math.max(padding, anchorRect.top - cardH - 8);
  }

  const node = (
    <AnimatePresence>
      <motion.div
        key={item.id}
        className="inspiration-hover-preview"
        role="tooltip"
        style={{ left, top, width: previewW }}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: 4 }}
        transition={{ duration: reduceMotion ? 0.08 : 0.15, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="inspiration-hover-preview-stage" style={{ height: previewH }}>
          {imageUrl ? (
            <img src={imageUrl} alt={item.name} />
          ) : (
            <span className="text-xs text-white/55">加载预览中…</span>
          )}
        </div>
        <div className="inspiration-hover-preview-meta">
          <span className="truncate">{item.name}</span>
          {item.width > 0 && item.height > 0 ? <span>{item.width}×{item.height}</span> : null}
        </div>
      </motion.div>
    </AnimatePresence>
  );

  return portalTarget ? createPortal(node, portalTarget) : node;
}
