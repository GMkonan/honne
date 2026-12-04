import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  CirclePlus,
  Clapperboard,
  Clock3,
  Cog,
  Film,
  Gamepad2,
  Library,
  Link2,
  type LucideIcon,
  Menu,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Tv,
  X,
} from "lucide-react";
import { BackupSettingsCard } from "./components/BackupSettingsCard.tsx";
import { FavoritesPanel } from "./components/FavoritesPanel.tsx";
import { OverviewPage } from "./components/OverviewPage.tsx";
import { PersonalListDialogs } from "./components/PersonalListDialogs.tsx";
import { ListSharingDialog } from "./components/ListSharingDialog.tsx";
import { PersonalListsPage } from "./components/PersonalListsPage.tsx";
import { PersonalListTitles } from "./components/PersonalListTitles.tsx";
import {
  LibraryListFeedback,
  LibraryListHeading,
  PersonalListHeading,
} from "./components/LibraryListContext.tsx";
import { useLibraryLists } from "./useLibraryLists.ts";
import { orderedListItems } from "./personalListsModel.ts";
import {
  activityDescription,
  type ActivityEvent,
  relativeTime,
} from "./activityModel.ts";
import { LibraryAppearanceSettingsCard } from "./components/LibraryAppearanceSettingsCard.tsx";
import { ProfilePictureSettingsCard } from "./components/ProfilePictureSettingsCard.tsx";
import { StartPageSettingsCard } from "./components/StartPageSettingsCard.tsx";
import { PublicProfileSettingsCard } from "./components/PublicProfileSettingsCard.tsx";
import type { PublicProfileLibraryItem } from "./publicProfileModel.ts";
import {
  type AppView,
  pageHash,
  personalListHash,
  routeFromHash,
} from "./appNavigation.ts";
import { useStartPage } from "./useStartPage.ts";
import {
  type CatalogContributor,
  catalogCoverStyle,
  type CatalogDetailResponse,
  type CatalogRelation,
  type CatalogSeason,
  GlobalSearchBox,
  parseSearchQuery,
  type SearchCatalogResult,
  type SearchMediaCredit,
  type SearchScope,
} from "./components/GlobalSearchBox.tsx";
import { GlobalSearchPage } from "./components/GlobalSearchPage.tsx";
import {
  type ManagedMediaValues,
  ManageMediaModal,
} from "./components/ManageMediaModal.tsx";
import { MediaDetailPage } from "./components/MediaDetailPage.tsx";
import { ProviderAttribution } from "./components/ProviderAttribution.tsx";
import { MonthlyLogPage } from "./components/MonthlyLogPage.tsx";
import { LibrarySectionNav } from "./components/LibrarySectionNav.tsx";
import { LibraryMediaFilter } from "./components/LibraryMediaFilter.tsx";
import { LibraryCover } from "./components/LibraryCover.tsx";
import { LibraryHero, type PublicProfile } from "./components/LibraryHero.tsx";
import {
  formatPlaytime,
  mediaStatusLabel,
  mediaTracking,
  normalizePersonalPlatforms,
  optionalNumberInputValue,
  plannedRepeatLabel,
  playtimeHoursInputValue,
  playtimeMinutesFromHours,
  suggestedTrackingTotal,
  type TrackingMediaStatus,
  type TrackingMediaType,
} from "./mediaTracking.ts";

type MediaType = TrackingMediaType;
type MediaStatus = TrackingMediaStatus;

interface MediaInput {
  title: string;
  type: MediaType;
  status: MediaStatus;
  progress: number;
  total: number;
  rating: number;
  repeatCount: number;
  plannedRepeat: boolean;
  playtimeMinutes: number;
  playedOnPlatforms: string[];
  notes: string;
  coverUrl: string;
  provider: string;
  providerId: string;
  providerUrl: string;
  originalTitle: string;
  description: string;
  releaseYear: number;
  format: string;
  genres: string[];
  credits: SearchMediaCredit[];
  releaseStatus: string;
  startDate: string;
  endDate: string;
  durationMinutes: number;
  catalogTotal: number;
  communityRating: number;
  catalogPlatforms: string[];
}

interface Media extends MediaInput {
  id: number;
  providerListEntryId?: number;
  syncStatus?: "local_only" | "waiting_auth" | "pending" | "synced" | "error";
  syncError?: string;
  createdAt: string;
  updatedAt: string;
}

type LibrarySort = "recent" | "added" | "title" | "rating";
type LibraryStatusFilter = MediaStatus | "planned_repeat";
type DetailSelection =
  | { kind: "local"; mediaId: number }
  | { kind: "external"; result: DiscoveryResult };

interface GlobalDiscoveryResponse {
  results: DiscoveryResult[];
  unavailableTypes: MediaType[];
}

interface FavoritesResponse {
  mediaIds: number[];
}

interface AniListIntegrationStatus {
  configured: boolean;
  connected: boolean;
  username?: string;
  avatar?: string;
  expiresAt?: string;
  deleteOnLocalDelete: boolean;
  pending: number;
  errors: number;
}

type DiscoveryResult = SearchCatalogResult;

interface DiscoveryResponse {
  results: DiscoveryResult[];
  page: number;
  hasMore: boolean;
}

interface AniListImportEntry extends MediaInput {
  alreadyExists: boolean;
}

interface AniListImportPreview {
  username: string;
  avatar?: string;
  entries: AniListImportEntry[];
}

interface AniListImportResult {
  imported: number;
  reconciled?: number;
  skipped: number;
  items: Media[];
  reconciledItems?: Media[];
}

class RequestError extends Error {
  existingId?: number;
}

interface TypeOption {
  value: MediaType;
  label: string;
  jpLabel: string;
  icon: LucideIcon;
}

const typeOptions: TypeOption[] = [
  {
    value: "anime",
    label: "Anime",
    jpLabel: "アニメ",
    icon: Sparkles,
  },
  {
    value: "series",
    label: "Series",
    jpLabel: "ドラマ",
    icon: Tv,
  },
  {
    value: "movie",
    label: "Movies",
    jpLabel: "映画",
    icon: Film,
  },
  {
    value: "book",
    label: "Books",
    jpLabel: "本",
    icon: BookOpen,
  },
  {
    value: "manga",
    label: "Manga",
    jpLabel: "漫画",
    icon: Library,
  },
  {
    value: "light_novel",
    label: "Light novels",
    jpLabel: "ライトノベル",
    icon: Clapperboard,
  },
  {
    value: "game",
    label: "Games",
    jpLabel: "ゲーム",
    icon: Gamepad2,
  },
];

const statusOptions: { value: MediaStatus; label: string }[] = [
  { value: "planned", label: "Planned" },
  { value: "in_progress", label: "In progress" },
  { value: "completed", label: "Completed" },
  { value: "paused", label: "Paused" },
  { value: "dropped", label: "Dropped" },
];

const emptyForm: MediaInput = {
  title: "",
  type: "anime",
  status: "planned",
  progress: 0,
  total: 0,
  rating: 0,
  repeatCount: 0,
  plannedRepeat: false,
  playtimeMinutes: 0,
  playedOnPlatforms: [],
  notes: "",
  coverUrl: "",
  provider: "",
  providerId: "",
  providerUrl: "",
  originalTitle: "",
  description: "",
  releaseYear: 0,
  format: "",
  genres: [],
  credits: [],
  releaseStatus: "",
  startDate: "",
  endDate: "",
  durationMinutes: 0,
  catalogTotal: 0,
  communityRating: 0,
  catalogPlatforms: [],
};

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as {
      error?: string;
      existingId?: number;
    };
    const error = new RequestError(
      body.error || "Something went wrong. Please try again.",
    );
    error.existingId = body.existingId;
    throw error;
  }
  return (response.status === 204 ? null : await response.json()) as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Please try again.";
}

async function requestCatalogSearch(
  query: string,
  scope: SearchScope,
  signal: AbortSignal,
  types: MediaType[] = [],
): Promise<GlobalDiscoveryResponse> {
  if (scope === "all") {
    const params = new URLSearchParams({ q: query });
    if (types.length > 0) params.set("types", types.join(","));
    return await request<GlobalDiscoveryResponse>(
      `/api/discovery/global?${params}`,
      { signal },
    );
  }
  const params = new URLSearchParams({ type: scope, q: query, page: "1" });
  const response = await request<DiscoveryResponse>(
    `/api/discovery/search?${params}`,
    { signal },
  );
  return { results: response.results, unavailableTypes: [] };
}

function mergeCatalogResults(
  current: DiscoveryResult[],
  incoming: DiscoveryResult[],
): DiscoveryResult[] {
  const merged = [...current];
  const seen = new Set(
    current.map((result) => `${result.provider}\u0000${result.providerId}`),
  );
  for (const result of incoming) {
    const key = `${result.provider}\u0000${result.providerId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(result);
  }
  return merged;
}

function findExistingLibraryItem(
  result: DiscoveryResult,
  items: Media[],
): Media | undefined {
  if (result.provider && result.providerId) {
    const providerMatch = items.find((item) =>
      item.provider === result.provider && item.providerId === result.providerId
    );
    if (providerMatch) return providerMatch;
  }

  const resultTitles = [result.title, result.originalTitle]
    .filter((title): title is string => Boolean(title))
    .map((title) => title.trim().toLocaleLowerCase("en"));
  return items.find((item) =>
    item.type === result.type &&
    [item.title, item.originalTitle].some((title) =>
      resultTitles.includes((title || "").trim().toLocaleLowerCase("en"))
    )
  );
}

function hasExpandedMetadata(item: Media): boolean {
  return Boolean(
    item.format || item.releaseStatus || item.startDate || item.endDate ||
      item.durationMinutes || item.catalogTotal || item.communityRating ||
      item.genres?.length || item.credits?.length ||
      item.catalogPlatforms?.length,
  );
}

function mediaToInput(item: Media): MediaInput {
  return {
    title: item.title,
    type: item.type,
    status: item.status,
    progress: item.progress,
    total: item.total,
    rating: item.rating,
    repeatCount: item.repeatCount || 0,
    plannedRepeat: item.plannedRepeat || false,
    playtimeMinutes: item.playtimeMinutes || 0,
    playedOnPlatforms: Array.isArray(item.playedOnPlatforms)
      ? item.playedOnPlatforms
      : [],
    notes: item.notes,
    coverUrl: item.coverUrl,
    provider: item.provider,
    providerId: item.providerId,
    providerUrl: item.providerUrl,
    originalTitle: item.originalTitle,
    description: item.description,
    releaseYear: item.releaseYear,
    format: item.format || "",
    genres: Array.isArray(item.genres) ? item.genres : [],
    credits: Array.isArray(item.credits) ? item.credits : [],
    releaseStatus: item.releaseStatus || "",
    startDate: item.startDate || "",
    endDate: item.endDate || "",
    durationMinutes: item.durationMinutes || 0,
    catalogTotal: item.catalogTotal || 0,
    communityRating: item.communityRating || 0,
    catalogPlatforms: Array.isArray(item.catalogPlatforms)
      ? item.catalogPlatforms
      : [],
  };
}

interface SearchRoute {
  query: string;
  scope: SearchScope;
}

function searchFromHash(): SearchRoute {
  const hash = globalThis.location.hash;
  const scopedMatch = hash.match(/^#search\/([^/]+)\/(.+)$/);
  if (
    scopedMatch &&
    typeOptions.some((option) => option.value === scopedMatch[1])
  ) {
    try {
      return {
        query: decodeURIComponent(scopedMatch[2]),
        scope: scopedMatch[1] as MediaType,
      };
    } catch {
      return { query: "", scope: "all" };
    }
  }
  const match = hash.match(/^#search\/(.+)$/);
  if (!match) return { query: "", scope: "all" };
  try {
    return { query: decodeURIComponent(match[1]), scope: "all" };
  } catch {
    return { query: "", scope: "all" };
  }
}

function searchHash(query: string, scope: SearchScope): string {
  const encodedQuery = encodeURIComponent(query);
  return scope === "all"
    ? `#search/${encodedQuery}`
    : `#search/${scope}/${encodedQuery}`;
}

function safeHTTPURL(value?: string): string {
  if (!value) return "";
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : "";
  } catch {
    return "";
  }
}

function safeStoredText(
  value: unknown,
  maxLength = 10_000,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && Array.from(trimmed).length <= maxLength
    ? trimmed
    : undefined;
}

