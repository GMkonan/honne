import { ArrowLeft, ArrowRight, Search, Star } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "./navigation.tsx";

export function SearchForm({
  value,
  label,
  placeholder,
  onSearch,
}: {
  value: string;
  label: string;
  placeholder: string;
  onSearch: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    globalThis.clearTimeout(timer.current);
    setDraft(value);
  }, [value, onSearch]);
  useEffect(() => () => globalThis.clearTimeout(timer.current), []);
  return (
    <form
      className="search-form"
      role="search"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        globalThis.clearTimeout(timer.current);
        onSearch(draft.trim());
      }}
    >
      <label className="sr-only" htmlFor="page-search">{label}</label>
      <Search size={19} aria-hidden="true" />
      <input
        id="page-search"
        type="search"
        maxLength={200}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          globalThis.clearTimeout(timer.current);
          timer.current = globalThis.setTimeout(
            () => onSearch(next.trim()),
            350,
          );
        }}
      />
      <button type="submit">Search</button>
    </form>
  );
}

export function PublicImage({
  src,
  name,
  variant,
}: {
  src: string;
  name: string;
  variant: "avatar" | "cover";
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const shown = src && failedSrc !== src;
  const initials = Array.from(name.trim()).slice(0, 2).join("").toUpperCase();
  return (
    <div className={`public-image public-image--${variant}`}>
      {shown
        ? (
          <img
            src={src}
            alt=""
            width={variant === "avatar" ? 160 : 300}
            height={variant === "avatar" ? 160 : 450}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailedSrc(src)}
          />
        )
        : (
          <span className="image-fallback" aria-hidden="true">
            {variant === "avatar" ? initials || "H" : (
              <>
                <span lang="ja">本音</span>
                <span>No cover</span>
              </>
            )}
          </span>
        )}
    </div>
  );
}

export function FavoriteMark({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={`favorite-mark${compact ? " favorite-mark--compact" : ""}`}
    >
      <Star size={13} fill="currentColor" aria-hidden="true" />
      <span className={compact ? "sr-only" : undefined}>Favorite</span>
    </span>
  );
}

export function PublishedTime({ value }: { value: string }) {
  const date = new Date(value);
  return (
    <time
      dateTime={value}
      title={date.toLocaleString("en", {
        dateStyle: "long",
        timeStyle: "short",
      })}
    >
      {date.toLocaleDateString("en", {
        year: "numeric",
        month: "short",
        day: "numeric",
      })}
    </time>
  );
}

export function ErrorNotice(
  { message, onRetry }: { message: string; onRetry: () => void },
) {
  return (
    <div className="error-notice" role="alert">
      <p>{message}</p>
      <button type="button" className="button button--quiet" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-mark" lang="ja" aria-hidden="true">余白</span>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  url,
}: {
  page: number;
  pageSize: number;
  total: number;
  url: (page: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1 && page === 1) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      {page > 1
        ? (
          <Link
            className="button button--quiet"
            href={url(page - 1)}
            rel="prev"
          >
            <ArrowLeft size={16} aria-hidden="true" />Previous
          </Link>
        )
        : <span />}
      <span className="pagination-position">Page {page} of {pages}</span>
      {page < pages
        ? (
          <Link
            className="button button--quiet"
            href={url(page + 1)}
            rel="next"
          >
            Next<ArrowRight size={16} aria-hidden="true" />
          </Link>
        )
        : <span />}
    </nav>
  );
}

export function LoadingCards({ variant }: { variant: "people" | "media" }) {
  return (
    <div className={`${variant}-grid loading-grid`} aria-hidden="true">
      {Array.from(
        { length: variant === "people" ? 6 : 12 },
        (_, index) => (
          <div className={`skeleton skeleton--${variant}`} key={index} />
        ),
      )}
    </div>
  );
}
