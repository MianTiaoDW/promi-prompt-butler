import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { PromptText } from "../components/PromptText";
import { remapMarks, type PromptMark } from "../lib/prompt-marks";
import { moveStepDown, moveStepToTop, moveStepUp, reorderGroupSteps } from "../lib/prompt-group";
import { ArrowDown, ArrowUp, ArrowUpToLine, Check, Copy, GripVertical, PencilLine, Trash2, X } from "../components/PromiIcons";
import type { PromptGroup } from "../types/prompt";
import { showToast } from "../lib/toast";

type PromptStep = PromptGroup["steps"][number];

interface KeyedStep {
  key: string;
  step: PromptStep;
}

const STEP_DRAG_MIME = "application/x-prompt-butler-step";
const STEP_SPRING = { type: "spring", stiffness: 430, damping: 28, mass: 0.78 } as const;

let stepKeySequence = 1;
export function createStepKey() {
  return `step-${stepKeySequence++}`;
}

function sameStep(left: PromptStep, right: PromptStep) {
  return left.name === right.name && left.content === right.content && JSON.stringify(left.marks ?? []) === JSON.stringify(right.marks ?? []);
}

function syncKeyedSteps(current: KeyedStep[], incoming: PromptStep[]): KeyedStep[] {
  if (current.length === incoming.length && current.every((item, index) => sameStep(item.step, incoming[index]))) {
    return current.map((item, index) => ({ key: item.key, step: incoming[index] }));
  }
  const available = [...current];
  return incoming.map((step, index) => {
    const exactMatchIndex = available.findIndex((item) => sameStep(item.step, step));
    if (exactMatchIndex >= 0) {
      const [matched] = available.splice(exactMatchIndex, 1);
      return { key: matched.key, step };
    }
    if (current.length === incoming.length && current[index]) {
      const fallbackIndex = available.findIndex((item) => item.key === current[index].key);
      if (fallbackIndex >= 0) available.splice(fallbackIndex, 1);
      return { key: current[index].key, step };
    }
    return { key: createStepKey(), step };
  });
}

