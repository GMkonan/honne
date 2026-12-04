import { useEffect, useRef, useState } from "react";
import { personalListError } from "../personalListsModel.ts";
import { PersonalListDialog } from "./PersonalListDialog.tsx";

interface PersonalListDeleteDialogProps {
  name: string;
  onDelete: (signal: AbortSignal) => Promise<void>;
  onClose: () => void;
}

export function PersonalListDeleteDialog(
  { name, onDelete, onClose }: PersonalListDeleteDialogProps,
) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const activeDelete = useRef<AbortController | null>(null);
  useEffect(() => () => activeDelete.current?.abort(), []);
  async function handleDelete() {
    if (activeDelete.current) return;
    const controller = new AbortController();
    activeDelete.current = controller;
    setSaving(true);
    setError("");
    try {
      await onDelete(controller.signal);
    } catch (caught: unknown) {
      if (!controller.signal.aborted) setError(personalListError(caught));
    } finally {
      if (!controller.signal.aborted) {
        activeDelete.current = null;
        setSaving(false);
      }
    }
  }
  return (
    <PersonalListDialog title="Delete list?" saving={saving} onClose={onClose}>
      <div className="personal-list-delete-body">
        <p>
          Delete{" "}
          <strong>{name}</strong>? Your Library titles will not be deleted.
        </p>
        <p>
          If this list was shared, its removal is queued separately. The old
          link may remain readable until the hub confirms removal, especially
          while the hub is unavailable. Saved copies cannot be recalled.
        </p>
        {error && <p className="error-banner" role="alert">{error}</p>}
      </div>
      <footer className="personal-list-dialog-footer">
        <button
          type="button"
          data-initial-focus
          onClick={onClose}
          disabled={saving}
        >
          Cancel
        </button>
        <button type="button" onClick={handleDelete} disabled={saving}>
          {saving ? "Deleting…" : "Delete list"}
        </button>
      </footer>
    </PersonalListDialog>
  );
}
