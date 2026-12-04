import { useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  List,
  Plus,
  Search,
  X,
} from "lucide-react";
import { personalListHash } from "../appNavigation.ts";
import { type FavoriteCandidate, favoriteTypes } from "../favoritesModel.ts";
import type { LibraryListsController } from "../useLibraryLists.ts";
import { FavoriteCover } from "./FavoriteCover.tsx";
import { LibrarySectionNav } from "./LibrarySectionNav.tsx";
import "./PersonalLists.css";

interface PersonalListsPageProps {
  controller: LibraryListsController;
  items: FavoriteCandidate[];
  libraryLoading: boolean;
  libraryError: string;
}

export function PersonalListsPage(
  { controller, items, libraryLoading, libraryError }: PersonalListsPageProps,
) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const byID = new Map(items.map((item) => [item.id, item]));
  const search = query.trim().toLocaleLowerCase();
  const matches = controller.lists.filter((list) =>
    `${list.name} ${list.description}`.toLocaleLowerCase().includes(search)
  );
  const libraryUnavailable = libraryLoading || !!libraryError;
  const showEmpty = !controller.loading && !controller.error &&
    matches.length === 0;

  function handleClearSearch() {
    setQuery("");
    searchRef.current?.focus();
  }

  return (
    <main className="page-container content personal-lists-page" tabIndex={-1}>
      <LibrarySectionNav active="lists" />
      <section className="personal-lists-index" aria-labelledby="lists-heading">
        <header className="personal-lists-header">
          <div>
            <p className="personal-lists-eyebrow">Private collections</p>
            <h1 id="lists-heading">Your lists</h1>
            {(!controller.loading && !controller.error ||
              controller.lists.length > 0) && (
              <p className="personal-lists-summary">
                {controller.lists.length}{" "}
                {controller.lists.length === 1 ? "list" : "lists"} ·{" "}
                {libraryLoading
                  ? "Loading Library…"
                  : libraryError && items.length === 0
                  ? "Library unavailable"
                  : `${items.length} Library titles`}
              </p>
            )}
          </div>
          <div className="personal-lists-actions">
            <a href={personalListHash()}>
              <BookOpen size={16} aria-hidden="true" />All titles
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
            <button
              type="button"
              className="personal-lists-primary"
              disabled={controller.loading || libraryUnavailable}
              onClick={() =>
                controller.openEditor(null)}
            >
              <Plus size={16} aria-hidden="true" />New list
            </button>
          </div>
        </header>
        <div
          className="personal-lists-search"
          role="search"
          aria-label="Personal lists"
        >
          <label>
            <span className="sr-only">Find a list</span>
            <Search size={18} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search lists by name or description…"
              value={query}
              onChange={(event) =>
                setQuery(event.target.value)}
            />
          </label>
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={handleClearSearch}
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        {controller.notice && <p role="status">{controller.notice}</p>}
        {libraryError && (
          <p className="error-banner" role="alert">
            Your Library could not be refreshed:{" "}
            {libraryError}. Editing will be available after it reloads.
          </p>
        )}
        {controller.loading && (
          <p role="status">
            {controller.lists.length ? "Refreshing lists…" : "Loading lists…"}
          </p>
        )}
        {controller.error && (
          <div className="error-banner" role="alert">
            <p>{controller.error}</p>
            <button type="button" onClick={controller.refresh}>
              Retry lists
            </button>
          </div>
        )}
        <p className="personal-lists-result-count" role="status">
          {(!controller.loading && !controller.error ||
            controller.lists.length > 0) && (
            <>
              {search
                ? `${matches.length} of ${controller.lists.length}`
                : matches.length}{" "}
              {controller.lists.length === 1 ? "list" : "lists"}
            </>
          )}
        </p>
        <ul className="personal-lists-rows" aria-label="Personal lists">
          {matches.map((list) => {
            const previews = list.mediaIds.flatMap((id) => {
              const item = byID.get(id);
              return item ? [item] : [];
            });
            const formats = [
              ...new Set(previews.map((item) =>
                favoriteTypes.find((type) =>
                  type.value === item.type
                )?.label ||
                item.type
              )),
            ];
            return (
              <li key={list.id}>
                <a
                  href={personalListHash(list.id)}
                  aria-label={`Open list ${list.name}, ${list.mediaIds.length} ${
                    list.mediaIds.length === 1 ? "title" : "titles"
                  }`}
                >
                  <span className="personal-list-covers" aria-hidden="true">
                    {previews.slice(0, 3).map((item) => (
                      <FavoriteCover
                        key={item.id}
                        title={item.title}
                        coverUrl={item.coverUrl}
                      />
                    ))}
                    {previews.length === 0 && (
                      <span className="personal-list-cover-empty">
                        <List size={26} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                  <span className="personal-list-row-copy">
                    <strong>{list.name}</strong>
                    {list.description && <span>{list.description}</span>}
                    <small>
                      {formats.map((format) => (
                        <span key={format}>{format}</span>
                      ))}
                      {formats.length === 0 && (list.mediaIds.length === 0
                        ? "No titles yet"
                        : libraryLoading
                        ? "Loading Library previews…"
                        : "Library previews unavailable")}
                    </small>
                  </span>
                  <span className="personal-list-row-count">
                    {list.mediaIds.length}{" "}
                    {list.mediaIds.length === 1 ? "title" : "titles"}
                  </span>
                  <ArrowRight
                    className="personal-list-row-arrow"
                    size={22}
                    aria-hidden="true"
                  />
                </a>
              </li>
            );
          })}
        </ul>
        {showEmpty && (
          <div className="personal-lists-empty">
            <h2>
              {search
                ? "No matching lists."
                : "Your next collection starts here."}
            </h2>
            <p>
              {search
                ? "Try another name or description, or clear your search."
                : "Create a list and bring a few titles from your Library together."}
            </p>
            <button
              type="button"
              disabled={libraryUnavailable}
              onClick={() => controller.openEditor(null)}
            >
              <Plus size={16} aria-hidden="true" />New list
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
