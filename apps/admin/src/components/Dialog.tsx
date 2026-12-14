import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

/** 统一原生顶层 <dialog>（modal 居中小框 | drawer 右侧滑出抽屉）。 */
export function Dialog({
  open,
  title,
  onClose,
  variant = "modal",
  dismissible = true,
  children,
  className = "",
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  variant?: "modal" | "drawer";
  dismissible?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();
  const isDrawer = variant === "drawer";

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    return () => {
      if (dialog.open) {
        if (typeof dialog.close === "function") dialog.close();
        else dialog.removeAttribute("open");
      }
    };
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const target = isDrawer ? sheetRef.current : dialog;
      if (!target) return false;
      const r = target.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const supportsClosedBy = !isDrawer && typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;
    const handleClose = () => { dialog.returnValue = ""; onCloseRef.current(); };
    const handleCancel = (e: Event) => { e.preventDefault(); if (dismissible) onCloseRef.current(); };
    const onPointerDown = (e: PointerEvent) => { if (dismissible && !supportsClosedBy) pressedOutside = isOutside(e); };
    const onPointerUp = (e: PointerEvent) => {
      if (dismissible && !supportsClosedBy && pressedOutside && isOutside(e)) {
        pressedOutside = false;
        onCloseRef.current();
      }
    };
    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, [open, dismissible, isDrawer]);

  if (!open) return null;

  if (isDrawer) {
    return (
      <dialog ref={ref} className="m-drawer" aria-labelledby={titleId}>
        <div ref={sheetRef} className={`m-drawer-sheet ${className}`.trim()}>
          <div className="m-drawer-head">
            <h2 id={titleId}>{title}</h2>
            <button type="button" className="icon-btn" aria-label="关闭抽屉" autoFocus onClick={() => onCloseRef.current()}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="m-drawer-body">{children}</div>
        </div>
      </dialog>
    );
  }

  return (
    <dialog
      ref={ref}
      className={`m-dialog ${className}`.trim()}
      aria-labelledby={titleId}
      {...({ closedby: dismissible ? "any" : "none" } as Record<string, string>)}
    >
      <div className="m-dialog-head">
        <h2 id={titleId}>{title}</h2>
        {dismissible ? (
          <button type="button" className="icon-btn" aria-label="关闭" onClick={() => onCloseRef.current()}>
            <X size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div className="m-dialog-body">{children}</div>
    </dialog>
  );
}
