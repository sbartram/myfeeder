---
type: Domain Model
title: myfeeder Domain Concepts (Feed, Article, Folder, Board, Integration)
description: Explains the core content/collection data model — Feed, Article (including the extracted-content reader-view cache), Folder, Board/BoardArticle, IntegrationConfig — their schema, relationships, Flyway migration history (V1-V5), and the business rules around article sort order, cursor pagination, dedup, and read/starred state that every API consumer must respect.
resource: src/main/resources/db/migration
tags: [domain-model, database, schema, api]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-cdc24fc3ca0c47ee6972a535
    resource: repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java
  - id: openwiki-source-94de1fcf584b23e4d0d1fd83
    resource: repo://src/main/java/org/bartram/myfeeder/controller/PaginatedResponse.java
  - id: openwiki-source-ddb3b890ea464a84e24378db
    resource: repo://src/main/java/org/bartram/myfeeder/model/Article.java
  - id: openwiki-source-467204ca8042feb6892811eb
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleRepository.java
  - id: openwiki-source-5af9bbadd4381dae61b11d89
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleExtractionService.java
  - id: openwiki-source-6e89b5f8c328f7ec4453ba87
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleService.java
  - id: openwiki-source-74146f2d58936b037f62e557
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedPollingService.java
  - id: openwiki-source-dc52751c9213b210ffa4f78c
    resource: repo://src/main/java/org/bartram/myfeeder/service/OpmlImportService.java
  - id: openwiki-source-3fe44905fc0d160960775caa
    resource: repo://src/main/java/org/bartram/myfeeder/service/OpmlService.java
  - id: openwiki-source-e1ca7236dc9fb7545718d969
    resource: repo://src/main/java/org/bartram/myfeeder/service/RetentionService.java
  - id: openwiki-source-adb2558ef832efd6b59c9010
    resource: repo://src/main/resources/db/migration/V1__initial_schema.sql
  - id: openwiki-source-51200a041d438c053e6983d3
    resource: repo://src/main/resources/db/migration/V5__article_extracted_content.sql
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Domain Concepts

This page covers the core **content and collection** domain: feeds, articles, folders, boards, and
integration config. The interest-ranking subsystem (scoring, learned weights, feedback, engagement,
topic suggestions — Flyway `V6`/`V7`) has its own data model and invariants; see
[Interest Ranking Domain Model](interest-ranking.md). This page only documents the two `Article` fields
(`engagement`, `feedback`) that the interest-ranking subsystem populates on read.

## Entities and schema evolution

Flyway migrations tell the story of how the domain grew:

- **`V1__initial_schema.sql`**: `feed` and `article` tables (core RSS reader), plus `integration_config` (generic key/value integration settings, unique per `type`).
- **`V2__folders_boards_and_feed_folder.sql`**: adds `folder` (feed grouping, with `display_order` for drag-to-reorder) and `board`/`board_article` (curated collections a user saves articles into — the "Read Later" board), plus `feed.folder_id`.
- **`V3__article_image_url.sql`**: adds `article.image_url` (thumbnail extracted from feed content).
- **`V4__strip_raindrop_api_token.sql`**: removes a legacy `apiToken` field that used to live inside `integration_config.config` JSON — the token moved to `myfeeder.raindrop.api-token` (env-var-backed config property) instead of being stored in the DB. See [Raindrop Integration](../integrations/raindrop.md). This migration is unusual in that it can't be re-triggered by normal Flyway test startup (see `V4StripRaindropApiTokenMigrationTest` in [Testing Guide](../testing/guide.md) for the pattern used to test it).
- **`V5__article_extracted_content.sql`**: adds `article.extracted_content` TEXT — the cache of readable content extracted from an article's original page for the reader view (see below).
- `V6`/`V7` add the interest-ranking tables (`interest_profile`, `interest_topic`, `article_score`, `article_topic_score`, `article_feedback`, `article_engagement`, `topic_suggestion_dismissal`); those are out of scope here — see [Interest Ranking Domain Model](interest-ranking.md).

### `Feed` (`model/Feed.java` / table `feed`)
Tracks a subscribed source: `url`, `title`, `description`, `siteUrl`, `feedType` (`RSS`/`ATOM`/`JSON_FEED` — `FeedType` enum), `pollIntervalMinutes`, `folderId`, and **poll health state**: `lastPolledAt`, `lastSuccessfulPollAt`, `errorCount`, `lastError`, `etag`, `lastModifiedHeader`. The last four fields exist purely to support conditional GETs and backoff — see [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md).

