import { ArrowLeft, BookOpen, Star } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { getProfile, listEntries } from "./api.ts";
import {
  EmptyState,
  ErrorNotice,
  FavoriteMark,
  LoadingCards,
  Pagination,
  PublicImage,
  PublishedTime,
  SearchForm,
} from "./components.tsx";
import {
  type CollectionFilters,
  mediaStatuses,
  mediaTypes,
  type PublicProfile,
  statusLabels,
  typeLabels,
} from "./models.ts";
import { Link, navigate, profileUrl } from "./navigation.tsx";
import { useResource } from "./useResource.ts";

export function ProfilePage(
  { handle, filters }: { handle: string; filters: CollectionFilters },
) {
  const load = useCallback(
    (signal: AbortSignal) => getProfile(handle, signal),
    [handle],
  );
  const resource = useResource(`profile:${handle}`, load);
  const profile = resource.data;
  useEffect(() => {
    document.title = profile
      ? `${profile.displayName} (@${profile.handle}) — Honne`
      : `@${handle} — Honne`;
  }, [handle, profile]);
  if (!profile) {
    return (
      <section className="profile-unavailable">
        <Link className="back-link" href="/">
          <ArrowLeft size={16} aria-hidden="true" />Explore people
        </Link>
        {resource.loading
          ? (
            <>
              <h1>Opening @{handle}…</h1>
              <p role="status">Loading the public profile.</p>
              <LoadingCards variant="media" />
            </>
          )
          : resource.errorStatus === 404
          ? (
            <>
              <h1>Profile not available</h1>
              <p>
                This profile may not be published, or its owner may have removed
                it.
              </p>
              <Link className="button" href="/">Explore other collections</Link>
            </>
          )
          : (
            <>
              <h1>Could not open this profile</h1>
              <ErrorNotice
                message={resource.error || "Try loading this profile again."}
                onRetry={resource.retry}
              />
            </>
          )}
      </section>
    );
  }
  return (
    <>
      <Link className="back-link" href="/">
        <ArrowLeft size={16} aria-hidden="true" />Explore people
      </Link>
      <section className="profile-identity" aria-labelledby="profile-title">
        <div className="identity-spine" aria-hidden="true" lang="ja">本音</div>
        <div className="identity-avatar">
          <PublicImage
            src={profile.avatarUrl}
            name={profile.displayName}
            variant="avatar"
          />
        </div>
        <div className="identity-copy">
          <p className="person-handle">@{profile.handle}</p>
          <h1 id="profile-title">{profile.displayName}</h1>
          {profile.bio && <p className="profile-bio">{profile.bio}</p>}
          <div className="identity-meta">
            <span>
              <BookOpen size={15} aria-hidden="true" />
              {profile.entryCount.toLocaleString("en")} shared{" "}
              {profile.entryCount === 1 ? "title" : "titles"}
            </span>
            {profile.shareFavorites && (
              <span>
                <Star size={15} aria-hidden="true" />
                {profile.favoriteCount.toLocaleString("en")}{" "}
                {profile.favoriteCount === 1 ? "favorite" : "favorites"}
              </span>
            )}
            <span>
              Published <PublishedTime value={profile.publishedAt} />
            </span>
          </div>
        </div>
        <span className="identity-caption" aria-hidden="true">
          A personal collection
        </span>
      </section>
      {resource.error && (
        <ErrorNotice message={resource.error} onRetry={resource.retry} />
      )}
      <Collection profile={profile} filters={filters} />
    </>
  );
}

