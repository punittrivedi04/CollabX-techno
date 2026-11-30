import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, Trash2, X } from "lucide-react";

import { formatLocalDateTime } from "../../utils/formatTime";

/**
 * Non-irritating touch long-press hook (~480ms).
 * Cancels immediately on touchmove, touchcancel, touchend, or list scroll so
 * normal taps and scrolling never accidentally trigger message actions.
 */
export function useChatLongPress(onLongPress, delay = 480) {
  const timerRef = useRef(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => cancel, [cancel]);

  const getTouchHandlers = useCallback(
    (payload, enabled = true) => {
      if (!enabled) return {};
      return {
        onTouchStart: (e) => {
          if (e.touches && e.touches.length > 1) {
            cancel();
            return;
          }
          cancel();
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              try {
                navigator.vibrate(12);
              } catch {
                // ignore unsupported haptic feedback
              }
            }
            onLongPress?.(payload);
          }, delay);
        },
        onTouchMove: cancel,
        onTouchCancel: cancel,
        onTouchEnd: cancel,
      };
    },
    [cancel, delay, onLongPress],
  );

  return { cancel, getTouchHandlers };
}

/**
 * Subtle, non-intrusive bottom action sheet for mobile/accessible message deletion.
 */
export function ChatDeleteSheet({
  open,
  message,
  deleting = false,
  onConfirm,
  onClose,
}) {
  useEffect(() => {
    if (!open) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && !deleting) {
        onClose?.();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, deleting, onClose]);

  if (!open || !message) return null;

  const previewText = String(message.content || message.message || "").trim();
  const timestamp = formatLocalDateTime(message.createdAt || message.created_at);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Message actions"
      onClick={() => !deleting && onClose?.()}
      className="fixed inset-0 z-[110] flex items-end justify-center bg-black/50 p-3 backdrop-blur-xs sm:items-center sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm overflow-hidden rounded-3xl border border-[#D4DFD7] bg-[#FFFFFF] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#E4ECE6] px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#5C6B66]">
              Message Options
            </p>
            <p className="mt-1 line-clamp-2 break-words text-sm font-semibold text-[#0F172A]">
              &ldquo;{previewText}&rdquo;
            </p>
            {timestamp && timestamp !== "—" && (
              <p className="mt-1 text-[11px] font-medium text-[#5C6B66]">
                Sent {timestamp}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            aria-label="Close message actions"
            className="rounded-full bg-[#EFF4F0] p-1.5 text-[#42504B] transition hover:bg-[#D4DFD7] disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-2 p-4">
          <button
            type="button"
            disabled={deleting}
            onClick={onConfirm}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-rose-600 px-4 py-3 text-sm font-bold text-white shadow-xs transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {deleting ? (
              <LoaderCircle size={16} className="animate-spin" />
            ) : (
              <Trash2 size={16} />
            )}
            <span>{deleting ? "Deleting..." : "Delete for Everyone"}</span>
          </button>

          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            className="w-full cursor-pointer rounded-2xl border border-[#D4DFD7] bg-[#FAFBF9] px-4 py-2.5 text-sm font-bold text-[#0F172A] transition hover:bg-[#EFF4F0] disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
