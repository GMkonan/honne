import { useId } from "react";
import {
  ArrowLeft,
  LockKeyhole,
  Pencil,
  Plus,
  Share2,
  Trash2,
} from "lucide-react";
import { personalListHash, personalListsHash } from "../appNavigation.ts";
import type { LibraryListsController } from "../useLibraryLists.ts";
import "./PersonalLists.css";

export function PersonalListHeading(
  { controller, libraryUnavailable, onShare }: {
    controller: LibraryListsController;
    libraryUnavailable: boolean;
    onShare?: () => void;
  },
) {
  const list = controller.selected;
  const headingID = useId();
  return (
    <section
      className="personal-list-detail-header"
      aria-labelledby={headingID}
    >
      <nav className="personal-list-breadcrumb" aria-label="List breadcrumb">
        <a href={personalListsHash()}>
          <ArrowLeft size={14} aria-hidden="true" />All lists
        </a>
      </nav>
      <div className="personal-list-detail-heading">
        <div className="personal-list-detail-copy">
          <div className="personal-list-detail-meta">
            <span>
              <LockKeyhole size={12} aria-hidden="true" />Private list
            </span>
            {list && (
              <span>
                {list.mediaIds.length}{" "}
                {list.mediaIds.length === 1 ? "title" : "titles"}
              </span>
            )}
          </div>
          <h1 id={headingID}>{list?.name || "List"}</h1>
          {list?.description && <p>{list.description}</p>}
        </div>
        {list && (
          <div className="library-list-actions">
            {onShare && (
              <button
                type="button"
                disabled={controller.loading || libraryUnavailable}
                onClick={onShare}
              >
                <Share2 size={15} aria-hidden="true" />Share list
              </button>
            )}
            <button
              type="button"
              className="library-list-add"
              disabled={controller.loading || libraryUnavailable}
              onClick={() => controller.openEditor(list, "titles")}
            >
              <Plus size={15} aria-hidden="true" />Add titles
            </button>
            <button
              type="button"
              disabled={controller.loading || libraryUnavailable}
              onClick={() => controller.openEditor(list)}
            >
              <Pencil size={15} aria-hidden="true" />Edit list
            </button>
            <button
              type="button"
              className="library-list-delete"
              disabled={controller.loading}
              aria-label="Delete this list"
              title="Delete list"
              onClick={controller.openDelete}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

export function LibraryListHeading(
  { controller, count }: {
    controller: LibraryListsController;
    count: number;
  },
) {
  const total = controller.selected?.mediaIds.length;
  const visibleCount = total !== undefined && count !== total
    ? `${count} of ${total}`
    : String(count);

  return (
    <div className="library-list-context">
      <div className="library-list-title">
        <h2>
          {controller.listID === null ? "Your collection" : "Titles"}
        </h2>
        <span
          className="library-list-count"
          role={controller.listID === null ? undefined : "status"}
        >
          {total === undefined
            ? `${count} results`
            : `${visibleCount} ${total === 1 ? "title" : "titles"}`}
        </span>
      </div>
    </div>
  );
}

export function LibraryListFeedback(
  { controller, libraryError }: {
    controller: LibraryListsController;
    libraryError: string;
  },
) {
  return (
    <div className="library-list-feedback">
      {controller.notice && <p role="status">{controller.notice}</p>}
      {libraryError && (
        <p className="error-banner" role="alert">
          Your Library could not be loaded: {libraryError}
        </p>
      )}
      {controller.listID !== null && controller.error && (
        <div className="error-banner" role="alert">
          <p>{controller.error}</p>
          <button type="button" onClick={controller.refresh}>Retry list</button>
        </div>
      )}
      {controller.blocked && (controller.loading
        ? <p role="status">Loading list…</p>
        : !controller.error && (
          <p role="status">
            This list was not found. It may have been deleted.{" "}
            <a href={personalListsHash()}>All lists</a>
            {" · "}
            <a href={personalListHash()}>Show all titles</a>
          </p>
        ))}
    </div>
  );
}