### `Article` (`model/Article.java` / table `article`)
One article from a feed: `feedId` (FK, cascade delete), `guid` (dedup key, unique with `feedId`), `title`, `url`, `author`, `content`, `summary`, `imageUrl`, `publishedAt`, `fetchedAt`, `read`, `starred`, plus `extractedContent` (the reader-view cache, see below). `content`/`extractedContent` get nulled out together by `RetentionService` after `full-content-days`.

In addition to the persisted columns, `Article` carries several `@Transient` fields that are populated
by service code and only appear in specific responses (they are never written back to the DB via Spring
Data JDBC):

- `interestScore` — the 0-100 blended display score; set on both list and single-article reads, `null` when the article is unscored.
- `interestBreakdown` — the "Why N?" score breakdown; only set on `GET /api/articles/{id}`, omitted from list JSON.
- `feedback` — the caller's stored thumbs vote; only set on `GET /api/articles/{id}` and the feedback endpoints' responses.
- `engagement` — the list of engagement kinds recorded for the article (e.g. opened the original link, starred); an empty array (`[]`) when there is none, only set on `GET /api/articles/{id}` and the feedback endpoints' responses.

`feedback` and `engagement` are both sourced from the interest-ranking subsystem's engagement/feedback
stores (`ArticleFeedbackStore`, `ArticleEngagementStore`) via `ArticleService.findByIdWithBreakdown`; this
page only documents their shape on `Article`. For how engagement is recorded, cleared, and used to drive
topic suggestions, see the engagement/suggestions workflow page (cross-linked from
[Interest Ranking Domain Model](interest-ranking.md)).

**Sort order rule (important, easy to get wrong):** articles are sorted by `COALESCE(published_at, fetched_at)`, **not** by `id`. Batch-fetched articles (e.g. from a bulk OPML import or a feed with a backlog of items) get sequential DB IDs but widely varied publication dates, so `ORDER BY id` does not produce chronological order. `ArticleRepository`'s filtered queries (`findFiltered`/`findFilteredAsc`/`findFilteredBefore`/`findFilteredAfter`) therefore `ORDER BY COALESCE(published_at, fetched_at), id` and use a composite `(COALESCE(published_at, fetched_at), id)` comparison for the cursor predicate, so ties on the same timestamp still paginate deterministically. `ArticleController`/`ArticleService` still expose a single article ID as the cursor (`before`), but `ArticleService.findFiltered` looks up that cursor article's effective date first and passes both the date and the id into the repository query.

**Pagination shape:** all list endpoints return `PaginatedResponse<T>` (`{items, nextCursor}` — the field is `items`, not `articles`). Controllers fetch `limit + 1` rows and delegate the "does another page exist / trim the extra row" logic to `PaginatedResponse.of(fetched, limit, idExtractor)` (`controller/PaginatedResponse.java`) — don't reimplement that trimming logic per-controller. `GET /api/articles` clamps the caller-supplied `limit` to `[1, 100]` (`ArticleController.MAX_LIMIT`) before adding 1 for the look-ahead row, so an out-of-range limit is well-defined rather than an error and the look-ahead can never overflow; `BoardController`'s board-articles listing uses the same `PaginatedResponse.of` pattern.

**Reading pane fetch-by-ID:** the reading pane fetches the selected article directly via `GET /api/articles/{id}` (`useArticle(id)`), not by searching the paginated list query client-side. This avoids the reading pane and the article list disagreeing about filters/sort — a pattern also leaned on by `useKeyboardShortcuts` (see [Architecture Overview](../architecture/overview.md)) to resolve the "current article" on views where the visible list and the hook's list diverge.

#### Reader view: `extracted_content` and `GET /api/articles/{id}/extracted-content`

Many feeds ship only a summary or a dark/content-less page body. `ArticleExtractionService` backs a
reader view that re-derives readable content from the article's *original* page:

```mermaid
sequenceDiagram
    participant UI as ReadingPane
    participant API as ArticleController
    participant Svc as ArticleExtractionService
    participant Fetch as FeedFetcher
    participant R4J as Readability4J
    participant DB as article table

    UI->>API: GET /api/articles/{id}/extracted-content
    API->>Svc: extract(id)
    Svc->>DB: findExtractedContent(id)
    alt cached
        DB-->>Svc: extracted_content
        Svc-->>API: ExtractedContent(title, cached html)
    else not cached
        Svc->>Fetch: fetch(article.url)
        Note right of Fetch: same SSRF guard and size cap as feed polling
        Fetch-->>Svc: raw page bytes + content-type
        Svc->>Svc: decode (header charset, else jsoup detection)
        Svc->>R4J: parse(url, html)
        R4J-->>Svc: extracted content/text/title
        Svc->>DB: saveExtractedContent(id, contentHtml)
        Svc-->>API: ExtractedContent(title, contentHtml)
    end
    API-->>UI: ExtractedContent JSON
```

Key points:

