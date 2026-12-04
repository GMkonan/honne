import { useState } from "react";
import { mediaStatusLabel } from "../mediaTracking.ts";
import type { PublicProfilePreview as Preview } from "../publicProfileModel.ts";

export function publicProfileLink(raw: string): string {
  try {
    const url = new URL(raw);
    return (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username && !url.password
      ? url.href
      : "";
  } catch {
    return "";
  }
}

export function privatePublicAvatar(raw: string): string {
  if (!raw) return "";
  try {
    const url = new URL(raw, globalThis.location.origin);
    return url.origin === globalThis.location.origin &&
        url.pathname === "/api/public-profile/avatar" &&
        !url.username && !url.password
      ? `${url.pathname}${url.search}`
      : "";
  } catch {
    return "";
  }
}

export function PublicProfileImage(
  { src, avatar = false }: { src: string; avatar?: boolean },
) {
  const [failedSource, setFailedSource] = useState("");
  const safeSource = avatar ? privatePublicAvatar(src) : publicProfileLink(src);
  return safeSource && failedSource !== safeSource
    ? (
      <img
        src={safeSource}
        alt=""
        loading="lazy"
        width={avatar ? 72 : 40}
        height={avatar ? 72 : 56}
        referrerPolicy="no-referrer"
        onError={() => setFailedSource(safeSource)}
      />
    )
    : (
      <span className="public-profile-image-fallback" aria-hidden="true">
        本音
      </span>
    );
}

export function PublicProfilePreview({ preview }: { preview: Preview }) {
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(24);
  const filtered = preview.entries.filter((entry) =>
    entry.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  );
  return (
    <div className="public-profile-snapshot">
      <header className="public-profile-snapshot-identity">
        <div className="public-profile-avatar">
          <PublicProfileImage src={preview.avatarUrl} avatar />
        </div>
        <div>
          <span className="public-profile-caption">PUBLIC IDENTITY</span>
          <h4>{preview.configuration.displayName}</h4>
          <span className="public-profile-handle">
            @{preview.configuration.handle}
          </span>
          {preview.configuration.bio && <p>{preview.configuration.bio}</p>}
        </div>
      </header>
      <div className="public-profile-boundary">
        <div>
          <strong>{preview.entryCount} public titles</strong>
          <span>Title, media type, and permitted cover</span>
          <span>
            Status {preview.configuration.shareStatus ? "shared" : "private"}
            · Rating {preview.configuration.shareRating ? "shared" : "private"}
          </span>
          <span>
            {preview.configuration.shareFavorites
              ? `${preview.favoriteCount} public favorites`
              : "Favorites private"}
          </span>
        </div>
        <div>
          <strong>Always private</strong>
          <span>Notes, progress, activity, and integration accounts</span>
          <span>Unselected titles and private Library totals</span>
        </div>
      </div>
      <p className="public-profile-policy">
        {preview.configuration.scope === "all"
          ? "Whole Library: new titles will also be shared automatically."
          : "Selected titles only: future Library additions stay private until you select them."}
      </p>
      <label className="public-profile-field">
        Search preview titles
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setShown(24);
          }}
        />
      </label>
      <p className="public-profile-result-count" role="status">
        {filtered.length} {filtered.length === 1 ? "title" : "titles"}{" "}
        in this preview
      </p>
      {filtered.length === 0 ? <p>No titles match this preview search.</p> : (
        <ul
          className="public-profile-preview-entries"
          aria-label="Public titles"
        >
          {filtered.slice(0, shown).map((entry) => (
            <li key={entry.key}>
              <div className="public-profile-entry-cover">
                <PublicProfileImage src={entry.coverUrl} />
              </div>
              <div>
                <strong>{entry.title}</strong>
                <span>{entry.type.replaceAll("_", " ")}</span>
                {preview.configuration.shareStatus && entry.status && (
                  <span>{mediaStatusLabel(entry.status, entry.type)}</span>
                )}
                {preview.configuration.shareRating &&
                  entry.rating !== undefined && (
                  <span>Rating {entry.rating}/10</span>
                )}
                {preview.configuration.shareFavorites && entry.favorite && (
                  <span className="public-profile-favorite">Favorite</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {filtered.length > shown && (
        <button
          type="button"
          onClick={() => setShown((current) => current + 24)}
        >
          Show more preview titles ({filtered.length - shown} remaining)
        </button>
      )}
      <p className="public-profile-image-note">
        Preview stays inside this Honne. Only supported artwork that can be
        safely republished is copied to the hub; Open Library, RAWG, and
        arbitrary or manual-host covers are not copied. Candidate covers can
        still fail to load, so the public site uses a title fallback when
        needed. Your private Library is unchanged, and no private avatar is
        reused.
      </p>
    </div>
  );
}
