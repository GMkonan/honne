import type {
  TrackingMediaStatus,
  TrackingMediaType,
} from "./mediaTracking.ts";

export interface PublicProfileConfiguration {
  handle: string;
  displayName: string;
  bio: string;
  scope: "all" | "selected";
  selectedMediaIds: number[];
  shareStatus: boolean;
  shareRating: boolean;
  shareFavorites: boolean;
}

export type PublicProfileState =
  | "disabled"
  | "pending"
  | "publishing"
  | "published"
  | "failed"
  | "removing"
  | "removed"
  | "paused"
  | "blocked";

export interface PublicProfileStatus {
  available: boolean;
  hubUrl: string;
  state: PublicProfileState;
  handleLocked: boolean;
  pendingAction: "" | "create" | "recover" | "delete" | "snapshot";
  configuration: PublicProfileConfiguration;
  publicUrl: string;
  lastPublishedAt: string;
  lastError: string;
  recoveryAvailable: boolean;
  avatarUrl: string;
}

export interface PublicProfileEntry {
  key: string;
  title: string;
  type: TrackingMediaType;
  coverUrl: string;
  status?: TrackingMediaStatus;
  rating?: number;
  favorite: boolean;
}

export interface PublicProfilePreview {
  previewToken: string;
  configuration: PublicProfileConfiguration;
  entries: PublicProfileEntry[];
  entryCount: number;
  favoriteCount: number;
  avatarUrl: string;
}

export interface PublicProfileLibraryItem {
  id: number;
  title: string;
  type: TrackingMediaType;
  coverUrl: string;
}