- `GET /api/articles/{id}/extracted-content` is read-through: on first request it fetches the page through
  `FeedFetcher` — the same component feed polling uses, so the SSRF guard, response size cap, and
  User-Agent are all preserved — then extracts readable content with **Readability4J**
  (`net.dankito.readability4j`). The result is cached in `article.extracted_content` (`saveExtractedContent`)
  so subsequent requests just read the cached column.
- Failure modes: article not found → 404 (`NotFoundException`); article has a blank/missing `url` → 400
  (`IllegalArgumentException`); the page fetch fails → 422 (`FeedFetchException`); Readability4J throws or
  produces no usable text → 422 (`FeedParseException`).
- Page bytes are decoded using the HTTP response's declared charset when present, otherwise jsoup's
  BOM/meta-tag detection (`ArticleExtractionService.decode`/`headerCharsetName`).
- `extracted_content` is aged out together with `content` by the same `RetentionService` sweep
  (`clearContentOlderThan`), so a reader-view cache entry has the same lifetime as the raw feed content.
- On the frontend, the ReadingPane auto-enables reader view when an article has no `content`/`summary`,
  and also offers a manual "📖 Reader View" toggle; the extracted HTML (like regular article HTML) is
  sanitized with DOMPurify (`FORBID_TAGS`/`FORBID_ATTR: ['style']`, stripping publisher styling such as
  dark-page themes) before being rendered. See [Architecture Overview](../architecture/overview.md) for
  frontend component detail.

### `Folder` (`model/Folder.java` / table `folder`)
A named grouping of feeds with a user-controlled `displayOrder` (drag-to-reorder in the sidebar). A feed's `folderId` is nullable (`ON DELETE SET NULL`), so deleting a folder ungroups its feeds rather than deleting them.

### `Board` / `BoardArticle` (`model/Board.java`, `BoardArticle.java` / tables `board`, `board_article`)
A board is a named, user-created collection (e.g. "Read Later"); `board_article` is the join table (`UNIQUE(board_id, article_id)` — adding the same article twice is a no-op, see `BoardService.addArticle`). `BoardService.getOrCreateByName` backs the "Read Later" quick-action so it doesn't need a separate creation step in the UI.

### `IntegrationConfig` (`model/IntegrationConfig.java` / table `integration_config`)
Generic per-integration settings row (`type` unique, JSON `config` blob, `enabled` flag). Currently the only consumer is Raindrop.io — see [Raindrop Integration](../integrations/raindrop.md) for how `RaindropConfig` is deserialized from the `config` column and how the token itself is deliberately **not** stored here (V4 migration).

## API surface (by domain)

| Domain | Controller | Base path |
|---|---|---|
| Feed | `FeedController` | `/api/feeds` |
| Article | `ArticleController` | `/api/articles` |
| Folder | `FolderController` | `/api/folders` |
| Board | `BoardController` | `/api/boards` |
| Integration | `IntegrationConfigController` | `/api/integrations` |
| OPML | `OpmlController` | `/api/opml` |

Request bodies are typed records per action (e.g. `FeedUpdateRequest`, `CreateBoardRequest`, `MoveFeedToFolderRequest`, `ArticleStateRequest`, `MarkReadRequest`) rather than raw `Map` — see [Architecture Overview](../architecture/overview.md) for the HTTP-layer conventions and exception-to-status mapping shared by all these controllers.

## Business rules worth remembering

- **Article dedup key is `(feed_id, guid)`**, enforced at the DB level (`UNIQUE (feed_id, guid)`) and checked in `FeedPollingService` (`articleRepository.existsByFeedIdAndGuid`) before insert, so a feed poll never re-inserts an item it has already stored.
- **`read`/`starred` are independent booleans**, both patchable via `PATCH /api/articles/{id}` (`ArticleStateRequest`). "Mark read" also supports bulk operations by article ID list, by feed, or by "older than N days" (`MarkReadRequest`; the UI's `MarkOlderReadDialog` offers 1/3/7/14-day presets).
- **`GET /api/articles/{id}` responses carry `engagement` and `feedback`** alongside the core article fields — `engagement` is always an array (empty when there's none). Both are populated from the interest-ranking subsystem; see [Interest Ranking Domain Model](interest-ranking.md) for how they are produced and stored, and the engagement/suggestions workflow page for the capture/undo lifecycle.
- **OPML import** (`OpmlService` + `OpmlImportService`) has explicit XXE protection in the XML parser (`DocumentBuilderFactory` with `disallow-doctype-decl` and external entity resolution disabled) — preserve this if you touch `OpmlService`'s parsing code. Import matches existing feeds by URL (update in place) and folders by case-insensitive name (create if missing); only newly created feeds publish `FeedSavedEvent`.
