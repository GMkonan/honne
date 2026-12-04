# Honne diagrams

This document describes the current runtime architecture and durable data model. It is intentionally implementation-oriented: when persistence or service boundaries change, update the diagrams in the same commit.

## Runtime architecture

```mermaid
flowchart LR
    Browser[React SPA\nfrontend container]
    API[Go API\nbackend container]
    Store[(honne.db\nembedded SQLite)]
    Legacy[media.json\nlegacy migration source]
    Auth[anilist-auth.json\nOAuth authorization]
    Providers[AniList · Kitsu · TMDB\nOpen Library · RAWG]
    Community[Optional community Go API]
    Public[Anonymous community React site]
    HubStore[(Separate hub SQLite\nprofiles · verifiers · normalized assets)]

    Browser -->|same-origin /api| API
    API -->|single writer| Store
    Legacy -. first startup only .-> API
    API -->|optional metadata and sync| Providers
    API -->|separate secret state| Auth
    API -. opt-in authenticated snapshots .-> Community
    Public -->|same-origin public reads| Community
    Community -->|atomic published projection| HubStore
```

The private frontend never opens persistence or contacts authenticated providers directly. The private Go backend owns validation, IDs, transactions, provider credentials, and durable outboxes. The optional hub is a separate deployment/store; visitors never contact the private API or a cover provider. See [community operations](docs/community.md).

## SQLite model

```mermaid
erDiagram
    STORE_META {
        integer singleton PK
        integer json_version
        integer next_media_id
        integer next_job_id
        integer next_activity_id
    }

    MEDIA {
        integer id PK
        integer position UK
        text payload_json
    }

    SYNC_JOBS {
        integer id PK
        integer media_id
        integer position UK
        text payload_json
    }

    ACTIVITIES {
        integer id PK
        integer media_id
        integer position UK
        text payload_json
    }

    FAVORITES {
        integer media_id PK,FK
        integer position UK
    }

    TOP_NINE {
        integer media_id PK,FK
        integer position UK
    }

    LIBRARY_APPEARANCE {
        integer singleton PK
        text banner_content_type
        blob banner_data
        text avatar_content_type
        blob avatar_data
    }

    APP_PREFERENCES {
        integer singleton PK
        text start_page
    }

    COMMUNITY_PUBLICATION {
        integer singleton PK
        text private_payload_json
    }

    MEDIA ||--o| FAVORITES : "selected as"
    FAVORITES ||--o| TOP_NINE : "independently selected for 3x3"
    MEDIA ||--o{ SYNC_JOBS : "current item or tombstone reference"
    MEDIA ||--o{ ACTIVITIES : "current item or retained history reference"
```

### Table responsibilities

| Table | Responsibility |
| --- | --- |
| `store_meta` | JSON contract version and monotonic counters. The singleton row is replaced with every logical snapshot. |
| `media` | Ordered Library entries. `payload` preserves the complete validated media contract while the relational key keeps identity explicit. |
| `sync_jobs` | Durable AniList outbox, including jobs that may refer to a locally deleted item. |
| `activities` | Retained local history. Historical rows may refer to deleted media, so they intentionally have no cascading foreign key. |
| `favorites` | Manual order for unique existing Library entries, without a nine-title product limit. |
| `top_nine` | Independently ordered favorite subset, with at most nine per media type. Removing a favorite or Library entry cleans this subset in the same transaction. |
| `library_appearance` | Singleton local customization. Stores an optional banner up to 8 MiB and profile picture up to 4 MiB as validated JPEG, PNG, WebP, or GIF data. |
| `app_preferences` | Installation-wide initial page, independent of browser storage. |
| `community_publication` | Private identity/policy, credentials, explicit public avatar, non-authorizing entry mappings, and durable coalesced publication work. Portable exports redact credentials/work and disarm the policy. |

`media`, `sync_jobs`, and `activities` keep validated JSON payloads in the first SQLite model. This preserves the established backup contract and avoids scattering provider-specific fields across many nullable columns before their query needs are proven.

## Atomic write boundary

```mermaid
sequenceDiagram
    participant UI as React UI
    participant API as Go handler
    participant Memory as Locked store
    participant DB as SQLite

    UI->>API: validated mutation
    API->>Memory: acquire lock + clone snapshot
    API->>Memory: apply media/activity/outbox/preferences change
    Memory->>DB: replace logical snapshot in one transaction
    alt commit succeeds
        DB-->>Memory: committed
        Memory-->>API: unlock
        API-->>UI: success
    else write or commit fails
        DB-->>Memory: error + rollback
        Memory->>Memory: restore cloned snapshot
        Memory-->>API: unlock
        API-->>UI: stable error
    end
```

A user-visible success is never returned before the SQLite commit. Library data, Activity, counters, favorites, independent 3×3 selections, appearance, preferences, AniList jobs, and affected community work share one transaction/rollback boundary. A lifecycle-managed publisher copies work under lock, prepares images/network I/O outside it, then revalidates binding/generation before acknowledgment. Private-only changes do not enqueue public work.

## JSON migration and restore

```mermaid
flowchart TD
    Input[Legacy or backup JSON] --> Limit[Enforce 32 MiB limit]
    Limit --> Decode[Strict decode\nlegacy array or versions 1–12]
    Decode --> Validate[Validate IDs, references, counters,\nfavorites, top nine, appearance, preferences, and paused public policy]
    Validate --> Tx[Write new or replacement SQLite snapshot\nin one transaction]
    Tx --> Integrity[Integrity check and reopen]
    Integrity --> Ready[Use SQLite as operational source]

    Validate -. failure .-> Unchanged[Current data remains unchanged]
    Tx -. failure .-> Unchanged
```

Startup migration creates `honne.db` only when absent and never changes `media.json`. Settings restore requires explicit confirmation and serializes against external operations. AniList OAuth and community publication/recovery/invitation credentials are excluded from portable backups. Imported community state is paused; any unresolved destination authority tuple is retained privately and requires explicit consent/reconciliation, never automatic replay.

## Backup projection

```mermaid
flowchart LR
    SQLite[(Private SQLite snapshot)] --> Export[Version 12 JSON]
    Export --> Media[Library]
    Export --> Activity[Activity]
    Export --> Outbox[AniList outbox]
    Export --> Counters[Monotonic counters]
    Export --> Favorites[Favorite order]
    Export --> TopNine[Independent 3×3 order]
    Export --> Appearance[Custom banner and profile picture]
    Export --> Preferences[Installation start page]
    Export --> CommunityPolicy[Paused public policy · avatar · opaque-key salt]
    Secret[OAuth · publication · recovery · invitation credentials\nand community replay state] -. excluded .-> Export
```