function safeStoredNumber(
  value: unknown,
  minimum: number,
  maximum: number,
): number | undefined {
  return typeof value === "number" && Number.isFinite(value) &&
      value >= minimum && value <= maximum
    ? value
    : undefined;
}

function safeStoredDate(value: unknown): string | undefined {
  const date = safeStoredText(value, 10);
  return date && /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u.test(date) ? date : undefined;
}

function sanitizeStoredResult(result: DiscoveryResult): DiscoveryResult {
  const genres = Array.isArray(result.genres)
    ? result.genres.map((genre) => safeStoredText(genre, 100)).filter(
      (genre): genre is string => Boolean(genre),
    ).slice(0, 12)
    : [];
  const credits = Array.isArray(result.credits)
    ? result.credits.filter((credit) =>
      Boolean(
        credit && safeStoredText(credit.name, 100) &&
          safeStoredText(credit.role, 100),
      )
    ).slice(0, 12).map((credit) => ({
      name: credit.name.trim(),
      role: credit.role.trim(),
    }))
    : [];
  const releaseStatus = safeStoredText(result.releaseStatus, 20);
  const allowedReleaseStatuses = [
    "announced",
    "upcoming",
    "releasing",
    "finished",
    "cancelled",
    "hiatus",
  ];
  return {
    provider: result.provider,
    providerId: result.providerId,
    providerUrl: safeStoredText(result.providerUrl) || "",
    type: result.type,
    title: safeStoredText(result.title, 200) || "Untitled",
    originalTitle: safeStoredText(result.originalTitle),
    description: safeStoredText(result.description),
    coverUrl: safeStoredText(result.coverUrl),
    releaseYear: safeStoredNumber(result.releaseYear, 0, 9999),
    total: safeStoredNumber(result.total, 0, Number.MAX_SAFE_INTEGER),
    subtitle: safeStoredText(result.subtitle, 100),
    format: safeStoredText(result.format, 50),
    genres,
    credits,
    releaseStatus:
      releaseStatus && allowedReleaseStatuses.includes(releaseStatus)
        ? releaseStatus
        : undefined,
    startDate: safeStoredDate(result.startDate),
    endDate: safeStoredDate(result.endDate),
    durationMinutes: safeStoredNumber(result.durationMinutes, 0, 10_080),
    catalogTotal: safeStoredNumber(
      result.catalogTotal,
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    communityRating: safeStoredNumber(result.communityRating, 0, 10),
    catalogPlatforms: Array.isArray(result.catalogPlatforms)
      ? result.catalogPlatforms.map((platform) => safeStoredText(platform, 100))
        .filter((platform): platform is string => Boolean(platform)).slice(
          0,
          12,
        )
      : [],
  };
}

function sanitizeTMDBItems(
  values: unknown,
  selected: DiscoveryResult,
  limit: number,
): DiscoveryResult[] {
  if (selected.provider !== "tmdb" || !Array.isArray(values)) return [];
  const items: DiscoveryResult[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || typeof value !== "object") continue;
    const candidate = value as DiscoveryResult;
    if (
      candidate.provider !== "tmdb" || candidate.type !== selected.type ||
      !/^[1-9]\d*$/u.test(candidate.providerId) ||
      candidate.providerId === selected.providerId ||
      !safeStoredText(candidate.title, 200) || seen.has(candidate.providerId)
    ) continue;
    seen.add(candidate.providerId);
    items.push(sanitizeStoredResult(candidate));
    if (items.length === limit) break;
  }
  return items;
}

function sanitizeTMDBSeasons(
  values: unknown,
  selected: DiscoveryResult,
): CatalogSeason[] {
  if (
    selected.provider !== "tmdb" || selected.type !== "series" ||
    !Array.isArray(values)
  ) return [];
  const seasons: CatalogSeason[] = [];
  const seen = new Set<number>();
  for (const value of values) {
    if (!value || typeof value !== "object") continue;
    const season = value as CatalogSeason;
    const number = safeStoredNumber(season.seasonNumber, 0, 10_000);
    const title = safeStoredText(season.title, 200);
    if (
      !/^[1-9]\d*$/u.test(season.providerId) ||
      number === undefined || !Number.isInteger(number) || !title ||
      seen.has(number)
    ) continue;
    seen.add(number);
    seasons.push({
      providerId: season.providerId,
      seasonNumber: number,
      title,
      description: safeStoredText(season.description),
      coverUrl: safeHTTPURL(season.coverUrl),
      startDate: safeStoredDate(season.startDate),
      episodeCount: safeStoredNumber(season.episodeCount, 0, 10_000),
      completed: season.completed === true,
    });
    if (seasons.length === 100) break;
  }
  return seasons;
}

