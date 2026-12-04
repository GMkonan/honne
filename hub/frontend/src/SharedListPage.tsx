import { Link2, Star } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getSharedList, getSharedListAsset } from "./api.ts";
import {
  EmptyState,
  ErrorNotice,
  Pagination,
  PublicImage,
  PublishedTime,
  SearchForm,
} from "./components.tsx";
import { statusLabels, typeLabels } from "./models.ts";
import { navigate, sharedListUrl } from "./navigation.tsx";
import { useResource } from "./useResource.ts";
import "./SharedListPage.css";

export function SharedListPage(
  { slug, readKey, q, page }: {
    slug: string;
    readKey: string;
    q: string;
    page: number;
  },
) {
  if (!readKey) {
    return (
      <section className="profile-unavailable">
        <p className="eyebrow">Unlisted list</p>
        <h1>This link is incomplete</h1>
        <p>
          Ask the owner for the full link, including the part after #. No
          account or app is needed.
        </p>
      </section>
    );
  }
  return <SharedListContent slug={slug} readKey={readKey} q={q} page={page} />;
}

function SharedListContent(
  { slug, readKey, q, page }: {
    slug: string;
    readKey: string;
    q: string;
    page: number;
  },
) {
  const load = useCallback(
    (signal: AbortSignal) => getSharedList(slug, readKey, q, page, signal),
    [slug, readKey, q, page],
  );
  const resource = useResource(`list:${slug}:${readKey}:${q}:${page}`, load);
  const list = resource.data;
  const heading = useRef<HTMLHeadingElement>(null);
  const previousPage = useRef(page);
  useEffect(() => {
    document.title = list
      ? `${list.name} — Honne shared list`
      : "Shared list — Honne";
  }, [list]);
  useEffect(() => {
    if (page !== previousPage.current) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
    previousPage.current = page;
  }, [page]);
  const handleSearch = useCallback(
    (value: string) => navigate(sharedListUrl(slug, readKey, value)),
    [slug, readKey],
  );

  if (!list) {
    return (
      <section className="profile-unavailable">
        <p className="eyebrow">Unlisted list</p>
        {resource.loading
          ? (
            <>
              <h1>Opening shared list…</h1>
              <p role="status">Loading the shared titles.</p>
            </>
          )
          : resource.errorStatus === 404
          ? (
            <>
              <h1>List not available</h1>
              <p>
                This link may have been renewed or sharing disabled. Ask the
                owner for a current link.
              </p>
            </>
          )
          : (
            <>
              <h1>Could not open this list</h1>
              <ErrorNotice
                message={resource.error || "Try loading this list again."}
                onRetry={resource.retry}
              />
            </>
          )}
      </section>
    );
  }
  return (
    <article className="shared-list-page">
      <header className="shared-list-heading">
        <p className="eyebrow">
          <Link2 size={14} aria-hidden="true" />Unlisted · Read only
        </p>
        <h1>{list.name}</h1>
        {list.description && (
          <p className="shared-list-description">{list.description}</p>
        )}
        <div className="shared-list-meta">
          <span>
            {list.entryCount} {list.entryCount === 1 ? "title" : "titles"}
          </span>
          <span>
            Updated <PublishedTime value={list.publishedAt} />
          </span>
        </div>
        <p className="shared-list-privacy">
          Only this list is shared. Anyone with its link can read it. No
          profile, account or app required.
        </p>
      </header>
      <section
        aria-labelledby="shared-titles-heading"
        className="shared-list-titles"
      >
        <SearchForm
          value={q}
          label="Search this list"
          placeholder="Find a title…"
          onSearch={handleSearch}
        />
        <div className="shared-list-results">
          <h2 id="shared-titles-heading" ref={heading} tabIndex={-1}>Titles</h2>
          <p role="status">
            {list.total} {list.total === 1 ? "title" : "titles"}
            {q ? " found" : ""} · List order
          </p>
        </div>
        {resource.error && (
          <ErrorNotice message={resource.error} onRetry={resource.retry} />
        )}
        {resource.loading && <p role="status">Refreshing shared titles…</p>}
        {list.items.length
          ? (
            <ol
              className="shared-list-rows"
              start={(list.page - 1) * list.pageSize + 1}
            >
              {list.items.map((entry) => (
                <li key={entry.key}>
                  <div className="shared-list-cover">
                    <SharedListCover
                      src={entry.coverUrl}
                      name={entry.title}
                      slug={slug}
                      readKey={readKey}
                    />
                  </div>
                  <div className="shared-list-title-copy">
                    <p className="shared-list-type">{typeLabels[entry.type]}</p>
                    <h3>{entry.title}</h3>
                    {list.shareStatus && entry.status && (
                      <p className="shared-list-entry-status">
                        {statusLabels[entry.status]}
                      </p>
                    )}
                  </div>
                  {list.shareRating && entry.rating !== undefined && (
                    <span
                      className="shared-list-rating"
                      aria-label={`Rated ${entry.rating} out of 10`}
                    >
                      <Star size={16} aria-hidden="true" />
                      {entry.rating}
                      <span aria-hidden="true">/10</span>
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )
          : (
            <EmptyState
              title={q ? "No matching titles" : "A little room for more"}
            >
              {q
                ? "Try a different title in this list."
                : "The owner has not added any titles to this list yet."}
            </EmptyState>
          )}
        <Pagination
          page={list.page}
          pageSize={list.pageSize}
          total={list.total}
          url={(page) => sharedListUrl(slug, readKey, q, page)}
        />
      </section>
    </article>
  );
}

export function SharedListCover(
  { src, name, slug, readKey }: {
    src: string;
    name: string;
    slug: string;
    readKey: string;
  },
) {
  const [image, setImage] = useState<{ source: string; url: string } | null>(
    null,
  );
  const identity = `${src}#${readKey}`;
  useEffect(() => {
    if (!src) return;
    const controller = new AbortController();
    let url = "";
    getSharedListAsset(src, slug, readKey, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setImage({ source: identity, url });
    }, () => {
      if (!controller.signal.aborted) setImage(null);
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [src, slug, readKey, identity]);
  return (
    <PublicImage
      src={image?.source === identity ? image.url : ""}
      name={name}
      variant="cover"
    />
  );
}
