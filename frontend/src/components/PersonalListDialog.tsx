import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import { X } from "lucide-react";
import "./PersonalListEditor.css";

interface PersonalListDialogProps {
  title: string;
  saving: boolean;
  onClose: () => void;
  children: ReactNode;
}

export function PersonalListDialog(
  { title, saving, onClose, children }: PersonalListDialogProps,
) {
  const titleID = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const initial = dialogRef.current?.querySelector<HTMLElement>(
      "[data-initial-focus]:not(:disabled)",
    );
    (initial || dialogRef.current)?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus();
      } else document.querySelector<HTMLElement>("main")?.focus();
    };
  }, []);
  useEffect(() => {
    if (saving) dialogRef.current?.focus();
  }, [saving]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (!saving) onClose();
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]",
      ) || [],
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) {
      event.preventDefault();
      dialogRef.current?.focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (document.activeElement === last ||
        document.activeElement === dialogRef.current)
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (!saving && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleID}
        aria-busy={saving}
        tabIndex={-1}
        className="modal personal-list-dialog"
        onKeyDown={handleKeyDown}
      >
        <header className="modal-header">
          <h2 id={titleID}>{title}</h2>
          <button
            type="button"
            aria-label="Close list dialog"
            onClick={onClose}
            disabled={saving}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