function sanitizeCatalogContributors(
  values: unknown,
  selected: DiscoveryResult,
): CatalogContributor[] {
  if (
    !["tmdb", "rawg"].includes(selected.provider) || !Array.isArray(values)
  ) return [];
  const contributors: CatalogContributor[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || typeof value !== "object") continue;
    const contributor = value as CatalogContributor;
    const name = safeStoredText(contributor.name, 100);
    const role = safeStoredText(contributor.role, 100);
    const providerId = safeStoredText(contributor.providerId, 40);
    const validIdentity = contributor.provider === selected.provider &&
      /^[1-9]\d*$/u.test(providerId || "") &&
      (contributor.kind === "person" ||
        contributor.kind === "organization") &&
      (contributor.provider === "tmdb"
        ? contributor.relation === "director" ||
          contributor.relation === "production_company"
        : contributor.provider === "rawg" &&
          (contributor.relation === "developer" ||
            contributor.relation === "publisher"));
    if (!name || !role) continue;
    const key = validIdentity
      ? `${contributor.provider}:${contributor.relation}:${providerId}`
      : `${name.toLocaleLowerCase("en")}|${role.toLocaleLowerCase("en")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    contributors.push({
      name,
      role,
      imageUrl: safeHTTPURL(contributor.imageUrl) || undefined,
      provider: validIdentity ? contributor.provider : undefined,
      providerId: validIdentity ? providerId : undefined,
      kind: validIdentity ? contributor.kind : undefined,
      relation: validIdentity ? contributor.relation : undefined,
    });
    if (contributors.length === 12) break;
  }
  return contributors;
}

function sanitizeCatalogDetail(
  response: CatalogDetailResponse,
  selected: DiscoveryResult,
): CatalogDetailResponse {
  if (
    response.provider !== selected.provider ||
    response.type !== selected.type ||
    response.providerId !== selected.providerId
  ) throw new Error("The metadata provider returned a different title.");

  const result = sanitizeStoredResult(response);
  const seenTitles = new Set([result.title.toLocaleLowerCase("en")]);
  const alternativeTitles = Array.isArray(response.alternativeTitles)
    ? response.alternativeTitles.map((title) => safeStoredText(title, 200))
      .filter((title): title is string => {
        if (!title) return false;
        const key = title.toLocaleLowerCase("en");
        if (seenTitles.has(key)) return false;
        seenTitles.add(key);
        return true;
      }).slice(0, 12)
    : [];
  const allowedRelations = new Set([
    "sequel",
    "prequel",
    "source",
    "adaptation",
    "side story",
    "spin-off",
    "parent",
  ]);
  const seenRelations = new Set<string>();
  const relations: CatalogRelation[] = [];
  if (selected.provider === "anilist" && Array.isArray(response.relations)) {
    for (const relation of response.relations) {
      if (
        !relation || !allowedRelations.has(relation.relation) ||
        !relation.result || typeof relation.result !== "object"
      ) continue;
      const related = sanitizeStoredResult(relation.result);
      const key = `${related.provider}:${related.type}:${related.providerId}`;
      if (
        related.provider !== "anilist" ||
        !["anime", "manga", "light_novel"].includes(related.type) ||
        !/^[1-9]\d*$/u.test(related.providerId) || seenRelations.has(key)
      ) continue;
      seenRelations.add(key);
      relations.push({ relation: relation.relation, result: related });
      if (relations.length === 12) break;
    }
  }
  return {
    ...result,
    alternativeTitles,
    relations,
    seasons: sanitizeTMDBSeasons(response.seasons, selected),
    collection: selected.type === "movie"
      ? sanitizeTMDBItems(response.collection, selected, 24)
      : [],
    recommendations: sanitizeTMDBItems(
      response.recommendations,
      selected,
      8,
    ),
    contributors: sanitizeCatalogContributors(response.contributors, selected),
  };
}

function storedExternalDetail(): DetailSelection | null {
  const match = globalThis.location.hash.match(
    /^#catalog\/([^/]+)\/([^/]+)\/([^/]+)$/,
  );
  if (!match) return null;
  try {
    const provider = decodeURIComponent(match[1]);
    const type = decodeURIComponent(match[2]);
    const providerId = decodeURIComponent(match[3]);
    const storageKey = `honne:catalog:${provider}:${type}:${providerId}`;
    const result = JSON.parse(
      globalThis.sessionStorage.getItem(storageKey) || "null",
    ) as DiscoveryResult | null;
    if (
      result && result.provider === provider && result.type === type &&
      result.providerId === providerId && safeStoredText(result.title, 200) &&
      typeOptions.some((option) => option.value === result.type)
    ) {
      return { kind: "external", result: sanitizeStoredResult(result) };
    }
  } catch {
    // A missing or malformed session entry is handled by the not-found page.
  }
  return null;
}

function App() {
  const [view, setView] = useState<AppView>(routeFromHash);
  const [detail, setDetail] = useState<DetailSelection | null>(() => {
    const match = globalThis.location.hash.match(/^#media\/(\d+)$/);
    return match
      ? { kind: "local", mediaId: Number(match[1]) }
      : storedExternalDetail();
  });
  const [detailOrigin, setDetailOrigin] = useState<
    "overview" | "library" | "favorites" | "activity" | "search"
  >("library");
  const detailLibraryOrigin = useRef(personalListHash());
  const [globalQuery, setGlobalQuery] = useState(
    () => searchFromHash().query,
  );
  const [submittedQuery, setSubmittedQuery] = useState(
    () => searchFromHash().query,
  );
  const [globalSearchScope, setGlobalSearchScope] = useState<SearchScope>(
    () => searchFromHash().scope,
  );
  const [submittedSearchScope, setSubmittedSearchScope] = useState<SearchScope>(
    () => searchFromHash().scope,
  );
  const [globalResults, setGlobalResults] = useState<DiscoveryResult[]>([]);
  const [unavailableTypes, setUnavailableTypes] = useState<MediaType[]>([]);
  const [globalLoading, setGlobalLoading] = useState(false);
  const [globalError, setGlobalError] = useState("");
  const [partialRetryLoading, setPartialRetryLoading] = useState(false);
  const partialRetryController = useRef<AbortController | null>(null);
  const [searchGeneration, setSearchGeneration] = useState(0);
  const [suggestionQuery, setSuggestionQuery] = useState("");
  const [suggestionResults, setSuggestionResults] = useState<
    DiscoveryResult[]
  >([]);
  const [suggestionResultQuery, setSuggestionResultQuery] = useState("");
  const [suggestionResultScope, setSuggestionResultScope] = useState<
    SearchScope
  >("all");
  const [suggestionUnavailableTypes, setSuggestionUnavailableTypes] = useState<
    MediaType[]
  >([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState("");
  const [items, setItems] = useState<Media[]>([]);
  const [activities, setActivities] = useState<ActivityEvent[]>([]);
  const [monthlyLogActivities, setMonthlyLogActivities] = useState<
    ActivityEvent[]
  >([]);
  const [monthlyLogLoading, setMonthlyLogLoading] = useState(false);
  const [monthlyLogError, setMonthlyLogError] = useState("");
  const [monthlyLogGeneration, setMonthlyLogGeneration] = useState(0);
  const [loading, setLoading] = useState(true);
  const [activityLoading, setActivityLoading] = useState(true);
  const [libraryError, setLibraryError] = useState("");
  const [activityError, setActivityError] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [activeType, setActiveType] = useState<MediaType | "all">("all");
  const [activeStatus, setActiveStatus] = useState<
    LibraryStatusFilter | "all"
  >("all");
  const [sortBy, setSortBy] = useState<LibrarySort>("recent");
  const [listSortBy, setListSortBy] = useState<LibrarySort | "list">("list");
  const [listSharingOpen, setListSharingOpen] = useState(false);
  const libraryLists = useLibraryLists({
    active: view === "library" || view === "lists",
    librarySize: items.length,
  });
  useEffect(() => {
    setListSharingOpen(false);
  }, [view, libraryLists.listID]);
  const [modalItem, setModalItem] = useState<Media | null | undefined>(
    undefined,
  );
  const [managedItem, setManagedItem] = useState<Media | undefined>(undefined);
  const [metadataRefreshingId, setMetadataRefreshingId] = useState<
    number | undefined
  >(undefined);
  const [metadataRefreshError, setMetadataRefreshError] = useState<
    {
      id: number;
      message: string;
    } | null
  >(null);
  const metadataRefreshAttempted = useRef(new Set<number>());
  const [catalogContext, setCatalogContext] = useState<{
    identity: string;
    loading: boolean;
    error: string;
    detail?: CatalogDetailResponse;
  }>({ identity: "", loading: false, error: "" });
  const [catalogContextGeneration, setCatalogContextGeneration] = useState(0);
  const [draftItem, setDraftItem] = useState<MediaInput | undefined>(undefined);
  const [discoveryType, setDiscoveryType] = useState<
    MediaType | null | undefined
  >(undefined);
  const [menuOpen, setMenuOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [integrationOpen, setIntegrationOpen] = useState(false);
  const [anilistStatus, setAniListStatus] = useState<
    AniListIntegrationStatus | null
  >(null);
  const [profile, setProfile] = useState<PublicProfile>({
    name: "My Library",
    avatarUrl: "",
    catEnabled: false,
    bannerUrl: "",
  });
  const [favoriteMediaIds, setFavoriteMediaIds] = useState<number[]>([]);
  const [favoritesLoading, setFavoritesLoading] = useState(true);
  const [favoritesError, setFavoritesError] = useState("");
  const [favoritesGeneration, setFavoritesGeneration] = useState(0);
  const [profileLoading, setProfileLoading] = useState(true);

  useStartPage(view, setView, setError);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    const controller = new AbortController();
    void request<PublicProfile>("/api/profile", { signal: controller.signal })
      .then((publicProfile) => {
        if (active) {
          setProfile(publicProfile);
        }
      }).catch((caught: unknown) => {
        if (active) setError(`Library customization: ${errorMessage(caught)}`);
      }).finally(() => {
        if (active) setProfileLoading(false);
      });

    async function refresh(initial: boolean) {
      if (!active || refreshing || (!initial && document.hidden)) return;
      refreshing = true;
      try {
        const [library, integration, recentActivity] = await Promise.allSettled(
          [
            request<Media[]>("/api/media", { signal: controller.signal }),
            request<AniListIntegrationStatus>("/api/integrations/anilist", {
              signal: controller.signal,
            }),
            request<ActivityEvent[]>("/api/activity?limit=100", {
              signal: controller.signal,
            }),
          ],
        );
        if (active) {
          if (library.status === "fulfilled") {
            setItems(library.value);
            setLibraryError("");
          } else {
            setLibraryError(errorMessage(library.reason));
            if (initial) setError(errorMessage(library.reason));
          }
          if (integration.status === "fulfilled") {
            setAniListStatus(integration.value);
          } else if (initial) setError(errorMessage(integration.reason));
          if (recentActivity.status === "fulfilled") {
            setActivities(recentActivity.value);
            setActivityError("");
          } else setActivityError(errorMessage(recentActivity.reason));
        }
      } finally {
        refreshing = false;
        if (active && initial) {
          setLoading(false);
          setActivityLoading(false);
        }
      }
    }
    void refresh(true);
    const timer = setInterval(() => void refresh(false), 15_000);
    return () => {
      active = false;
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setFavoritesLoading(true);
    setFavoritesError("");
    request<FavoritesResponse>("/api/favorites", { signal: controller.signal })
      .then((favorites) => {
        if (!controller.signal.aborted) setFavoriteMediaIds(favorites.mediaIds);
      }).catch((caught: unknown) => {
        if (!controller.signal.aborted) setFavoritesError(errorMessage(caught));
      }).finally(() => {
        if (!controller.signal.aborted) setFavoritesLoading(false);
      });
    return () => controller.abort();
  }, [favoritesGeneration, view]);

  useEffect(() => {
    if (view !== "monthly_log") return;
    const controller = new AbortController();
    let active = true;
    setMonthlyLogLoading(true);
    setMonthlyLogError("");
    request<ActivityEvent[]>("/api/activity?limit=500", {
      signal: controller.signal,
    }).then((recent) => {
      if (active) setMonthlyLogActivities(recent);
    }).catch((caught: unknown) => {
      if (
        active &&
        !(caught instanceof DOMException && caught.name === "AbortError")
      ) setMonthlyLogError(errorMessage(caught));
    }).finally(() => {
      if (active) setMonthlyLogLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [view, monthlyLogGeneration]);

  const previousView = useRef(view);
  useEffect(() => {
    function syncRoute() {
      const nextView = routeFromHash();
      if (nextView === "detail") {
        const match = globalThis.location.hash.match(/^#media\/(\d+)$/);
        if (match) setDetail({ kind: "local", mediaId: Number(match[1]) });
        else setDetail(storedExternalDetail());
      }
      if (nextView === "search") {
        const route = searchFromHash();
        if (route.query) {
          setSubmittedQuery(route.query);
          setGlobalQuery(route.query);
          setSubmittedSearchScope(route.scope);
          setGlobalSearchScope(route.scope);
        }
      }
      setView(nextView);
      setMenuOpen(false);
      if (nextView !== "library" || previousView.current !== "library") {
        globalThis.scrollTo({ top: 0, behavior: "instant" });
      }
    }
    globalThis.addEventListener("hashchange", syncRoute);
    return () => globalThis.removeEventListener("hashchange", syncRoute);
  }, []);

  useEffect(() => {
    if (
      previousView.current !== view &&
      ["overview", "favorites", "library", "lists", "monthly_log", "activity"]
        .includes(
          view,
        )
    ) {
      document.querySelector<HTMLElement>("main")?.focus({
        preventScroll: true,
      });
    }
    previousView.current = view;
  }, [view]);

  useEffect(() => {
    if (detail?.kind !== "local") {
      setMetadataRefreshError(null);
      return;
    }
    const item = items.find((entry) => entry.id === detail.mediaId);
    if (
      !item?.provider || hasExpandedMetadata(item) ||
      metadataRefreshAttempted.current.has(item.id)
    ) return;
    void refreshMediaMetadata(item);
  }, [detail, items]);

  const detailSource =
    (managedItem?.type === "series" && managedItem.provider === "tmdb"
      ? managedItem
      : undefined) ||
    (view === "detail"
      ? detail?.kind === "local"
        ? items.find((item) => item.id === detail.mediaId)
        : detail?.result
      : undefined);
  const supportsCatalogContext = detailSource?.provider === "anilist" &&
      ["anime", "manga", "light_novel"].includes(detailSource.type) ||
    detailSource?.provider === "tmdb" &&
      ["movie", "series"].includes(detailSource.type) ||
    detailSource?.provider === "rawg" && detailSource.type === "game";
  const catalogContextIdentity = supportsCatalogContext && detailSource
    ? `${detailSource.provider}:${detailSource.type}:${detailSource.providerId}`
    : "";

  useEffect(() => {
    if (!catalogContextIdentity || !detailSource) {
      setCatalogContext({ identity: "", loading: false, error: "" });
      return;
    }
    const selected = detailSource;
    const controller = new AbortController();
    setCatalogContext((current) => ({
      identity: catalogContextIdentity,
      loading: true,
      error: "",
      detail: current.identity === catalogContextIdentity
        ? current.detail
        : undefined,
    }));
    const params = new URLSearchParams({
      provider: selected.provider,
      type: selected.type,
      id: selected.providerId,
    });
    request<CatalogDetailResponse>(`/api/discovery/detail?${params}`, {
      signal: controller.signal,
    }).then((response) => {
      const context = sanitizeCatalogDetail(response, selected);
      setCatalogContext((current) =>
        current.identity === catalogContextIdentity
          ? {
            identity: current.identity,
            loading: false,
            error: "",
            detail: context,
          }
          : current
      );
      if (detail?.kind === "external") {
        const enriched = sanitizeStoredResult({ ...selected, ...context });
        setDetail((current) =>
          current?.kind === "external" &&
            `${current.result.provider}:${current.result.type}:${current.result.providerId}` ===
              catalogContextIdentity
            ? { kind: "external", result: enriched }
            : current
        );
        try {
          globalThis.sessionStorage.setItem(
            `honne:catalog:${enriched.provider}:${enriched.type}:${enriched.providerId}`,
            JSON.stringify(enriched),
          );
        } catch {
          // The current view still works when private browsing blocks storage.
        }
      }
    }).catch((caught: unknown) => {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        return;
      }
      setCatalogContext((current) =>
        current.identity === catalogContextIdentity
          ? { ...current, loading: false, error: errorMessage(caught) }
          : current
      );
    });
    return () => controller.abort();
  }, [catalogContextIdentity, catalogContextGeneration]);

  useEffect(() => {
    const parsedSearch = parseSearchQuery(
      suggestionQuery,
      globalSearchScope,
    );
    const query = parsedSearch.query.trim();
    const scope = parsedSearch.scope;
    const queryLength = Array.from(query).length;
    setSuggestionResults([]);
    setSuggestionUnavailableTypes([]);
    setSuggestionsError("");
    const shouldSearchCatalog = queryLength >= 3 && scope !== "all";
    setSuggestionsLoading(shouldSearchCatalog);
    if (!shouldSearchCatalog) return;

    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => {
      requestCatalogSearch(query, scope, controller.signal).then(
        (response) => {
          if (!active) return;
          setSuggestionResults(response.results);
          setSuggestionResultQuery(query);
          setSuggestionResultScope(scope);
          setSuggestionUnavailableTypes(response.unavailableTypes);
        },
      ).catch((caught: unknown) => {
        if (
          !active ||
          (caught instanceof DOMException && caught.name === "AbortError")
        ) return;
        setSuggestionsError(errorMessage(caught));
      }).finally(() => {
        if (active) setSuggestionsLoading(false);
      });
    }, 350);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [suggestionQuery, globalSearchScope]);

  useEffect(() => {
    if (Array.from(submittedQuery.trim()).length < 2) return;
    partialRetryController.current?.abort();
    setPartialRetryLoading(false);
    const controller = new AbortController();
    let active = true;
    setGlobalLoading(true);
    setGlobalError("");
    setGlobalResults([]);
    setUnavailableTypes([]);
    requestCatalogSearch(
      submittedQuery.trim(),
      submittedSearchScope,
      controller.signal,
    ).then((response) => {
      if (!active) return;
      setGlobalResults(response.results);
      setUnavailableTypes(response.unavailableTypes);
    }).catch((caught: unknown) => {
      if (
        !active ||
        (caught instanceof DOMException && caught.name === "AbortError")
      ) return;
      setGlobalError(errorMessage(caught));
    }).finally(() => {
      if (active) setGlobalLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [submittedQuery, submittedSearchScope, searchGeneration]);

  function navigate(next: Exclude<AppView, "detail" | "start">) {
    const hash = pageHash(next);
    if (globalThis.location.hash === hash) {
      setView(next);
      globalThis.scrollTo({ top: 0, behavior: "smooth" });
    } else globalThis.location.hash = hash;
  }

  function rememberDetailOrigin() {
    if (view === "library") {
      detailLibraryOrigin.current = personalListHash(
        libraryLists.listID ?? undefined,
      );
      setDetailOrigin("library");
      return;
    }
    if (
      view === "overview" || view === "favorites" || view === "activity" ||
      view === "search"
    ) {
      setDetailOrigin(view);
    } else if (view !== "detail") setDetailOrigin("library");
  }

  function openLocalDetail(mediaId: number) {
    rememberDetailOrigin();
    setDetail({ kind: "local", mediaId });
    globalThis.location.hash = `#media/${mediaId}`;
  }

  function openExternalDetail(result: DiscoveryResult) {
    rememberDetailOrigin();
    setDetail({ kind: "external", result });
    try {
      const storageKey =
        `honne:catalog:${result.provider}:${result.type}:${result.providerId}`;
      globalThis.sessionStorage.setItem(storageKey, JSON.stringify(result));
    } catch {
      // The current view still works when private browsing blocks storage.
    }
    setView("detail");
    globalThis.location.hash = `#catalog/${
      encodeURIComponent(result.provider)
    }/${encodeURIComponent(result.type)}/${
      encodeURIComponent(result.providerId)
    }`;
    globalThis.scrollTo({ top: 0, behavior: "smooth" });
  }

  function changeGlobalQuery(query: string) {
    setGlobalQuery(query);
    const parsedSearch = parseSearchQuery(query, globalSearchScope);
    if (parsedSearch.operator) setGlobalSearchScope(parsedSearch.scope);
  }

  function changeGlobalSearchScope(scope: SearchScope) {
    const parsedSearch = parseSearchQuery(globalQuery, globalSearchScope);
    if (parsedSearch.operator) setGlobalQuery(parsedSearch.query);
    setGlobalSearchScope(scope);
  }

  function submitGlobalSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedSearch = parseSearchQuery(globalQuery, globalSearchScope);
    const query = parsedSearch.query.trim();
    const scope = parsedSearch.scope;
    if (Array.from(query).length < 2) return;
    setGlobalQuery(query);
    setGlobalSearchScope(scope);
    setSubmittedQuery(query);
    setSubmittedSearchScope(scope);
    setSearchGeneration((current) => current + 1);
    setSuggestionQuery("");
    setMenuOpen(false);
    const hash = searchHash(query, scope);
    if (globalThis.location.hash === hash) setView("search");
    else globalThis.location.hash = hash;
  }

  async function retryUnavailableCatalogs() {
    if (submittedSearchScope !== "all" || unavailableTypes.length === 0) {
      setSearchGeneration((current) => current + 1);
      return;
    }
    partialRetryController.current?.abort();
    const controller = new AbortController();
    partialRetryController.current = controller;
    const retriedTypes = [...unavailableTypes];
    setPartialRetryLoading(true);
    setGlobalError("");
    try {
      const response = await requestCatalogSearch(
        submittedQuery.trim(),
        "all",
        controller.signal,
        retriedTypes,
      );
      if (controller.signal.aborted) return;
      setGlobalResults((current) =>
        mergeCatalogResults(current, response.results)
      );
      setUnavailableTypes(response.unavailableTypes);
    } catch (caught: unknown) {
      if (
        !(caught instanceof DOMException && caught.name === "AbortError")
      ) setGlobalError(errorMessage(caught));
    } finally {
      if (partialRetryController.current === controller) {
        partialRetryController.current = null;
        setPartialRetryLoading(false);
      }
    }
  }

  function leaveDetail() {
    if (detailOrigin === "library") {
      globalThis.location.hash = detailLibraryOrigin.current;
      return;
    }
    if (detailOrigin === "search" && submittedQuery) {
      globalThis.location.hash = searchHash(
        submittedQuery,
        submittedSearchScope,
      );
      return;
    }
    navigate(detailOrigin);
  }

  async function refreshAniListStatus() {
    const status = await request<AniListIntegrationStatus>(
      "/api/integrations/anilist",
    );
    setAniListStatus(status);
  }

  async function refreshActivity() {
    const recent = await request<ActivityEvent[]>("/api/activity?limit=100");
    setActivities(recent);
  }

  async function refreshProfile() {
    const publicProfile = await request<PublicProfile>("/api/profile");
    setProfile(publicProfile);
  }

  async function uploadLibraryBanner(file: File, signal: AbortSignal) {
    await request<{ revision: string }>("/api/profile/banner", {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
      signal,
    });
    await refreshProfile();
  }

  async function resetLibraryBanner(signal: AbortSignal) {
    await request<null>("/api/profile/banner", { method: "DELETE", signal });
    await refreshProfile();
  }

  async function uploadProfilePicture(file: File, signal: AbortSignal) {
    await request<{ revision: string }>("/api/profile/avatar", {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
      signal,
    });
    await refreshProfile();
  }

  async function resetProfilePicture(signal: AbortSignal) {
    await request<null>("/api/profile/avatar", { method: "DELETE", signal });
    await refreshProfile();
  }

  async function saveFavorites(mediaIds: number[], signal: AbortSignal) {
    const response = await request<FavoritesResponse>("/api/favorites", {
      method: "PUT",
      body: JSON.stringify({ mediaIds }),
      signal,
    });
    if (!signal.aborted) setFavoriteMediaIds(response.mediaIds);
  }

  async function refreshAfterBackupRestore() {
    const [library, integration, recentActivity, publicProfile, favorites] =
      await Promise.all([
        request<Media[]>("/api/media"),
        request<AniListIntegrationStatus>("/api/integrations/anilist"),
        request<ActivityEvent[]>("/api/activity?limit=100"),
        request<PublicProfile>("/api/profile"),
        request<FavoritesResponse>("/api/favorites"),
      ]);
    setItems(library);
    setAniListStatus(integration);
    setActivities(recentActivity);
    setProfile(publicProfile);
    setFavoriteMediaIds(favorites.mediaIds);
    setMonthlyLogGeneration((current) => current + 1);
  }

  const inList = view === "library" && libraryLists.listID !== null;
  const collectionItems = inList
    ? libraryLists.selected
      ? orderedListItems(libraryLists.selected, items)
      : []
    : items;
  const activeSort = inList ? listSortBy : sortBy;
  const filtered = collectionItems.filter((item) => {
    const matchesSearch = item.title.toLocaleLowerCase("en").includes(
      search.toLocaleLowerCase("en"),
    );
    return matchesSearch &&
      (inList || activeType === "all" || item.type === activeType) &&
      (inList || activeStatus === "all" ||
        (activeStatus === "planned_repeat"
          ? item.plannedRepeat
          : item.status === activeStatus));
  }).sort((a, b) => {
    if (activeSort === "list") return 0;
    if (activeSort === "title") return a.title.localeCompare(b.title);
    if (activeSort === "rating") {
      return b.rating - a.rating || a.title.localeCompare(b.title);
    }
    if (activeSort === "added") {
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    }
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });

  const favoriteItems = favoriteMediaIds.flatMap((id) => {
    const item = items.find((entry) => entry.id === id);
    return item ? [item] : [];
  });
  const inProgress =
    items.filter((item) => item.status === "in_progress").length;
  const statusScope = activeType === "all"
    ? collectionItems
    : collectionItems.filter((item) => item.type === activeType);
  const catalogSearchResults = globalResults;
  const activeSuggestionSearch = parseSearchQuery(
    globalQuery,
    globalSearchScope,
  );
  const suggestionsAreCurrent =
    suggestionResultQuery === activeSuggestionSearch.query.trim() &&
    suggestionResultScope === activeSuggestionSearch.scope;
  const catalogSuggestionResults = suggestionsAreCurrent
    ? suggestionResults
    : [];
  const detailUsesRawg = detail?.kind === "external"
    ? detail.result.provider === "rawg"
    : detail?.kind === "local"
    ? items.find((item) => item.id === detail.mediaId)?.provider === "rawg"
    : false;
  const pageUsesRawg =
    catalogSuggestionResults.some((result) => result.provider === "rawg") ||
    (view === "lists" && items.some((item) => item.provider === "rawg")) ||
    ((view === "overview" || view === "library" || view === "favorites") &&
      [...filtered, ...favoriteItems].some((item) =>
        item.provider === "rawg"
      )) ||
    (view === "search" &&
      catalogSearchResults.some((result) => result.provider === "rawg")) ||
    (view === "detail" && detailUsesRawg) ||
    ((view === "overview" || view === "favorites" || view === "activity" ||
      view === "monthly_log") &&
      (view === "monthly_log" ? monthlyLogActivities : activities).some((
        activity,
      ) =>
        activity.mediaType === "game" ||
        items.find((item) => item.id === activity.mediaId)?.provider === "rawg"
      ));

  async function saveItem(values: MediaInput) {
    let saved: Media;
    try {
      saved = modalItem?.id
        ? await request<Media>(`/api/media/${modalItem.id}`, {
          method: "PATCH",
          body: JSON.stringify(values),
        })
        : await request<Media>("/api/media", {
          method: "POST",
          body: JSON.stringify(values),
        });
    } catch (caught: unknown) {
      if (caught instanceof RequestError && caught.existingId) {
        const existing = items.find((item) => item.id === caught.existingId);
        if (existing) {
          setDraftItem(undefined);
          setModalItem(undefined);
          setManagedItem(existing);
          return;
        }
      }
      throw caught;
    }
    setItems((current) =>
      modalItem?.id
        ? current.map((item) => item.id === saved.id ? saved : item)
        : [saved, ...current]
    );
    void refreshAniListStatus().catch(() => {});
    void refreshActivity().catch(() => {});
    if (!modalItem?.id && detail?.kind === "external") {
      setDetail({ kind: "local", mediaId: saved.id });
      globalThis.location.hash = `#media/${saved.id}`;
    }
    setModalItem(undefined);
    setDraftItem(undefined);
  }

  async function refreshMediaMetadata(item: Media) {
    metadataRefreshAttempted.current.add(item.id);
    setMetadataRefreshingId(item.id);
    setMetadataRefreshError(null);
    try {
      const refreshed = await request<Media>(
        `/api/media/${item.id}/refresh-metadata`,
        { method: "POST" },
      );
      setItems((current) =>
        current.map((entry) => entry.id === refreshed.id ? refreshed : entry)
      );
    } catch (caught: unknown) {
      setMetadataRefreshError({ id: item.id, message: errorMessage(caught) });
    } finally {
      setMetadataRefreshingId((current) =>
        current === item.id ? undefined : current
      );
    }
  }

  async function saveManagedItem(
    item: Media,
    values: ManagedMediaValues,
  ) {
    const saved = await request<Media>(`/api/media/${item.id}`, {
      method: "PATCH",
      body: JSON.stringify({ ...mediaToInput(item), ...values }),
    });
    setItems((current) =>
      current.map((entry) => entry.id === saved.id ? saved : entry)
    );
    void refreshAniListStatus().catch(() => {});
    void refreshActivity().catch(() => {});
    setManagedItem(undefined);
  }

  function reviewDiscovery(result: DiscoveryResult) {
    setDraftItem({
      ...emptyForm,
      title: result.title,
      type: result.type,
      total: mediaTracking(result.type).tracksProgress ? result.total || 0 : 0,
      coverUrl: result.coverUrl || "",
      provider: result.provider,
      providerId: result.providerId,
      providerUrl: result.providerUrl,
      originalTitle: result.originalTitle || "",
      description: result.description || "",
      releaseYear: result.releaseYear || 0,
      format: result.format || "",
      genres: Array.isArray(result.genres) ? result.genres : [],
      credits: Array.isArray(result.credits) ? result.credits : [],
      releaseStatus: result.releaseStatus || "",
      startDate: result.startDate || "",
      endDate: result.endDate || "",
      durationMinutes: result.durationMinutes || 0,
      catalogTotal: result.catalogTotal || result.total || 0,
      communityRating: result.communityRating || 0,
      catalogPlatforms: Array.isArray(result.catalogPlatforms)
        ? result.catalogPlatforms
        : [],
    });
    setDiscoveryType(undefined);
    setModalItem(null);
  }

  function openManualEntry(type?: MediaType) {
    setDiscoveryType(undefined);
    setDraftItem(type ? { ...emptyForm, type } : undefined);
    setModalItem(null);
  }

  async function importAniList(
    username: string,
    types: MediaType[],
    statuses: MediaStatus[],
  ) {
    const result = await request<AniListImportResult>("/api/import/anilist", {
      method: "POST",
      body: JSON.stringify({ username, types, statuses }),
    });
    const reconciled = new Map(
      (result.reconciledItems || []).map((item) => [item.id, item]),
    );
    setItems((current) => [
      ...result.items,
      ...current.map((item) => reconciled.get(item.id) || item),
    ]);
    void refreshAniListStatus().catch(() => {});
    void refreshActivity().catch(() => {});
    setImportOpen(false);
    return result;
  }

  async function deleteItem(
    item: Media,
    propagateFailure = false,
  ): Promise<boolean> {
    const hasRemoteSync = !!item.providerListEntryId ||
      ["waiting_auth", "pending", "synced", "error"].includes(
        item.syncStatus || "",
      );
    const removesFromAniList = item.provider === "anilist" && hasRemoteSync &&
      anilistStatus?.configured && anilistStatus.deleteOnLocalDelete;
    const message = removesFromAniList
      ? `Remove “${item.title}” from Honne and your AniList list?`
      : `Remove “${item.title}” from your collection?`;
    if (!globalThis.confirm(message)) return false;
    try {
      await request<null>(`/api/media/${item.id}`, { method: "DELETE" });
      setItems((current) => current.filter(({ id }) => id !== item.id));
      setFavoriteMediaIds((current) => current.filter((id) => id !== item.id));
      void refreshAniListStatus().catch(() => {});
      void refreshActivity().catch(() => {});
      return true;
    } catch (caught: unknown) {
      setError(errorMessage(caught));
      if (propagateFailure) throw caught;
      return false;
    }
  }

  const collectionFilters = (
    <>
      <LibraryMediaFilter
        items={collectionItems}
        options={typeOptions}
        activeType={activeType}
        onChange={setActiveType}
      />
      <aside className="library-panel" aria-label="Status filters">
        <div className="panel-title">
          <span>Status</span>
          <strong>{statusScope.length}</strong>
        </div>
        <div className="status-list">
          <button
            type="button"
            aria-pressed={activeStatus === "all"}
            className={`all ${activeStatus === "all" ? "active" : ""}`}
            onClick={() => setActiveStatus("all")}
          >
            <span>All titles</span>
            <strong>{statusScope.length}</strong>
          </button>
          {statusOptions.map((status) => (
            <button
              type="button"
              aria-pressed={activeStatus === status.value}
              className={`${status.value} ${
                activeStatus === status.value ? "active" : ""
              }`}
              onClick={() => setActiveStatus(status.value)}
              key={status.value}
            >
              <span>{mediaStatusLabel(status.value, activeType)}</span>
              <strong>
                {statusScope.filter((item) => item.status === status.value)
                  .length}
              </strong>
            </button>
          ))}
          <button
            type="button"
            aria-pressed={activeStatus === "planned_repeat"}
            className={`planned-repeat ${
              activeStatus === "planned_repeat" ? "active" : ""
            }`}
            onClick={() => setActiveStatus("planned_repeat")}
          >
            <span>{plannedRepeatLabel(activeType)}</span>
            <strong>
              {statusScope.filter((item) => item.plannedRepeat).length}
            </strong>
          </button>
        </div>
      </aside>
    </>
  );

  return (
    <div className="app-shell">
      <header className="topbar" id="top">
        <div className="topbar-inner">
          <a className="brand" href="#library" aria-label="Honne, library">
            <span className="brand-glyph">本音</span>
            <span>honne</span>
          </a>
          <nav
            className={menuOpen ? "main-nav open" : "main-nav"}
            aria-label="Primary navigation"
          >
            <a
              className={view === "overview" || view === "library" ||
                  view === "lists" ||
                  view === "favorites" ||
                  view === "monthly_log"
                ? "active"
                : ""}
              href="#library"
              aria-current={view === "overview" || view === "library" ||
                  view === "lists" ||
                  view === "favorites" ||
                  view === "monthly_log"
                ? "page"
                : undefined}
              onClick={() => setMenuOpen(false)}
            >
              Library
            </a>
            <a
              className={view === "activity" ? "active" : ""}
              href="#activity"
              aria-current={view === "activity" ? "page" : undefined}
              onClick={() => setMenuOpen(false)}
            >
              Activity
            </a>
            <a
              className={view === "settings" ? "active" : ""}
              href="#settings"
              aria-current={view === "settings" ? "page" : undefined}
              onClick={() => setMenuOpen(false)}
            >
              Settings
              {!!anilistStatus?.pending && (
                <span className="nav-count">{anilistStatus.pending}</span>
              )}
            </a>
            <GlobalSearchBox
              id="mobile-global-search"
              className="mobile-global-search"
              label="Search Honne from menu"
              placeholder="Search Honne"
              query={globalQuery}
              scope={globalSearchScope}
              scopeLabel="Search media type from menu"
              catalogResults={catalogSuggestionResults}
              unavailableCatalogs={suggestionsAreCurrent
                ? suggestionUnavailableTypes.length
                : 0}
              catalogLoading={suggestionsLoading}
              catalogError={suggestionsError}
              onQueryChange={changeGlobalQuery}
              onScopeChange={changeGlobalSearchScope}
              onActivate={setSuggestionQuery}
              onDeactivate={() => setSuggestionQuery("")}
              onSubmit={submitGlobalSearch}
              onOpenCatalog={(result) => {
                setMenuOpen(false);
                setSuggestionQuery("");
                openExternalDetail(result);
              }}
            />
          </nav>
          <GlobalSearchBox
            id="desktop-global-search"
            className="nav-search"
            label="Search Honne"
            placeholder="Search Honne"
            query={globalQuery}
            scope={globalSearchScope}
            scopeLabel="Search media type"
            catalogResults={catalogSuggestionResults}
            unavailableCatalogs={suggestionsAreCurrent
              ? suggestionUnavailableTypes.length
              : 0}
            catalogLoading={suggestionsLoading}
            catalogError={suggestionsError}
            onQueryChange={changeGlobalQuery}
            onScopeChange={changeGlobalSearchScope}
            onActivate={setSuggestionQuery}
            onDeactivate={() => setSuggestionQuery("")}
            onSubmit={submitGlobalSearch}
            onOpenCatalog={(result) => {
              setSuggestionQuery("");
              openExternalDetail(result);
            }}
          />
          <button
            type="button"
            className="menu-button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label="Toggle menu"
          >
            {menuOpen ? <X /> : <Menu />}
          </button>
        </div>
      </header>

      {view === "start" && (
        <main
          className="page-container standalone-page"
          aria-label="Opening Honne"
        >
          <p role="status">Loading start page…</p>
        </main>
      )}

      {(view === "overview" || (view === "library" && !inList) ||
        view === "favorites" ||
        view === "monthly_log") && (
        <LibraryHero
          profile={profile}
          profileLoading={profileLoading}
          collectionLoading={loading}
          totalTitles={items.length}
          inProgress={inProgress}
        />
      )}

      {(view === "overview" || view === "favorites") && (
        <OverviewPage
          items={items}
          activities={activities}
          loading={loading}
          activityLoading={activityLoading}
          error={libraryError}
          activityError={activityError}
          notice={error}
          onOpen={openLocalDetail}
          favorites={
            <FavoritesPanel
              items={items}
              favoriteMediaIds={favoriteMediaIds}
              loading={loading || favoritesLoading}
              error={favoritesError}
              onRetry={() => setFavoritesGeneration((current) => current + 1)}
              onSave={saveFavorites}
              onOpen={openLocalDetail}
            />
          }
        />
      )}

      {view === "lists" && (
        <PersonalListsPage
          controller={libraryLists}
          items={items}
          libraryLoading={loading}
          libraryError={libraryError}
        />
      )}

      {view === "library" && (
        <>
          <main
            className={`page-container content${
              inList ? " personal-list-view" : ""
            }`}
            id="filters"
            tabIndex={-1}
          >
            <LibrarySectionNav active={inList ? "lists" : "library"} />
            {inList && (
              <PersonalListHeading
                controller={libraryLists}
                libraryUnavailable={loading || !!libraryError}
                onShare={() => setListSharingOpen(true)}
              />
            )}
            <div className="library-layout" id="collection">
              {!inList && (
                <div className="library-sidebar">
                  {collectionFilters}
                </div>
              )}
              <section className="library-main">
                <div className="library-collection-tools">
                  <div
                    className="library-search-row"
                    role="search"
                    aria-label={inList ? "List titles" : "Library collection"}
                  >
                    <label className="library-search">
                      <Search size={18} aria-hidden="true" />
                      <input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={inList
                          ? "Search this list…"
                          : "Search your library..."}
                        aria-label={inList
                          ? "Search this list"
                          : "Search your library"}
                      />
                    </label>
                  </div>
                  <div className="library-toolbar library-list-toolbar">
                    <LibraryListHeading
                      controller={libraryLists}
                      count={filtered.length}
                    />
                    <div className="collection-controls">
                      <label className="toolbar-sort">
                        <span>Sort</span>
                        <span className="toolbar-select-control">
                          <select
                            value={activeSort}
                            onChange={(event) => {
                              const value = event.target.value;
                              if (inList && value === "list") {
                                setListSortBy(value);
                              } else if (
                                value === "recent" || value === "added" ||
                                value === "title" || value === "rating"
                              ) {
                                if (inList) setListSortBy(value);
                                else setSortBy(value);
                              }
                            }}
                          >
                            {inList && <option value="list">List order</option>}
                            <option value="recent">Recently updated</option>
                            <option value="added">Recently added</option>
                            <option value="title">Title A–Z</option>
                            <option value="rating">Highest rated</option>
                          </select>
                          <ChevronDown size={15} aria-hidden="true" />
                        </span>
                      </label>
                      {!inList && (
                        <button
                          type="button"
                          className="clear-filters"
                          disabled={activeType === "all" &&
                            activeStatus === "all" && !search}
                          onClick={() => {
                            setActiveType("all");
                            setActiveStatus("all");
                            setSearch("");
                          }}
                          title="Clear media type, status, and search filters"
                        >
                          <RotateCcw size={13} /> Clear filters
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <LibraryListFeedback
                  controller={libraryLists}
                  libraryError={libraryError}
                />
                {error && (
                  <div className="error-banner">
                    <span>{error}</span>
                    <button
                      type="button"
                      onClick={() => setError("")}
                      aria-label="Dismiss error"
                    >
                      <X size={16} />
                    </button>
                  </div>
                )}
                {libraryLists.blocked || (libraryError && items.length === 0)
                  ? null
                  : loading
                  ? (
                    <div className="empty-state">
                      <span className="empty-code">LOADING LIBRARY</span>
                      <p>Opening your collection...</p>
                    </div>
                  )
                  : filtered.length === 0
                  ? (
                    <div className="empty-state">
                      <span className="empty-jp">空</span>
                      <h3>
                        {libraryLists.selected && collectionItems.length === 0
                          ? "This list is empty."
                          : items.length
                          ? "Nothing matches this view."
                          : "Your library is empty."}
                      </h3>
                      <p>
                        {libraryLists.selected && collectionItems.length === 0
                          ? "Choose titles already in your Library."
                          : inList
                          ? "Try searching for another title."
                          : items.length
                          ? "Clear a filter or search for another title."
                          : "Browse metadata providers or add your first title manually."}
                      </p>
                      <button
                        type="button"
                        className="primary-button"
                        onClick={() =>
                          libraryLists.selected
                            ? libraryLists.openEditor(
                              libraryLists.selected,
                              "titles",
                            )
                            : setDiscoveryType(null)}
                      >
                        <CirclePlus size={17} />
                        {libraryLists.selected
                          ? "Add titles"
                          : items.length
                          ? "Add another title"
                          : "Add your first title"}
                      </button>
                    </div>
                  )
                  : inList
                  ? (
                    <PersonalListTitles
                      items={filtered}
                      onOpen={(item) => openLocalDetail(item.id)}
                      onEdit={setManagedItem}
                    />
                  )
                  : (
                    <div className="media-grid">
                      {filtered.map((item, index) => (
                        <MediaCard
                          item={item}
                          priority={index === 0}
                          onOpen={() => openLocalDetail(item.id)}
                          onEdit={() => setManagedItem(item)}
                          key={item.id}
                        />
                      ))}
                    </div>
                  )}
              </section>
            </div>
          </main>
        </>
      )}

      {(view === "library" || view === "lists") && (
        <PersonalListDialogs
          controller={libraryLists}
          items={items}
          libraryUnavailable={loading || !!libraryError}
        />
      )}

      {inList && listSharingOpen && libraryLists.selected && (
        <ListSharingDialog
          key={libraryLists.selected.id}
          list={libraryLists.selected}
          onClose={() => setListSharingOpen(false)}
        />
      )}

      {view === "activity" && (
        <ActivityPage
          activities={activities}
          loading={activityLoading}
          items={items}
          onOpen={openLocalDetail}
        />
      )}

      {view === "monthly_log" && (
        <MonthlyLogPage
          media={items}
          activities={monthlyLogActivities}
          profileName={profile.name}
          loading={loading || monthlyLogLoading}
          error={monthlyLogError}
          onRetry={() => setMonthlyLogGeneration((current) => current + 1)}
        />
      )}

      {view === "settings" && (
        <SettingsPage
          status={anilistStatus}
          profile={profile}
          media={items}
          onManageAniList={() => setIntegrationOpen(true)}
          onImportAniList={() => setImportOpen(true)}
          onUploadBanner={uploadLibraryBanner}
          onResetBanner={resetLibraryBanner}
          onUploadProfilePicture={uploadProfilePicture}
          onResetProfilePicture={resetProfilePicture}
          onBackupRestored={refreshAfterBackupRestore}
        />
      )}

      {view === "search" && (
        <GlobalSearchPage
          query={submittedQuery}
          input={globalQuery}
          scope={submittedSearchScope}
          inputScope={globalSearchScope}
          catalogResults={catalogSearchResults}
          unavailableTypes={unavailableTypes}
          loading={globalLoading}
          retryingUnavailable={partialRetryLoading}
          error={globalError}
          onInput={changeGlobalQuery}
          onScopeChange={changeGlobalSearchScope}
          onSubmit={submitGlobalSearch}
          onBack={() => navigate("library")}
          onRetry={() => void retryUnavailableCatalogs()}
          onOpenCatalog={openExternalDetail}
          onAddManually={() =>
            openManualEntry(
              submittedSearchScope === "all" ? undefined : submittedSearchScope,
            )}
        />
      )}

      {view === "detail" && (
        <MediaDetailPage
          selection={detail}
          loading={loading}
          media={detail?.kind === "local"
            ? items.find((item) => item.id === detail.mediaId)
            : undefined}
          existing={detail?.kind === "external"
            ? findExistingLibraryItem(detail.result, items)
            : undefined}
          metadataRefreshing={detail?.kind === "local" &&
            metadataRefreshingId === detail.mediaId}
          metadataError={detail?.kind === "local" &&
              metadataRefreshError?.id === detail.mediaId
            ? metadataRefreshError.message
            : ""}
          alternativeTitles={catalogContext.identity ===
              catalogContextIdentity
            ? catalogContext.detail?.alternativeTitles || []
            : []}
          catalogCredits={catalogContext.identity === catalogContextIdentity
            ? catalogContext.detail?.credits || []
            : []}
          catalogContributors={catalogContext.identity ===
              catalogContextIdentity
            ? catalogContext.detail?.contributors || []
            : []}
          relations={catalogContext.identity === catalogContextIdentity
            ? (catalogContext.detail?.relations || []).map((relation) => ({
              ...relation,
              existing: findExistingLibraryItem(relation.result, items),
            }))
            : []}
          seasons={catalogContext.identity === catalogContextIdentity
            ? catalogContext.detail?.seasons || []
            : []}
          collection={catalogContext.identity === catalogContextIdentity
            ? (catalogContext.detail?.collection || []).map((result) => ({
              result,
              existing: findExistingLibraryItem(result, items),
            }))
            : []}
          recommendations={catalogContext.identity === catalogContextIdentity
            ? (catalogContext.detail?.recommendations || []).map((result) => ({
              result,
              existing: findExistingLibraryItem(result, items),
            }))
            : []}
          libraryItems={items}
          catalogContextLoading={Boolean(catalogContextIdentity) &&
            (catalogContext.identity !== catalogContextIdentity ||
              catalogContext.loading)}
          catalogContextError={catalogContext.identity ===
              catalogContextIdentity
            ? catalogContext.error
            : ""}
          onBack={leaveDetail}
          onAdd={reviewDiscovery}
          onRefreshMetadata={refreshMediaMetadata}
          onRetryCatalogContext={() =>
            setCatalogContextGeneration((current) => current + 1)}
          onOpenCatalog={openExternalDetail}
          onManage={(item) => setManagedItem(item)}
        />
      )}

      {pageUsesRawg && (
        <aside
          className="page-container page-provider-credit"
          aria-label="Data attribution"
        >
          <ProviderAttribution />
        </aside>
      )}
      {integrationOpen && (
        <AniListIntegrationModal
          status={anilistStatus}
          onClose={() => setIntegrationOpen(false)}
          onRefresh={refreshAniListStatus}
        />
      )}
      {importOpen && (
        <AniListImportModal
          integration={anilistStatus}
          onClose={() => setImportOpen(false)}
          onImport={importAniList}
        />
      )}
      {discoveryType !== undefined && (
        <DiscoveryModal
          initialType={discoveryType}
          onClose={() => setDiscoveryType(undefined)}
          onSelect={(result) => {
            if (result.provider === "rawg") {
              setDiscoveryType(undefined);
              openExternalDetail(result);
            } else reviewDiscovery(result);
          }}
          onManual={openManualEntry}
        />
      )}
      {managedItem && (
        <ManageMediaModal
          key={managedItem.id}
          item={managedItem}
          seasons={catalogContext.identity === catalogContextIdentity
            ? catalogContext.detail?.seasons || []
            : []}
          onClose={() => setManagedItem(undefined)}
          onEditDetails={() => {
            setModalItem(managedItem);
            setManagedItem(undefined);
          }}
          onSave={(values) => saveManagedItem(managedItem, values)}
          onDelete={async () => {
            const leaveLocalDetail = detail?.kind === "local" &&
              detail.mediaId === managedItem.id;
            const deleted = await deleteItem(managedItem, true);
            if (deleted) {
              setManagedItem(undefined);
              if (leaveLocalDetail) navigate("library");
            }
            return deleted;
          }}
        />
      )}
      {modalItem !== undefined && (
        <MediaModal
          key={modalItem?.id || draftItem?.providerId || "manual"}
          item={modalItem}
          initial={draftItem}
          onClose={() => {
            setModalItem(undefined);
            setDraftItem(undefined);
          }}
          onSave={saveItem}
        />
      )}
    </div>
  );
}

function ActivityPage(
  { activities, loading, items, onOpen }: {
    activities: ActivityEvent[];
    loading: boolean;
    items: Media[];
    onOpen: (mediaId: number) => void;
  },
) {
  return (
    <main
      className="page-container standalone-page activity-page"
      tabIndex={-1}
    >
      <header className="page-heading">
        <span className="eyebrow">JOURNAL</span>
        <h1>Activity</h1>
        <p>A local history of the titles you add, finish, rate, and revisit.</p>
      </header>
      {loading
        ? <div className="page-empty">Loading your journal…</div>
        : activities.length === 0
        ? (
          <div className="page-empty">
            <Clock3 size={24} />
            <h2>No activity yet</h2>
            <p>Your next library change will start the journal.</p>
          </div>
        )
        : (
          <div className="activity-page-list">
            {activities.map((activity) => {
              const media = items.find((item) => item.id === activity.mediaId);
              const type = typeOptions.find((option) =>
                option.value === activity.mediaType
              );
              const Icon = type?.icon || Clock3;
              const canOpen = activity.action !== "deleted" && !!media;
              return (
                <button
                  type="button"
                  className={`activity-row ${activity.action}`}
                  disabled={!canOpen}
                  onClick={() => media && onOpen(media.id)}
                  key={activity.id}
                >
                  <span className="activity-icon">
                    <Icon size={16} />
                  </span>
                  <span className="activity-copy">
                    <strong>{activity.title}</strong>
                    <span>{activityDescription(activity)}</span>
                  </span>
                  <span className="activity-row-meta">
                    <small>{type?.label || activity.mediaType}</small>
                    <time dateTime={activity.occurredAt}>
                      {relativeTime(activity.occurredAt)}
                    </time>
                  </span>
                </button>
              );
            })}
          </div>
        )}
    </main>
  );
}

function SettingsPage(
  {
    status,
    profile,
    media,
    onManageAniList,
    onImportAniList,
    onUploadBanner,
    onResetBanner,
    onUploadProfilePicture,
    onResetProfilePicture,
    onBackupRestored,
  }: {
    status: AniListIntegrationStatus | null;
    profile: PublicProfile;
    media: readonly PublicProfileLibraryItem[];
    onManageAniList: () => void;
    onImportAniList: () => void;
    onUploadBanner: (file: File, signal: AbortSignal) => Promise<void>;
    onResetBanner: (signal: AbortSignal) => Promise<void>;
    onUploadProfilePicture: (file: File, signal: AbortSignal) => Promise<void>;
    onResetProfilePicture: (signal: AbortSignal) => Promise<void>;
    onBackupRestored: () => Promise<void>;
  },
) {
  const [preferencesGeneration, setPreferencesGeneration] = useState(0);

  return (
    <main className="page-container standalone-page settings-page">
      <header className="page-heading">
        <span className="eyebrow">HONNE CONFIGURATION</span>
        <h1>Settings</h1>
        <p>
          Manage integrations, backups, and the way this installation handles
          your data.
        </p>
      </header>
      <StartPageSettingsCard key={preferencesGeneration} />
      <ProfilePictureSettingsCard
        avatarUrl={profile.avatarUrl}
        profileName={profile.name}
        onUpload={onUploadProfilePicture}
        onReset={onResetProfilePicture}
      />
      <LibraryAppearanceSettingsCard
        bannerUrl={profile.bannerUrl}
        onUpload={onUploadBanner}
        onReset={onResetBanner}
      />
      <PublicProfileSettingsCard
        key={`public-profile:${preferencesGeneration}`}
        media={media}
      />
      <section className="settings-card">
        <div className="settings-card-icon">
          <Link2 size={21} />
        </div>
        <div className="settings-card-copy">
          <div className="settings-card-title">
            <div>
              <h2>AniList</h2>
              <p>One-way synchronization for anime, manga, and light novels.</p>
            </div>
            <span
              className={`connection-badge ${
                status?.connected ? "connected" : ""
              }`}
            >
              {status?.connected
                ? (
                  <>
                    <Check size={12} /> Connected
                  </>
                )
                : "Not connected"}
            </span>
          </div>
          {status?.connected
            ? (
              <div className="settings-integration-summary">
                {status.avatar && <img src={status.avatar} alt="" />}
                <strong>@{status.username}</strong>
                <span>{status.pending} pending</span>
                <span>{status.errors} errors</span>
                <span>
                  Remote deletion {status.deleteOnLocalDelete ? "on" : "off"}
                </span>
              </div>
            )
            : (
              <p className="settings-note">
                {status?.configured
                  ? "Connect the AniList account used by this Honne installation."
                  : "Add the AniList OAuth credentials to .env, then recreate the containers to enable connection."}
              </p>
            )}
          <div className="settings-actions">
            <button
              type="button"
              className="primary-button"
              onClick={onManageAniList}
            >
              <Cog size={14} /> Manage connection
            </button>
            <button type="button" onClick={onImportAniList}>
              Import AniList library
            </button>
          </div>
        </div>
      </section>
      <BackupSettingsCard
        anilistConnected={status?.connected}
        onRestored={async () => {
          setPreferencesGeneration((current) => current + 1);
          await onBackupRestored();
        }}
      />
    </main>
  );
}

function AniListIntegrationModal(
  { status, onClose, onRefresh }: {
    status: AniListIntegrationStatus | null;
    onClose: () => void;
    onRefresh: () => Promise<void>;
  },
) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  async function disconnect() {
    const discardPending = (status?.pending || 0) > 0;
    const message = discardPending
      ? `Discard ${status?.pending} pending AniList change(s) and disconnect? These changes will not be sent.`
      : "Disconnect AniList? Existing AniList entries will not be changed.";
    if (!globalThis.confirm(message)) return;
    setWorking(true);
    setError("");
    try {
      const suffix = discardPending ? "?discardPending=true" : "";
      await request<null>(`/api/integrations/anilist${suffix}`, {
        method: "DELETE",
      });
      await onRefresh();
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    } finally {
      setWorking(false);
    }
  }

  async function retry() {
    setWorking(true);
    setError("");
    try {
      await request<{ queued: number }>("/api/integrations/anilist/retry", {
        method: "POST",
      });
      await onRefresh();
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    } finally {
      setWorking(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        className="integration-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="integration-title"
      >
        <header className="discovery-header">
          <div>
            <span className="eyebrow">ANILIST SYNC</span>
            <h2 id="integration-title">AniList connection</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close integration"
          >
            <X />
          </button>
        </header>
        <div className="integration-body">
          {!status
            ? <p>Loading connection status...</p>
            : !status.configured
            ? (
              <div className="integration-empty">
                <Link2 size={28} />
                <h3>OAuth is not configured</h3>
                <p>
                  Add the AniList client ID, secret, and redirect URL to the
                  server <code>.env</code>, then restart the containers.
                </p>
              </div>
            )
            : status.connected
            ? (
              <>
                <div className="integration-profile">
                  {status.avatar
                    ? <img src={status.avatar} alt="" />
                    : <span>A</span>}
                  <div>
                    <small>CONNECTED AS</small>
                    <strong>@{status.username}</strong>
                  </div>
                  <b>Connected</b>
                </div>
                <div className="integration-stats">
                  <span>
                    <strong>{status.pending}</strong> pending
                  </span>
                  <span>
                    <strong>{status.errors}</strong> with errors
                  </span>
                  <span>
                    <strong>{status.deleteOnLocalDelete ? "On" : "Off"}</strong>
                    {" "}
                    remote deletion
                  </span>
                </div>
                <p className="integration-note">
                  AniList-linked anime, manga, and light novels sync
                  automatically. Manual entries remain local until linked.
                </p>
              </>
            )
            : (
              <div className="integration-empty">
                <Link2 size={28} />
                <h3>Connect your AniList account</h3>
                <p>
                  Changes to linked titles will remain safely queued until you
                  authorize this installation.
                </p>
              </div>
            )}
          {error && <p className="form-error">{error}</p>}
        </div>
        <footer className="integration-footer">
          {(status?.connected || !!status?.pending) && (
            <button
              type="button"
              className="danger-button"
              onClick={disconnect}
              disabled={working}
            >
              {status?.pending ? "Discard queue & disconnect" : "Disconnect"}
            </button>
          )}
          {!!status?.pending && (
            <button type="button" onClick={retry} disabled={working}>
              <RefreshCw size={14} />Retry now
            </button>
          )}
          {status?.configured && !status.connected && (
            <button
              type="button"
              className="primary-button"
              onClick={() =>
                globalThis.location.assign("/api/integrations/anilist/connect")}
            >
              Connect AniList
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}

function AniListImportModal(
  { integration, onClose, onImport }: {
    integration: AniListIntegrationStatus | null;
    onClose: () => void;
    onImport: (
      username: string,
      types: MediaType[],
      statuses: MediaStatus[],
    ) => Promise<AniListImportResult>;
  },
) {
  const [username, setUsername] = useState(integration?.username || "");
  const [preview, setPreview] = useState<AniListImportPreview | null>(null);
  const [selectedTypes, setSelectedTypes] = useState<MediaType[]>([]);
  const [selectedStatuses, setSelectedStatuses] = useState<MediaStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");

  async function loadPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (username.trim().length < 2) return;
    setLoading(true);
    setError("");
    setPreview(null);
    try {
      const result = await request<AniListImportPreview>(
        `/api/import/anilist?username=${encodeURIComponent(username.trim())}`,
      );
      setPreview(result);
      setUsername(result.username);
      setSelectedTypes(
        [...new Set(result.entries.map((entry) => entry.type))],
      );
      setSelectedStatuses(
        [...new Set(result.entries.map((entry) => entry.status))],
      );
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  function toggleType(value: MediaType) {
    setSelectedTypes((current) =>
      current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value]
    );
  }

  function toggleStatus(value: MediaStatus) {
    setSelectedStatuses((current) =>
      current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value]
    );
  }

  const selectedCount =
    preview?.entries.filter((entry) =>
      !entry.alreadyExists && selectedTypes.includes(entry.type) &&
      selectedStatuses.includes(entry.status)
    ).length || 0;
  const selectedExistingCount = integration?.connected
    ? preview?.entries.filter((entry) =>
      entry.alreadyExists && selectedTypes.includes(entry.type) &&
      selectedStatuses.includes(entry.status)
    ).length || 0
    : 0;
  const existingCount = preview?.entries.filter((entry) => entry.alreadyExists)
    .length || 0;
  const selectedChangeCount = selectedCount + selectedExistingCount;

  async function confirmImport() {
    if (!preview || selectedChangeCount === 0) return;
    setImporting(true);
    setError("");
    try {
      await onImport(preview.username, selectedTypes, selectedStatuses);
    } catch (caught: unknown) {
      setError(errorMessage(caught));
      setImporting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        className="import-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
      >
        <header className="discovery-header">
          <div>
            <span className="eyebrow">ANILIST IMPORT</span>
            <h2 id="import-title">Bring your library with you</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close import">
            <X />
          </button>
        </header>

        <div className="import-body">
          <form className="import-search" onSubmit={loadPreview}>
            <label>
              <span>AniList username</span>
              <div>
                <input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="e.g. konan"
                  readOnly={!!integration?.connected}
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={loading || username.trim().length < 2}
                >
                  {loading ? "Loading..." : "Preview list"}
                </button>
              </div>
            </label>
          </form>

          {error && (
            <div className="discovery-error import-error" role="alert">
              {error}
            </div>
          )}
          {!preview && !loading && !error && (
            <div className="import-intro">
              <span className="profile-mark">A</span>
              <h3>Import a public AniList profile</h3>
              <p>
                Anime, manga, and light novels will keep their list status,
                progress, score, rewatch or reread count, notes, covers, and
                metadata.
              </p>
            </div>
          )}

          {preview && (
            <div className="import-preview">
              <div className="import-profile">
                {preview.avatar
                  ? <img src={preview.avatar} alt="" />
                  : <span>{preview.username.slice(0, 1).toUpperCase()}</span>}
                <div>
                  <strong>{preview.username}</strong>
                  <small>
                    {preview.entries.length} public list entries ·{" "}
                    {existingCount} already here
                  </small>
                </div>
                <div className="preview-covers" aria-hidden="true">
                  {preview.entries.filter((entry) => entry.coverUrl).slice(0, 4)
                    .map((entry) => (
                      <span
                        style={{ backgroundImage: `url("${entry.coverUrl}")` }}
                        key={entry.providerId}
                      />
                    ))}
                </div>
              </div>

              <fieldset>
                <legend>Media types</legend>
                <div className="import-options">
                  {typeOptions.filter((type) =>
                    ["anime", "manga", "light_novel"].includes(type.value)
                  ).map((type) => {
                    const count = preview.entries.filter((entry) =>
                      entry.type === type.value
                    ).length;
                    return (
                      <label key={type.value}>
                        <input
                          type="checkbox"
                          checked={selectedTypes.includes(type.value)}
                          onChange={() => toggleType(type.value)}
                        />
                        <span>
                          {type.label}
                          <small>{count}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <fieldset>
                <legend>List statuses</legend>
                <div className="import-options statuses">
                  {statusOptions.map((status) => {
                    const count = preview.entries.filter((entry) =>
                      entry.status === status.value
                    ).length;
                    return (
                      <label key={status.value}>
                        <input
                          type="checkbox"
                          checked={selectedStatuses.includes(status.value)}
                          onChange={() => toggleStatus(status.value)}
                        />
                        <span>
                          {status.label}
                          <small>{count}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <div className="import-summary">
                <span>
                  {selectedCount} new titles selected
                  {selectedExistingCount > 0 &&
                    ` · ${selectedExistingCount} existing titles to link`}
                </span>
                <small>
                  {integration?.connected
                    ? "Existing selected titles link to your account, refresh repeat counts, and queue local tracking differences."
                    : "Existing AniList IDs are skipped automatically."}
                </small>
              </div>
            </div>
          )}
        </div>

        <footer className="import-footer">
          <button type="button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="primary-button"
            onClick={confirmImport}
            disabled={!preview || selectedChangeCount === 0 || importing}
          >
            {importing
              ? "Importing..."
              : selectedCount > 0
              ? `Import ${selectedCount} titles${
                selectedExistingCount > 0
                  ? ` & link ${selectedExistingCount} existing`
                  : ""
              }`
              : `Link ${selectedExistingCount} existing titles`}
          </button>
        </footer>
      </section>
    </div>
  );
}

function DiscoveryModal(
  { initialType, onClose, onSelect, onManual }: {
    initialType: MediaType | null;
    onClose: () => void;
    onSelect: (result: DiscoveryResult) => void;
    onManual: (type?: MediaType) => void;
  },
) {
  const [mediaType, setMediaType] = useState<MediaType | null>(initialType);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<DiscoveryResult[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    initialFocusRef.current?.focus();
    return () => triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    const normalizedQuery = query.trim();
    if (!mediaType || normalizedQuery.length < 2) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError("");
      const params = new URLSearchParams({
        type: mediaType,
        q: normalizedQuery,
        page: String(page),
      });
      request<DiscoveryResponse>(`/api/discovery/search?${params}`, {
        signal: controller.signal,
      })
        .then((response) => {
          if (!active) return;
          setResults((current) =>
            page === 1 ? response.results : [...current, ...response.results]
          );
          setHasMore(response.hasMore);
        })
        .catch((caught: unknown) => {
          if (
            !active ||
            (caught instanceof DOMException && caught.name === "AbortError")
          ) return;
          setError(errorMessage(caught));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 300);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [mediaType, query, page]);

  function handleDialogKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;

    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]",
      ) || [],
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function chooseType(value: MediaType) {
    setMediaType(value);
    setQuery("");
    setResults([]);
    setPage(1);
    setHasMore(false);
    setError("");
  }

  function updateQuery(value: string) {
    setQuery(value);
    setResults([]);
    setPage(1);
    setHasMore(false);
  }

  return (
    <div
      className="modal-backdrop discovery-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        ref={dialogRef}
        className="discovery-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="discovery-title"
        onKeyDown={handleDialogKeyDown}
      >
        <header className="discovery-header">
          <div>
            <span className="eyebrow">DISCOVER MEDIA</span>
            <h2 id="discovery-title">Find something to add</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close discovery">
            <X />
          </button>
        </header>

        <div
          className="discovery-types"
          role="group"
          aria-label="Media type"
        >
          {typeOptions.map(({ value, label, icon: Icon }) => (
            <button
              ref={value === (initialType || "anime")
                ? initialFocusRef
                : undefined}
              type="button"
              aria-pressed={mediaType === value}
              className={mediaType === value ? "selected" : ""}
              onClick={() => chooseType(value)}
              key={value}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>

        <div className="discovery-body">
          {!mediaType
            ? (
              <div className="discovery-prompt">
                <Search size={28} />
                <h3>What kind of title are you looking for?</h3>
                <p>Choose a media type so we can search the right catalog.</p>
              </div>
            )
            : (
              <>
                <label className="discovery-search">
                  <Search size={20} />
                  <input
                    value={query}
                    onChange={(event) => updateQuery(event.target.value)}
                    aria-label={`Search for ${
                      typeOptions.find((type) => type.value === mediaType)
                        ?.label
                        .toLowerCase()
                    }`}
                    placeholder={`Search for ${
                      typeOptions.find((type) => type.value === mediaType)
                        ?.label
                        .toLowerCase()
                    }...`}
                    autoFocus
                  />
                  {loading && <span>Searching...</span>}
                </label>
                <p className="sr-only" role="status" aria-live="polite">
                  {loading
                    ? "Searching catalog…"
                    : error || query.trim().length < 2
                    ? ""
                    : results.length > 0
                    ? `${results.length} catalog results available.`
                    : "No catalog results found."}
                </p>

                {error && (
                  <div className="discovery-error" role="alert">{error}</div>
                )}
                {query.trim().length < 2
                  ? (
                    <div className="discovery-hint">
                      Enter at least two characters to search.
                    </div>
                  )
                  : !loading && !error && results.length === 0
                  ? (
                    <div className="discovery-hint">
                      No results found. Try another title or add it manually.
                    </div>
                  )
                  : (
                    <div className="discovery-results">
                      {results.map((result) => (
                        <button
                          type="button"
                          className="discovery-result"
                          onClick={() => onSelect(result)}
                          key={`${result.provider}-${result.providerId}`}
                        >
                          <span
                            className="result-cover"
                            style={catalogCoverStyle(result.coverUrl)}
                          />
                          <span className="result-copy">
                            <strong>{result.title}</strong>
                            {result.originalTitle &&
                              result.originalTitle !== result.title && (
                              <small>{result.originalTitle}</small>
                            )}
                            <span>
                              {[result.releaseYear, result.subtitle]
                                .filter(Boolean).join(" · ") ||
                                "Metadata available"}
                            </span>
                            {result.description && <p>{result.description}</p>}
                          </span>
                          <span className="result-meta">
                            {result.communityRating
                              ? (
                                <b>
                                  <Star size={12} fill="currentColor" />
                                  {result.communityRating.toFixed(1)}
                                </b>
                              )
                              : null}
                            <small>{result.provider.replace("_", " ")}</small>
                            <em>Review +</em>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                {hasMore && (
                  <button
                    type="button"
                    className="load-more"
                    onClick={() => setPage((current) => current + 1)}
                    disabled={loading}
                  >
                    {loading ? "Loading..." : "Load more results"}
                  </button>
                )}
              </>
            )}
          {mediaType === "game" && (
            <ProviderAttribution className="discovery-attribution" />
          )}
        </div>

        <footer className="discovery-footer">
          <span>Can’t find it?</span>
          <button
            type="button"
            onClick={() => onManual(mediaType || undefined)}
          >
            Add manually
          </button>
        </footer>
      </section>
    </div>
  );
}

function gameCardHighlight(item: Media): {
  label: string;
  value: string;
  title?: string;
} | null {
  const platforms = item.playedOnPlatforms || [];
  if (platforms.length > 0) {
    return {
      label: "Played on",
      value: platforms.length <= 2
        ? platforms.join(" · ")
        : `${platforms[0]} · +${platforms.length - 1}`,
      title: platforms.join(" · "),
    };
  }
  return item.repeatCount > 0
    ? { label: "Replays", value: String(item.repeatCount) }
    : null;
}

function movieCardHighlight(item: Media): {
  label: string;
  value: string;
  title?: string;
} {
  if (item.releaseYear > 0) {
    return { label: "Release", value: String(item.releaseYear) };
  }
  if (item.durationMinutes > 0) {
    return { label: "Runtime", value: formatPlaytime(item.durationMinutes) };
  }
  return { label: "Rewatches", value: String(item.repeatCount || 0) };
}

function MediaCard(
  { item, priority, onOpen, onEdit }: {
    item: Media;
    priority: boolean;
    onOpen: () => void;
    onEdit: () => void;
  },
) {
  const type = typeOptions.find(({ value }) => value === item.type);
  const status = statusOptions.find(({ value }) => value === item.status);
  const Icon = type?.icon || BookOpen;
  const tracking = mediaTracking(item.type);
  const percentage = item.total > 0
    ? Math.min(100, Math.round((item.progress / item.total) * 100))
    : item.status === "completed"
    ? 100
    : 0;
  const cardHighlight = item.type === "game"
    ? gameCardHighlight(item)
    : item.type === "movie"
    ? movieCardHighlight(item)
    : null;
  const repeatHighlight = item.type === "movie" && item.repeatCount > 0 &&
      cardHighlight?.label !== "Rewatches"
    ? { label: "Rewatches", value: String(item.repeatCount) }
    : null;

  return (
    <article className="media-card">
      <div className="card-cover">
        <button
          type="button"
          className="cover"
          onClick={onOpen}
          aria-label={`View details for ${item.title}. Status: ${
            mediaStatusLabel(item.status, item.type)
          }${item.plannedRepeat ? `. ${plannedRepeatLabel(item.type)}` : ""}`}
        >
          <LibraryCover
            coverUrl={item.coverUrl}
            priority={priority}
            fallback={
              <span className="fallback-label">
                <Icon size={18} /> {type?.label}
              </span>
            }
          />
          <span className={`status ${item.status}`}>
            {status ? mediaStatusLabel(status.value, item.type) : ""}
          </span>
          {item.plannedRepeat && (
            <span
              className="card-repeat-plan-icon"
              title={plannedRepeatLabel(item.type)}
              aria-hidden="true"
            >
              <RotateCcw size={12} />
            </span>
          )}
        </button>
        <div className="card-actions">
          <button
            type="button"
            onClick={onEdit}
            aria-label={`Edit ${item.title} Library entry`}
          >
            <Pencil size={15} /> <span>Edit Library entry</span>
          </button>
        </div>
      </div>
      <div className="card-content">
        <div className="card-title">
          <div>
            <div className="card-meta">
              <span className="media-type">{type?.label}</span>
              {item.syncStatus && (
                <span
                  className={`sync-state ${item.syncStatus}`}
                  title={item.syncError || "AniList synchronization status"}
                >
                  {item.syncStatus.replace("_", " ")}
                </span>
              )}
            </div>
            <h3 title={item.title}>{item.title}</h3>
          </div>
          {item.rating > 0 && (
            <span className="rating">
              <Star size={14} fill="currentColor" /> {item.rating}
            </span>
          )}
        </div>
        {tracking.tracksProgress
          ? (
            <>
              <div className="progress-label">
                <span>{tracking.unitLabel}</span>
                <strong>
                  {item.total > 0
                    ? `${item.progress} / ${item.total}`
                    : item.progress || "—"}
                </strong>
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-label={`${tracking.progressLabel} for ${item.title}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percentage}
                aria-valuetext={item.total > 0
                  ? `${item.progress} of ${item.total} ${tracking.unitPlural}`
                  : `${item.progress} ${tracking.unitPlural}; total not set`}
              >
                <span style={{ width: `${percentage}%` }} />
              </div>
            </>
          )
          : cardHighlight
          ? (
            <>
              <div className="card-highlight-list">
                <div className="progress-label">
                  <span>{cardHighlight.label}</span>
                  <strong title={cardHighlight.title}>
                    {cardHighlight.value}
                  </strong>
                </div>
                {repeatHighlight && (
                  <div className="progress-label">
                    <span>{repeatHighlight.label}</span>
                    <strong>{repeatHighlight.value}</strong>
                  </div>
                )}
              </div>
              <div
                className="progress-placeholder with-label"
                aria-hidden="true"
              />
            </>
          )
          : <div className="progress-placeholder" aria-hidden="true" />}
        {item.notes && <p className="notes">{item.notes}</p>}
      </div>
    </article>
  );
}

function MediaModal(
  { item, initial, onClose, onSave }: {
    item: Media | null;
    initial?: MediaInput;
    onClose: () => void;
    onSave: (values: MediaInput) => Promise<void>;
  },
) {
  const [form, setForm] = useState<MediaInput>(() => {
    const source = item ? mediaToInput(item) : initial || emptyForm;
    return {
      ...source,
      total: suggestedTrackingTotal(
        source.type,
        source.progress,
        source.total,
        source.catalogTotal,
      ),
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [playtimeHoursInput, setPlaytimeHoursInput] = useState(
    playtimeHoursInputValue(
      item?.playtimeMinutes || initial?.playtimeMinutes || 0,
    ),
  );
  const [platformsInput, setPlatformsInput] = useState(
    (item?.playedOnPlatforms || initial?.playedOnPlatforms || []).join(", "),
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const previewCover = safeHTTPURL(initial?.coverUrl || item?.coverUrl || "");
  const tracking = mediaTracking(form.type);

  useEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    titleRef.current?.focus();

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]",
        ) || [],
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      triggerRef.current?.focus();
    };
  }, []);

  function change(
    event: ChangeEvent<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >,
  ) {
    const { name, value, type } = event.target;
    setForm((current) => {
      const next = {
        ...current,
        [name]: type === "number" ? Number(value) : value,
      };
      if (item || !mediaTracking(next.type).tracksProgress) return next;
      if (
        (name === "status" && next.status === "completed" && next.total > 0) ||
        (name === "total" && next.status === "completed")
      ) next.progress = next.total;
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const tracksProgress = mediaTracking(form.type).tracksProgress;
      await onSave({
        ...form,
        progress: tracksProgress ? form.progress : item?.progress || 0,
        total: tracksProgress ? form.total : item?.total || 0,
        playtimeMinutes: form.type === "game"
          ? playtimeMinutesFromHours(playtimeHoursInput)
          : item?.playtimeMinutes || 0,
        playedOnPlatforms: form.type === "game"
          ? normalizePersonalPlatforms(platformsInput)
          : item?.playedOnPlatforms || [],
      });
    } catch (caught: unknown) {
      setError(errorMessage(caught));
      setSaving(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        aria-busy={saving}
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">RECORD YOUR JOURNEY</span>
            <h2 id="modal-title">{item ? "Update media" : "Add media"}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close">
            <X />
          </button>
        </div>
        {(initial?.provider || item?.provider) && (
          <div className="metadata-preview">
            {previewCover && (
              <span
                className="metadata-cover"
                style={{ backgroundImage: `url("${previewCover}")` }}
              />
            )}
            <div>
              <span className="eyebrow">
                {(initial?.provider || item?.provider || "").replace("_", " ")}
                {(initial?.releaseYear || item?.releaseYear)
                  ? ` / ${initial?.releaseYear || item?.releaseYear}`
                  : ""}
              </span>
              {(initial?.originalTitle || item?.originalTitle) && (
                <strong>{initial?.originalTitle || item?.originalTitle}</strong>
              )}
              {(initial?.description || item?.description) && (
                <p>{initial?.description || item?.description}</p>
              )}
              {(initial?.provider || item?.provider) === "rawg" && (
                <ProviderAttribution className="metadata-provider-attribution" />
              )}
            </div>
          </div>
        )}
        <form onSubmit={submit}>
          <label className="wide">
            Title{" "}
            <input
              ref={titleRef}
              name="title"
              value={form.title}
              onChange={change}
              required
              placeholder="e.g. The Lord of the Rings"
            />
          </label>
          <label>
            Type{" "}
            <select
              name="type"
              value={form.type}
              onChange={change}
              disabled={Boolean(item?.provider || initial?.provider)}
            >
              {typeOptions.map((type) => (
                <option value={type.value} key={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
            {(item?.provider || initial?.provider) && (
              <small>Type is fixed by the catalog provider.</small>
            )}
          </label>
          <label>
            Status{" "}
            <select name="status" value={form.status} onChange={change}>
              {statusOptions.map((status) => (
                <option value={status.value} key={status.value}>
                  {mediaStatusLabel(status.value, form.type)}
                </option>
              ))}
            </select>
          </label>
          <label className="wide">
            {tracking.repeatLabel}{" "}
            <input
              type="number"
              name="repeatCount"
              min="0"
              max="1000"
              step="1"
              value={optionalNumberInputValue(form.repeatCount)}
              onChange={change}
              placeholder="0"
            />
            <small>{tracking.repeatHelp}</small>
          </label>
          {form.type === "game" && (
            <>
              <label>
                Playtime (hours){" "}
                <input
                  type="number"
                  name="playtimeHours"
                  min="0"
                  step="0.01"
                  value={playtimeHoursInput}
                  onChange={(event) =>
                    setPlaytimeHoursInput(event.target.value)}
                  placeholder="0"
                />
                <small>Your total time played, including replays.</small>
              </label>
              <label>
                Played on{" "}
                <input
                  value={platformsInput}
                  onChange={(event) => setPlatformsInput(event.target.value)}
                  placeholder="PC, PlayStation 5, Switch"
                />
                <small>Separate multiple platforms with commas.</small>
              </label>
            </>
          )}
          {tracking.tracksProgress && (
            <>
              <label>
                {tracking.progressLabel}{" "}
                <input
                  type="number"
                  name="progress"
                  min="0"
                  max={form.total > 0 ? form.total : undefined}
                  value={optionalNumberInputValue(form.progress)}
                  onChange={change}
                  placeholder="0"
                />
              </label>
              <label>
                {tracking.totalLabel}{" "}
                <input
                  type="number"
                  name="total"
                  min="0"
                  value={optionalNumberInputValue(form.total)}
                  onChange={change}
                  placeholder="0"
                />
                <small>Measured in {tracking.unitPlural}.</small>
              </label>
            </>
          )}
          <label>
            Rating{" "}
            <input
              type="number"
              name="rating"
              min="0"
              max="10"
              value={optionalNumberInputValue(form.rating)}
              onChange={change}
              placeholder="0"
            />
            <small>Leave blank to keep this title unrated.</small>
          </label>
          <label>
            Cover URL{" "}
            <input
              type="url"
              name="coverUrl"
              value={form.coverUrl}
              onChange={change}
              placeholder="https://..."
            />
          </label>
          <label className="wide">
            Notes{" "}
            <textarea
              name="notes"
              value={form.notes}
              onChange={change}
              rows={3}
              placeholder="What do you think so far?"
            />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button
              type="submit"
              className="primary-button"
              aria-disabled={saving}
            >
              {saving
                ? "Saving..."
                : item
                ? "Save changes"
                : "Add to collection"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default App;