function Collection(
  { profile, filters }: { profile: PublicProfile; filters: CollectionFilters },
) {
  const { handle } = profile;
  const q = filters.q;
  const type = filters.type;
  const status = profile.shareStatus ? filters.status : "";
  const favorites = profile.shareFavorites && filters.favorites;
  const page = filters.page;
  const load = useCallback(
    (signal: AbortSignal) =>
      listEntries(handle, { q, type, status, favorites, page }, signal),
    [handle, q, type, status, favorites, page],
  );
  const resource = useResource(
    `entries:${handle}:${q}:${type}:${status}:${favorites}:${page}`,
    load,
  );
  const setFilters = useCallback((change: Partial<CollectionFilters>) => {
    navigate(
      profileUrl(handle, { q, type, status, favorites, page: 1, ...change }),
    );
  }, [handle, q, type, status, favorites]);
  const handleSearch = useCallback(
    (value: string) => setFilters({ q: value }),
    [setFilters],
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const previousPage = useRef(page);
  useEffect(() => {
    if (previousPage.current !== page) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start" });
    }
    previousPage.current = page;
  }, [page]);
  const data = resource.data;
  const hasFilters = Boolean(q || type || status);
  const baseFilters: CollectionFilters = {
    q: "",
    type: "",
    status: "",
    favorites,
    page: 1,
  };
  return (
    <section className="collection-section" aria-labelledby="collection-title">
      <div className="collection-heading">
        <h2 id="collection-title" ref={heading} tabIndex={-1}>
          {favorites ? "Favorites" : "The collection"}
        </h2>
        <p>Shared by {profile.displayName}</p>
      </div>
      {profile.shareFavorites && (
        <nav className="collection-views" aria-label="Collection view">
          <Link
            href={profileUrl(handle, {
              q,
              type,
              status,
              favorites: false,
              page: 1,
            })}
            aria-current={!favorites ? "page" : undefined}
          >
            <BookOpen size={16} aria-hidden="true" />All titles<span>
              {profile.entryCount.toLocaleString("en")}
            </span>
          </Link>
          <Link
            href={profileUrl(handle, {
              q,
              type,
              status,
              favorites: true,
              page: 1,
            })}
            aria-current={favorites ? "page" : undefined}
          >
            <Star size={16} aria-hidden="true" />Favorites<span>
              {profile.favoriteCount.toLocaleString("en")}
            </span>
          </Link>
        </nav>
      )}
      <div className="collection-toolbar">
        <SearchForm
          value={q}
          label="Search collection titles"
          placeholder="Find a title in this collection"
          onSearch={handleSearch}
        />
        <div className="filter-fields">
          <label>
            <span>Type</span>
            <select
              value={type}
              onChange={(event) => {
                const selected = mediaTypes.find((item) =>
                  item === event.target.value
                ) || "";
                setFilters({ type: selected });
              }}
            >
              <option value="">All types</option>
              {mediaTypes.map((item) => (
                <option key={item} value={item}>{typeLabels[item]}</option>
              ))}
            </select>
          </label>
          {profile.shareStatus && (
            <label>
              <span>Status</span>
              <select
                value={status}
                onChange={(event) => {
                  const selected = mediaStatuses.find((item) =>
                    item === event.target.value
                  ) || "";
                  setFilters({ status: selected });
                }}
              >
                <option value="">All statuses</option>
                {mediaStatuses.map((item) => (
                  <option key={item} value={item}>{statusLabels[item]}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      <div className="results-line">
        <span role="status" aria-live="polite" aria-atomic="true">
          {resource.loading
            ? "Finding titles…"
            : data
            ? `${data.total.toLocaleString("en")} ${
              data.total === 1 ? "title" : "titles"
            }${
              hasFilters
                ? " matching your filters"
                : favorites
                ? " marked as favorites"
                : " in this public collection"
            }`
            : ""}
        </span>
        {hasFilters && (
          <Link className="text-link" href={profileUrl(handle, baseFilters)}>
            Clear filters
          </Link>
        )}
      </div>
      {resource.error && (
        <ErrorNotice message={resource.error} onRetry={resource.retry} />
      )}
      <div aria-busy={resource.loading}>
        {resource.loading && !data && <LoadingCards variant="media" />}
        {data && data.items.length > 0 && (
          <div className="media-grid">
            {data.items.map((entry) => (
              <article className="media-card" key={entry.key}>
                <div className="media-artwork">
                  <PublicImage
                    src={entry.coverUrl}
                    name={entry.title}
                    variant="cover"
                  />
                  {profile.shareFavorites && entry.favorite && (
                    <FavoriteMark compact />
                  )}
                  {profile.shareRating && entry.rating !== undefined && (
                    <span
                      className="rating"
                      aria-label={`Rated ${entry.rating} out of 10`}
                    >
                      {entry.rating}
                      <span>/10</span>
                    </span>
                  )}
                </div>
                <div className="media-caption">
                  <p className="media-type">{typeLabels[entry.type]}</p>
                  <h3>{entry.title}</h3>
                  {profile.shareStatus && entry.status && (
                    <p className={`media-status media-status--${entry.status}`}>
                      <span aria-hidden="true" />
                      {statusLabels[entry.status]}
                    </p>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
        {data && !resource.loading && data.items.length === 0 && (
          <EmptyState
            title={page > 1
              ? "No titles on this page"
              : hasFilters
              ? "No titles found"
              : favorites
              ? "No shared favorites yet"
              : "A little room for stories"}
            action={hasFilters || page > 1
              ? (
                <Link
                  className="button button--quiet"
                  href={profileUrl(handle, baseFilters)}
                >
                  Reset this view
                </Link>
              )
              : undefined}
          >
            {page > 1
              ? "The collection may have changed. Return to the first page."
              : hasFilters
              ? "Try another title, type, or status, or clear your filters."
              : favorites
              ? "This person has not marked any published titles as favorites."
              : "This person has not shared any titles yet."}
          </EmptyState>
        )}
        {data && data.items.length > 0 && (
          <Pagination
            page={data.page}
            pageSize={data.pageSize}
            total={data.total}
            url={(next) =>
              profileUrl(handle, { q, type, status, favorites, page: next })}
          />
        )}
      </div>
      <p className="public-note">
        A window into a collection, not the whole story. Only what{" "}
        {profile.displayName} chooses to publish appears here.
      </p>
    </section>
  );
}
