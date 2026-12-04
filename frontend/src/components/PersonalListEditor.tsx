import { type FormEvent, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, X } from "lucide-react";
import { type FavoriteCandidate, favoriteTypes } from "../favoritesModel.ts";
import {
  type PersonalList,
  personalListError,
  type PersonalListInput,
} from "../personalListsModel.ts";
import { FavoriteCover } from "./FavoriteCover.tsx";
import { PersonalListDialog } from "./PersonalListDialog.tsx";

interface PersonalListEditorProps {
  list: PersonalList | null;
  items: FavoriteCandidate[];
  libraryUnavailable: boolean;
  initialFocus?: "name" | "titles";
  onSave: (input: PersonalListInput, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
}

export function PersonalListEditor(
  { list, items, libraryUnavailable, initialFocus = "name", onSave, onClose }:
    PersonalListEditorProps,
) {
  const [name, setName] = useState(list?.name || "");
  const [description, setDescription] = useState(list?.description || "");
  const [ids, setIDs] = useState(list?.mediaIds || []);
  const [query, setQuery] = useState("");
  const [mediaType, setMediaType] = useState("all");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const activeSave = useRef<AbortController | null>(null);
  useEffect(() => () => activeSave.current?.abort(), []);

  const byID = new Map(items.map((item) => [item.id, item]));
  const selected = ids.flatMap((id) => {
    const item = byID.get(id);
    return item ? [item] : [];
  });
  const matches = items.filter((item) =>
    (mediaType === "all" || item.type === mediaType) &&
    item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  ).sort((a, b) => a.title.localeCompare(b.title));

  function handleToggle(id: number) {
    if (activeSave.current) return;
    setIDs((current) =>
      current.includes(id)
        ? current.filter((entry) => entry !== id)
        : [...current, id]
    );
  }

  function handleMove(index: number, direction: -1 | 1) {
    if (activeSave.current) return;
    const next = selected.map((item) => item.id);
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setIDs(next);
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (activeSave.current || libraryUnavailable) return;
    if (!name.trim() || Array.from(name.trim()).length > 120) {
      setError("Name must contain between 1 and 120 characters.");
      return;
    }
    if (Array.from(description.trim()).length > 2000) {
      setError("Description cannot exceed 2000 characters.");
      return;
    }
    const controller = new AbortController();
    activeSave.current = controller;
    setSaving(true);
    setError("");
    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        mediaIds: selected.map((item) => item.id),
      }, controller.signal);
    } catch (caught: unknown) {
      if (!controller.signal.aborted) setError(personalListError(caught));
    } finally {
      if (!controller.signal.aborted) {
        activeSave.current = null;
        setSaving(false);
      }
    }
  }

  return (
    <PersonalListDialog
      title={list ? "Edit list" : "New list"}
      saving={saving}
      onClose={onClose}
    >
      <form onSubmit={handleSave}>
        <div className="personal-list-editor-body">
          <fieldset disabled={saving} className="personal-list-fields">
            <label>
              Name<input
                data-initial-focus={initialFocus === "name" ? true : undefined}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                aria-describedby={error ? "list-editor-error" : undefined}
              />
            </label>
            <label>
              Description (optional)
              <textarea
                value={description}
                rows={2}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
          </fieldset>
          <div className="personal-list-picker">
            <fieldset
              disabled={saving || libraryUnavailable}
              className="personal-list-candidates"
            >
              <legend>Your Library</legend>
              <div className="personal-list-search">
                <label>
                  Search Library titles<input
                    data-initial-focus={initialFocus === "titles"
                      ? true
                      : undefined}
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <label>
                  Media type<select
                    value={mediaType}
                    onChange={(event) => setMediaType(event.target.value)}
                  >
                    <option value="all">All media</option>
                    {favoriteTypes.map((type) => (
                      <option key={type.value} value={type.value}>
                        {type.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div
                className="personal-list-candidate-grid"
                aria-label="Library titles"
              >
                {matches.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="personal-list-candidate"
                    aria-label={`Select ${item.title}`}
                    aria-pressed={ids.includes(item.id)}
                    onClick={() => handleToggle(item.id)}
                  >
                    <FavoriteCover
                      title={item.title}
                      coverUrl={item.coverUrl}
                    />
                    <span>{item.title}</span>
                    {ids.includes(item.id) && (
                      <Check size={18} aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
              {matches.length === 0 && (
                <p role="status">
                  {items.length === 0
                    ? "Add titles to your Library to include them here."
                    : "No matching Library titles."}
                </p>
              )}
            </fieldset>
            <fieldset
              disabled={saving || libraryUnavailable}
              className="personal-list-order"
            >
              <legend>List order · {selected.length}</legend>
              {selected.length === 0 && <p>No titles selected yet.</p>}
              <ol aria-label="List order">
                {selected.map((item, index) => (
                  <li key={item.id}>
                    <FavoriteCover
                      title={item.title}
                      coverUrl={item.coverUrl}
                    />
                    <span>{item.title}</span>
                    <div>
                      <button
                        type="button"
                        aria-label={`Move ${item.title} up`}
                        disabled={index === 0}
                        onClick={() => handleMove(index, -1)}
                      >
                        <ArrowUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${item.title} down`}
                        disabled={index === selected.length - 1}
                        onClick={() => handleMove(index, 1)}
                      >
                        <ArrowDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${item.title} from list`}
                        onClick={() => handleToggle(item.id)}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </fieldset>
          </div>
          {libraryUnavailable && (
            <p role="alert">
              Your Library is unavailable. Your draft is preserved; saving will
              be available after it reloads.
            </p>
          )}
          {error && (
            <p id="list-editor-error" className="error-banner" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="personal-list-dialog-footer">
          <button type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={saving || libraryUnavailable}
          >
            {saving ? "Saving…" : "Save list"}
          </button>
        </footer>
      </form>
    </PersonalListDialog>
  );
}
