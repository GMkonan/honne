import { BookOpen, Pencil, RotateCcw, Star } from "lucide-react";
import { favoriteTypes } from "../favoritesModel.ts";
import {
  formatPlaytime,
  mediaStatusLabel,
  mediaTracking,
  plannedRepeatLabel,
  type TrackingMediaStatus,
  type TrackingMediaType,
} from "../mediaTracking.ts";
import { LibraryCover } from "./LibraryCover.tsx";
import "./PersonalListTitles.css";

export interface PersonalListTitle {
  id: number;
  title: string;
  type: TrackingMediaType;
  status: TrackingMediaStatus;
  coverUrl: string;
  releaseYear: number;
  progress: number;
  total: number;
  rating: number;
  plannedRepeat?: boolean;
  repeatCount?: number;
  playtimeMinutes?: number;
  durationMinutes?: number;
  syncStatus?: string;
  syncError?: string;
}

interface PersonalListTitlesProps<Item extends PersonalListTitle> {
  items: readonly Item[];
  onOpen: (item: Item) => void;
  onEdit: (item: Item) => void;
}

export function PersonalListTitles<Item extends PersonalListTitle>(
  { items, onOpen, onEdit }: PersonalListTitlesProps<Item>,
) {
  return (
    <div className="personal-list-title-view">
      <div className="personal-list-title-columns" aria-hidden="true">
        <span>Title</span>
        <span>Status</span>
        <span>Progress</span>
        <span>Rating</span>
        <span></span>
      </div>
      <ul className="personal-list-titles" aria-label="Titles in this list">
        {items.map((item, index) => {
          const tracking = mediaTracking(item.type);
          const typeLabel = favoriteTypes.find((type) =>
            type.value === item.type
          )
            ?.label;
          const statusLabel = mediaStatusLabel(item.status, item.type);
          const percentage = item.total > 0
            ? Math.min(
              100,
              Math.max(0, Math.round(item.progress / item.total * 100)),
            )
            : 0;
          return (
            <li key={item.id}>
              <article
                className="personal-list-title-row"
                aria-label={item.title}
              >
                <button
                  type="button"
                  className="personal-list-title-identity"
                  onClick={() => onOpen(item)}
                  aria-label={`View details for ${item.title}. Status: ${statusLabel}${
                    item.plannedRepeat
                      ? `. ${plannedRepeatLabel(item.type)}`
                      : ""
                  }`}
                >
                  <span className="personal-list-title-cover">
                    <LibraryCover
                      coverUrl={item.coverUrl}
                      priority={index === 0}
                      fallback={<BookOpen size={20} aria-hidden="true" />}
                    />
                  </span>
                  <span className="personal-list-title-copy">
                    <span className="personal-list-title-type">
                      {typeLabel}
                    </span>
                    <span className="personal-list-title-name">
                      {item.title}
                    </span>
                    <span className="personal-list-title-metadata">
                      <span>
                        {item.releaseYear > 0
                          ? item.releaseYear
                          : "Year unknown"}
                      </span>
                      {item.syncStatus && (
                        <span
                          title={item.syncError ||
                            "AniList synchronization status"}
                        >
                          {item.syncStatus.replaceAll("_", " ")}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
                <div className="personal-list-title-status">
                  <span className="sr-only">Status:</span>
                  <span className={`personal-list-status-label ${item.status}`}>
                    <span aria-hidden="true" />
                    {statusLabel}
                  </span>
                  {item.plannedRepeat && (
                    <span className="personal-list-repeat-plan">
                      <RotateCcw size={12} aria-hidden="true" />
                      {plannedRepeatLabel(item.type)}
                    </span>
                  )}
                </div>
                <div className="personal-list-title-progress">
                  <span className="sr-only">Progress:</span>
                  {tracking.tracksProgress
                    ? (
                      <>
                        <span>
                          {item.total > 0
                            ? `${item.progress} / ${item.total} ${tracking.unitPlural}`
                            : `${item.progress} ${tracking.unitPlural} · total not set`}
                        </span>
                        {item.total > 0 && (
                          <div
                            className="personal-list-progress-track"
                            role="progressbar"
                            aria-label={`${tracking.progressLabel} for ${item.title}`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={percentage}
                            aria-valuetext={`${item.progress} of ${item.total} ${tracking.unitPlural}`}
                          >
                            <span style={{ width: `${percentage}%` }} />
                          </div>
                        )}
                      </>
                    )
                    : (
                      <>
                        <span>
                          {item.type === "game"
                            ? formatPlaytime(item.playtimeMinutes || 0)
                            : item.status === "completed"
                            ? "Watched"
                            : item.status === "planned"
                            ? "Not started"
                            : statusLabel}
                        </span>
                        {item.type === "movie" &&
                          (item.durationMinutes || 0) > 0 && (
                          <span>
                            Runtime: {formatPlaytime(item.durationMinutes || 0)}
                          </span>
                        )}
                      </>
                    )}
                  {(item.repeatCount || 0) > 0 && (
                    <span>{tracking.repeatLabel}: {item.repeatCount}</span>
                  )}
                </div>
                <div className="personal-list-title-rating">
                  {item.rating > 0
                    ? (
                      <>
                        <span className="sr-only">Rating:</span>
                        <Star
                          size={13}
                          fill="currentColor"
                          aria-hidden="true"
                        />
                        {item.rating}
                        <span className="sr-only">out of 10</span>
                      </>
                    )
                    : (
                      <>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">Not rated</span>
                      </>
                    )}
                </div>
                <button
                  type="button"
                  className="personal-list-title-edit"
                  onClick={() => onEdit(item)}
                  aria-label={`Edit ${item.title} Library entry`}
                  title="Edit Library entry"
                >
                  <Pencil size={16} aria-hidden="true" />
                </button>
              </article>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
