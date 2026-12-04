import { ArrowUpRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { DirectoryPage } from "./DirectoryPage.tsx";
import { Link, parseRoute, useLocation } from "./navigation.tsx";
import { ProfilePage } from "./ProfilePage.tsx";
import { SharedListPage } from "./SharedListPage.tsx";

export function App() {
  const location = useLocation();
  const route = parseRoute(location);
  const main = useRef<HTMLElement>(null);
  const previousPath = useRef(location.pathname);
  useEffect(() => {
    if (previousPath.current !== location.pathname) {
      main.current?.focus({ preventScroll: true });
      globalThis.scrollTo({ top: 0, behavior: "instant" });
    }
    previousPath.current = location.pathname;
    if (route.kind === "not-found") document.title = "Page not found — Honne";
  }, [location.pathname, route.kind]);
  return (
    <div className="site-shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="site-header">
        <Link className="brand" href="/" aria-label="Honne community home">
          <span className="brand-japanese" lang="ja" aria-hidden="true">
            本音
          </span>
          <span className="brand-name">
            honne<span>community</span>
          </span>
        </Link>
        <nav aria-label="Main navigation">
          <Link
            className="header-explore"
            href="/"
            aria-current={route.kind === "directory" ? "page" : undefined}
          >
            Explore people<ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </nav>
      </header>
      <main id="main" className="site-main" ref={main} tabIndex={-1}>
        {route.kind === "directory"
          ? <DirectoryPage q={route.q} page={route.page} />
          : route.kind === "profile"
          ? <ProfilePage handle={route.handle} filters={route.filters} />
          : route.kind === "shared-list"
          ? (
            <SharedListPage
              key={`${route.slug}:${route.readKey}`}
              slug={route.slug}
              readKey={route.readKey}
              q={route.q}
              page={route.page}
            />
          )
          : (
            <section className="profile-unavailable">
              <p className="eyebrow">A wrong turn</p>
              <h1>Page not found</h1>
              <p>There is no collection at this address.</p>
              <Link className="button" href="/">Explore people</Link>
            </section>
          )}
      </main>
      <footer className="site-footer">
        <div className="footer-heading">
          <Link className="footer-brand" href="/">
            <span lang="ja">本音</span> Honne
          </Link>
          <p>Personal collections. Shared on your terms.</p>
        </div>
        <p className="footer-sharing">
          {route.kind === "shared-list"
            ? "Lists are shared independently of public profiles. No account or login is needed to read a shared list."
            : "Profiles are published from each person’s own Honne. No public account or login needed to explore."}
        </p>
        <p className="catalog-credits">
          Catalog metadata and artwork may be provided by{" "}
          <a href="https://anilist.co" rel="noreferrer">AniList</a>,{" "}
          <a href="https://kitsu.app" rel="noreferrer">Kitsu</a>,{" "}
          <a href="https://openlibrary.org" rel="noreferrer">Open Library</a>,
          and{" "}
          <a href="https://www.themoviedb.org" rel="noreferrer">TMDB</a>. This
          product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>
        <a
          className="tmdb-attribution"
          href="https://www.themoviedb.org"
          rel="noreferrer"
        >
          <img
            src="/tmdb.svg"
            alt="TMDB"
            width="108"
            height="14"
            loading="lazy"
          />
        </a>
      </footer>
    </div>
  );
}