export function StepOrderBadge({
  number,
  emphasis = null,
  pulseToken = 0
}: {
  number: number;
  emphasis?: "move" | "pin" | null;
  pulseToken?: number;
}) {
  const reduceMotion = useReducedMotion();
  const prevNumberRef = useRef(number);
  const [flipState, setFlipState] = useState<{ direction: number; pulsing: boolean }>({ direction: 1, pulsing: false });

  useEffect(() => {
    if (prevNumberRef.current === number) return;
    const direction = number < prevNumberRef.current ? -1 : 1;
    prevNumberRef.current = number;
    setFlipState({ direction, pulsing: true });
    const timer = window.setTimeout(() => {
      setFlipState((state) => ({ ...state, pulsing: false }));
    }, 460);
    return () => window.clearTimeout(timer);
  }, [number]);

  const isMultiDigit = number >= 10;
  const activeClass = emphasis === "pin"
    ? "is-pin-landed"
    : emphasis === "move"
      ? "is-moved"
      : flipState.pulsing
        ? "is-renumbered"
        : "";

  return (
    <span
      className={`step-order-badge ${isMultiDigit ? "is-wide" : ""} ${activeClass}`}
      data-step-number={number}
      data-pulse-token={pulseToken}
      aria-hidden="true"
    >
      <span className="step-order-badge-clip">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={number}
            className="step-order-badge-num"
            initial={reduceMotion ? false : { y: flipState.direction * 10, opacity: 0, scale: 0.68 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={reduceMotion ? undefined : { y: -flipState.direction * 10, opacity: 0, scale: 0.68 }}
            transition={{ type: "spring", stiffness: 520, damping: 26, mass: 0.7 }}
          >
            {number}
          </motion.span>
        </AnimatePresence>
      </span>
      <AnimatePresence>
        {emphasis === "pin" && !reduceMotion ? (
          <motion.span
            key={`halo-${pulseToken}`}
            className="step-pin-halo"
            initial={{ scale: 0.9, opacity: 0.85 }}
            animate={{ scale: 1.9, opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
          />
        ) : null}
      </AnimatePresence>
    </span>
  );
}

export function StepReorderControls({
  index,
  total,
  disabled = false,
  disabledReason,
  onMoveToTop,
  onMoveUp,
  onMoveDown
}: {
  index: number;
  total: number;
  disabled?: boolean;
  disabledReason?: string;
  onMoveToTop: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}) {
  const isFirst = index === 0;
  const isLast = index === total - 1;
  return (
    <div className="step-reorder-group" role="group" aria-label={`调整第 ${index + 1} 步顺序`}>
      <button
        type="button"
        className="step-tool-btn step-tool-btn-pin"
        disabled={disabled || isFirst}
        title={disabledReason || (isFirst ? "已在第 1 步" : "一键置顶到第 1 步")}
        aria-label={`置顶第 ${index + 1} 步`}
        onClick={onMoveToTop}
      >
        <ArrowUpToLine className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        className="step-tool-btn"
        disabled={disabled || isFirst}
        title={disabledReason || (isFirst ? "已在最前" : "上移一步")}
        aria-label={`上移第 ${index + 1} 步`}
        onClick={onMoveUp}
      >
        <ArrowUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        className="step-tool-btn"
        disabled={disabled || isLast}
        title={disabledReason || (isLast ? "已在最后" : "下移一步")}
        aria-label={`下移第 ${index + 1} 步`}
        onClick={onMoveDown}
      >
        <ArrowDown className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function PromptGroupSteps({
  group,
  onSave,
  allowEditing = true
}: {
  group: PromptGroup;
  onSave?: (group: PromptGroup) => Promise<void>;
  allowEditing?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const [items, setItems] = useState<KeyedStep[]>(() => group.steps.map((step) => ({ key: createStepKey(), step })));
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [marks, setMarks] = useState<PromptMark[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ key: string; kind: "move" | "pin"; token: number } | null>(null);

  const dragStartItemsRef = useRef<KeyedStep[]>([]);
  const droppingRef = useRef(false);
  const feedbackTimerRef = useRef<number | null>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    setItems((current) => syncKeyedSteps(current, group.steps));
  }, [group.steps]);

  useEffect(() => () => {
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
  }, []);

  const canReorder = Boolean(onSave && allowEditing && items.length > 1);
  const isEditingAny = editingKey !== null;

  const displayedItems = useMemo(() => {
    if (!draggingKey || !dropTargetKey || draggingKey === dropTargetKey) return items;
    const base = dragStartItemsRef.current.length ? dragStartItemsRef.current : items;
    const fromIndex = base.findIndex((item) => item.key === draggingKey);
    const toIndex = base.findIndex((item) => item.key === dropTargetKey);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return base;
    return reorderGroupSteps(base, fromIndex, toIndex);
  }, [draggingKey, dropTargetKey, items]);

  const triggerFeedback = (stepKey: string, kind: "move" | "pin") => {
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    setFeedback((prev) => ({ key: stepKey, kind, token: (prev?.token ?? 0) + 1 }));
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 760);
    window.requestAnimationFrame(() => {
      const card = cardRefs.current.get(stepKey);
      if (!card) return;
      if (kind === "pin") {
        const scroller = card.closest(".prompt-preview-content");
        if (scroller) {
          scroller.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
          return;
        }
      }
      card.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "nearest" });
    });
  };

  const finishDrag = () => {
    if (droppingRef.current) return;
    setDraggingKey(null);
    setDropTargetKey(null);
    dragStartItemsRef.current = [];
  };

  const persistSteps = async (nextItems: KeyedStep[], options?: { toast?: string; movedKey?: string; kind?: "move" | "pin"; closeEditor?: boolean }) => {
    if (!onSave || saving) return;
    const previousItems = items;
    setItems(nextItems);
    if (options?.movedKey) triggerFeedback(options.movedKey, options.kind ?? "move");
    setSaving(true);
    setError("");
    try {
      await onSave({ ...group, steps: nextItems.map((item) => item.step) });
      if (options?.closeEditor) setEditingKey(null);
      showToast(options?.toast ?? "步骤修改已保存");
    } catch (err) {
      setItems(previousItems);
      setError(err instanceof Error ? err.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  const reorderByIndex = (fromIndex: number, toIndex: number, kind: "move" | "pin" = "move") => {
    if (!canReorder || saving || isEditingAny || fromIndex === toIndex) return;
    if (fromIndex < 0 || fromIndex >= items.length || toIndex < 0 || toIndex >= items.length) return;
    const movedKey = items[fromIndex]?.key;
    const nextItems = kind === "pin"
      ? moveStepToTop(items, fromIndex)
      : toIndex === fromIndex - 1
        ? moveStepUp(items, fromIndex)
        : toIndex === fromIndex + 1
          ? moveStepDown(items, fromIndex)
          : reorderGroupSteps(items, fromIndex, toIndex);
    void persistSteps(nextItems, {
      toast: kind === "pin" ? "已置顶到第 1 步" : "步骤顺序已更新",
      movedKey,
      kind
    });
  };

  return (
    <div className="space-y-3" aria-busy={saving}>
      {error ? <p role="alert" className="text-sm text-rose-300">{error}</p> : null}
      {displayedItems.map((item, index) => {
        const { key, step } = item;
        const isEditing = editingKey === key;
        const isDragging = draggingKey === key;
        const isDropTarget = Boolean(dropTargetKey && draggingKey === key);
        const isPreview = Boolean(draggingKey && draggingKey !== key && items[index]?.key !== key);
        const cardFeedback = feedback?.key === key ? feedback : null;
        const cardEmphasis = cardFeedback?.kind ?? null;

        return (
          <motion.section
            key={key}
            ref={(node) => {
              if (node) cardRefs.current.set(key, node);
              else cardRefs.current.delete(key);
            }}
            layout={reduceMotion ? false : "position"}
            initial={false}
            animate={
              reduceMotion
                ? { scale: 1, rotate: 0 }
                : isDragging
                  ? { scale: 1.022, rotate: -0.65 }
                  : cardEmphasis === "pin"
                    ? { scale: [1, 1.024, 0.994, 1], rotate: [0, -0.55, 0.25, 0] }
                    : cardEmphasis === "move"
                      ? { scale: [1, 1.014, 1], rotate: 0 }
                      : { scale: 1, rotate: 0 }
            }
            transition={cardEmphasis ? { duration: 0.42, ease: [0.22, 1, 0.36, 1] } : STEP_SPRING}
            style={{ zIndex: isDragging ? 30 : cardEmphasis === "pin" ? 20 : cardEmphasis === "move" ? 15 : 1 }}
            className={`step-card rounded-2xl border border-white/10 bg-white/[0.03] p-4 ${isDragging ? "is-dragging" : ""} ${isDropTarget ? "is-drop-target" : ""} ${isPreview ? "is-sort-preview" : ""} ${cardEmphasis === "pin" ? "is-just-pinned" : cardEmphasis === "move" ? "is-just-moved" : ""}`}
            data-step-index={index + 1}
            onDragOver={(event) => {
              if (!canReorder || !event.dataTransfer.types.includes(STEP_DRAG_MIME)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              if (key !== draggingKey) setDropTargetKey(key);
            }}
            onDrop={(event) => {
              const sourceKey = event.dataTransfer.getData(STEP_DRAG_MIME);
              if (!sourceKey || !canReorder) return;
              event.preventDefault();
              event.stopPropagation();
              const base = dragStartItemsRef.current.length ? dragStartItemsRef.current : items;
              const fromIndex = base.findIndex((entry) => entry.key === sourceKey);
              const targetKey = dropTargetKey ?? key;
              const toIndex = base.findIndex((entry) => entry.key === targetKey);
              droppingRef.current = true;
              const finish = () => {
                droppingRef.current = false;
                finishDrag();
              };
              if (fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex) {
                const nextItems = reorderGroupSteps(base, fromIndex, toIndex);
                void persistSteps(nextItems, {
                  toast: toIndex === 0 ? "已置顶到第 1 步" : "步骤顺序已更新",
                  movedKey: sourceKey,
                  kind: toIndex === 0 ? "pin" : "move"
                }).finally(finish);
              } else {
                finish();
              }
            }}
          >
            <div className="step-card-header mb-2.5">
              <div className="step-title-group">
                {canReorder ? (
                  <button
                    type="button"
                    className="step-drag-handle"
                    draggable={!saving && !isEditingAny}
                    disabled={saving || isEditingAny}
                    title={isEditingAny ? "请先保存或取消当前编辑" : "拖动调整顺序，也可用方向键或 Home 置顶"}
                    aria-label={`拖动调整第 ${index + 1} 步顺序`}
                    onDragStart={(event) => {
                      event.stopPropagation();
                      event.dataTransfer.setData(STEP_DRAG_MIME, key);
                      event.dataTransfer.effectAllowed = "move";
                      const card = event.currentTarget.closest("section");
                      if (card) event.dataTransfer.setDragImage(card, 24, 24);
                      dragStartItemsRef.current = items;
                      setDraggingKey(key);
                    }}
                    onDragEnd={finishDrag}
                    onKeyDown={(event) => {
                      if (saving || isEditingAny) return;
                      if (event.key === "ArrowUp" && index > 0) {
                        event.preventDefault();
                        reorderByIndex(index, index - 1, "move");
                      } else if (event.key === "ArrowDown" && index < items.length - 1) {
                        event.preventDefault();
                        reorderByIndex(index, index + 1, "move");
                      } else if (event.key === "Home" && index > 0) {
                        event.preventDefault();
                        reorderByIndex(index, 0, "pin");
                      }
                    }}
                  >
                    <GripVertical className="h-4 w-4" />
                  </button>
                ) : null}
                <h3 className="step-heading min-w-0 break-words text-sm font-medium">
                  <StepOrderBadge number={index + 1} emphasis={cardEmphasis} pulseToken={cardFeedback?.token ?? 0} />
                  <span className="sr-only">第 {index + 1} 步</span>
                  {step.name ? <span className="step-title-text">{step.name}</span> : null}
                </h3>
              </div>
            </div>

            {isEditing ? (
              <div data-enter-confirm className="space-y-3">
                <input
                  className="form-field w-full rounded-xl p-3 text-sm"
                  disabled={saving}
                  aria-label="步骤名称"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="步骤名称（可选）"
                />
                <PromptText
                  editable
                  className="form-field min-h-[160px] w-full rounded-xl p-3 text-sm"
                  disabled={saving}
                  aria-label="步骤正文"
                  text={content}
                  marks={marks}
                  onTextChange={(text, next) => {
                    setContent(text);
                    setMarks(next);
                  }}
                  onMarksChange={setMarks}
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="ghost-button px-3 py-2 text-xs"
                    disabled={saving}
                    onClick={() => {
                      setEditingKey(null);
                      setError("");
                    }}
                  >
                    <X className="h-4 w-4" />取消
                  </button>
                  <button
                    type="button"
                    data-enter-submit
                    className="gradient-button px-3 py-2 text-xs"
                    disabled={saving || !content.trim()}
                    onClick={() =>
                      void persistSteps(
                        items.map((entry) =>
                          entry.key === key
                            ? { key: entry.key, step: { name: name.trim(), content: content.trim(), marks: remapMarks(content, content.trim(), marks) } }
                            : entry
                        ),
                        { closeEditor: true }
                      )
                    }
                  >
                    <Check className="h-4 w-4" />{saving ? "保存中…" : "保存"}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <PromptText
                  text={step.content}
                  marks={step.marks}
                  className="whitespace-pre-wrap break-words text-sm leading-7 text-white/75"
                  onMarksChange={
                    onSave && !saving
                      ? async (nextMarks) => {
                          const nextItems = items.map((entry) =>
                            entry.key === key ? { key: entry.key, step: { ...entry.step, marks: nextMarks } } : entry
                          );
                          setItems(nextItems);
                          await onSave({ ...group, steps: nextItems.map((entry) => entry.step) });
                        }
                      : undefined
                  }
                />
                <footer className="step-card-footer">
                  <div className="step-toolbar">
                    {canReorder ? (
                      <>
                        <StepReorderControls
                          index={index}
                          total={items.length}
                          disabled={saving || isEditingAny}
                          disabledReason={isEditingAny ? "请先保存或取消当前编辑" : undefined}
                          onMoveToTop={() => reorderByIndex(index, 0, "pin")}
                          onMoveUp={() => reorderByIndex(index, index - 1, "move")}
                          onMoveDown={() => reorderByIndex(index, index + 1, "move")}
                        />
                        <span className="step-toolbar-divider" aria-hidden="true" />
                      </>
                    ) : null}
                    <div className="step-action-group">
                      <button
                        type="button"
                        className="step-tool-btn"
                        title="复制这一步"
                        aria-label={`复制第 ${index + 1} 步`}
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(step.content);
                            showToast("已复制这一步的正文");
                          } catch {
                            showToast("复制失败，请重试");
                          }
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      {onSave && allowEditing ? (
                        <>
                          <button
                            type="button"
                            className="step-tool-btn"
                            disabled={saving}
                            title="编辑这一步"
                            aria-label={`编辑第 ${index + 1} 步`}
                            onClick={() => {
                              setEditingKey(key);
                              setError("");
                              setName(step.name);
                              setContent(step.content);
                              setMarks(step.marks ?? []);
                            }}
                          >
                            <PencilLine className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            className="step-tool-btn step-tool-btn-delete"
                            disabled={saving || items.length === 1}
                            title={items.length === 1 ? "至少保留一步" : "删除这一步"}
                            aria-label={`删除第 ${index + 1} 步`}
                            onClick={() => void persistSteps(items.filter((entry) => entry.key !== key), { closeEditor: editingKey === key })}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>
                </footer>
              </>
            )}
          </motion.section>
        );
      })}
    </div>
  );
}
