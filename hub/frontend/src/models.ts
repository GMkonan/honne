export const mediaTypes = [
  "anime",
  "series",
  "movie",
  "book",
  "manga",
  "light_novel",
  "game",
] as const;

export type MediaType = (typeof mediaTypes)[number];

export const mediaStatuses = [
  "planned",
  "in_progress",
  "completed",
  "paused",
  "dropped",
] as const;

export type MediaStatus = (typeof mediaStatuses)[number];

export const typeLabels: Record<MediaType, string> = {
  anime: "Anime",
  series: "Series",
  movie: "Movies",
  book: "Books",
  manga: "Manga",
  light_novel: "Light novels",
  game: "Games",
};

export const statusLabels: Record<MediaStatus, string> = {
  planned: "Planned",
  in_progress: "In progress",
  completed: "Completed",
  paused: "Paused",
  dropped: "Dropped",
};

export interface ProfileSummary {
  handle: string;
  displayName: string;
  bio: string;
  avatarUrl: string;
  entryCount: number;
  favoriteCount: number;
  publishedAt: string;
}

export interface PublicProfile extends ProfileSummary {
  shareStatus: boolean;
  shareRating: boolean;
  shareFavorites: boolean;
}

export interface PublicEntry {
  key: string;
  title: string;
  type: MediaType;
  coverUrl: string;
  status?: MediaStatus;
  rating?: number;
  favorite: boolean;
}

export interface Page<T> {
  total: number;
  page: number;
  pageSize: number;
  items: T[];
}

export interface CollectionFilters {
  q: string;
  type: MediaType | "";
  status: MediaStatus | "";
  favorites: boolean;
  page: number;
}

export interface SharedList extends Page<PublicEntry> {
  name: string;
  description: string;
  shareStatus: boolean;
  shareRating: boolean;
  publishedAt: string;
  entryCount: number;
}
