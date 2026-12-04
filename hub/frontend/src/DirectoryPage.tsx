import { ArrowUpRight, BookOpen } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { listProfiles } from "./api.ts";
import {
  EmptyState,
  ErrorNotice,
  LoadingCards,
  Pagination,
  PublicImage,
  PublishedTime,
  SearchForm,
} from "./components.tsx";
import { directoryUrl, Link, navigate, profileUrl } from "./navigation.tsx";
import { useResource } from "./useResource.ts";

export function DirectoryPage({ q, page }: { q: string; page: number }) {
  const load = useCallback(
    (signal: AbortSignal) => listProfiles(q, page, signal),
    [q, page],
  );
  const resource = useResource(`directory:${q}:${page}`, load);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousPage = useRef(page);
  const handleSearch = useCallback(
    (value: string) => navigate(directoryUrl(value)),
    [],
  );
  useEffect(() => {
    document.title = "Honne — Community";
  }, []);
  useEffect(() => {
    if (previousPage.current !== page) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
    previousPage.current = page;
  }, [page]);
  const data = resource.data;
  return (
    <>
      <section className="directory-intro" aria-labelledby="directory-title">
        <div className="intro-copy">
          <p className="eyebrow">
            <span className="small-mark" /> The Honne community
          </p>
          <h1 id="directory-title">
            Every collection.<br />
            <em>A point of view.</em>
          </h1>
          <p className="intro-description">
            Anime, books, games, and everything in between. Meet the people
            behind the stories they choose to share.
          </p>
        </div>
        <div className="intro-bookplate" aria-hidden="true">
          <span className="bookplate-wordmark" lang="ja">本音</span>
          <span className="bookplate-caption">
            Stories, kept close.<br />Collections, shared.
          </span>
        </div>
      </section>
      <section className="directory-section" aria-labelledby="people-title">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Find your people</p>
            <h2 id="people-title" tabIndex={-1} ref={heading}>
              Explore collections
            </h2>
          </div>
          <span className="section-note">People, not an algorithm.</span>
        </div>
        <SearchForm
          value={q}
          label="Search people"
          placeholder="Search by name or @handle"
          onSearch={handleSearch}
        />
        <div
          className="results-line"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {resource.loading
            ? "Finding people…"
            : data
            ? `${data.total.toLocaleString("en")} ${
              data.total === 1 ? "person" : "people"
            }${q ? ` matching “${q}”` : " sharing on Honne"}`
            : ""}
        </div>
        {resource.error && (
          <ErrorNotice message={resource.error} onRetry={resource.retry} />
        )}
        <div aria-busy={resource.loading}>
          {resource.loading && !data && <LoadingCards variant="people" />}
          {data && data.items.length > 0 && (
            <div className="people-grid">
              {data.items.map((profile) => (
                <article className="person-card" key={profile.handle}>
                  <Link
                    className="person-link"
                    href={profileUrl(profile.handle)}
                    aria-label={`Explore ${profile.displayName}'s collection`}
                  >
                    <div className="person-card-top">
                      <PublicImage
                        src={profile.avatarUrl}
                        name={profile.displayName}
                        variant="avatar"
                      />
                      <ArrowUpRight
                        className="person-arrow"
                        size={21}
                        aria-hidden="true"
                      />
                    </div>
                    <p className="person-handle">@{profile.handle}</p>
                    <h3>{profile.displayName}</h3>
                    <p
                      className={`person-bio${
                        profile.bio ? "" : " person-bio--empty"
                      }`}
                    >
                      {profile.bio || "A collection speaks for itself."}
                    </p>
                    <div className="person-card-bottom">
                      <span>
                        <BookOpen size={15} aria-hidden="true" />
                        {profile.entryCount.toLocaleString("en")} shared{" "}
                        {profile.entryCount === 1 ? "title" : "titles"}
                      </span>
                      <span className="person-published">
                        Updated <PublishedTime value={profile.publishedAt} />
                      </span>
                    </div>
                  </Link>
                </article>
              ))}
            </div>
          )}
          {data && !resource.loading && data.items.length === 0 && (
            <EmptyState
              title={page > 1
                ? "No people on this page"
                : q
                ? "No people found"
                : "The first collection is still to come"}
              action={q || page > 1
                ? (
                  <Link className="button button--quiet" href="/">
                    Explore all people
                  </Link>
                )
                : undefined}
            >
              {page > 1
                ? "Return to the directory to see the latest shared collections."
                : q
                ? "Try a different name or handle, or explore the whole community."
                : "Public profiles appear here when someone chooses to share from their own Honne."}
            </EmptyState>
          )}
          {data && data.items.length > 0 && (
            <Pagination
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              url={(next) => directoryUrl(q, next)}
            />
          )}
        </div>
      </section>
    </>
  );
}
