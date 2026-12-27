---
type: Domain Model
title: myfeeder Domain Concepts (Feed, Article, Folder, Board, Integration)
description: Explains the core content/organization data model — Feed, Article, Folder, Board/BoardArticle, IntegrationConfig — their schema, relationships, Flyway migration history through V7, and the business rules around article sort order, cursor pagination, and read/starred/extracted-content state that every API consumer must respect.
resource: src/main/resources/db/migration
tags: [domain-model, database, schema, api]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-cdc24fc3ca0c47ee6972a535
    resource: repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java
  - id: openwiki-source-ddb3b890ea464a84e24378db
    resource: repo://src/main/java/org/bartram/myfeeder/model/Article.java
  - id: openwiki-source-467204ca8042feb6892811eb
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleRepository.java
  - id: openwiki-source-5af9bbadd4381dae61b11d89
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleExtractionService.java
  - id: openwiki-source-c2e8a8c86a70a529e75122d8
    resource: repo://src/main/java/org/bartram/myfeeder/service/ExtractedContent.java
  - id: openwiki-source-e1ca7236dc9fb7545718d969
    resource: repo://src/main/java/org/bartram/myfeeder/service/RetentionService.java
  - id: openwiki-source-b8fd3ecb623fa04fe4d07059
    resource: repo://src/main/resources/db/migration/V4__strip_raindrop_api_token.sql
  - id: openwiki-source-51200a041d438c053e6983d3
    resource: repo://src/main/resources/db/migration/V5__article_extracted_content.sql
  - id: openwiki-source-8122e6795ddabaf3e36c6167
    resource: repo://src/main/resources/db/migration/V6__interest_scoring.sql
  - id: openwiki-source-1bf13317d5c3962a6e27f90d
    resource: repo://src/main/resources/db/migration/V7__engagement.sql
  - id: openwiki-source-0a38e12a0c35c617bfb46793
    resource: repo://src/test/java/org/bartram/myfeeder/repository/V4StripRaindropApiTokenMigrationTest.java
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Domain Concepts

## Entities and schema evolution

Flyway migrations tell the story of how the domain grew:

- **`V1__initial_schema.sql`**: `feed` and `article` tables (core RSS reader), plus `integration_config` (generic key/value integration settings, unique per `type`).
- **`V2__folders_boards_and_feed_folder.sql`**: adds `folder` (feed grouping, with `display_order` for drag-to-reorder) and `board`/`board_article` (curated collections a user saves articles into — see "read later" in `docs/backlog.md`), plus `feed.folder_id`.
- **`V3__article_image_url.sql`**: adds `article.image_url` (thumbnail extracted from feed content).
- **`V4__strip_raindrop_api_token.sql`**: removes a legacy `apiToken` field that used to live inside `integration_config.config` JSON — the token moved to `myfeeder.raindrop.api-token` (env-var-backed config property) instead of being stored in the DB. See [Raindrop Integration](../integrations/raindrop.md). This migration is unusual in that it can't be re-triggered by normal Flyway test startup (migrations only run once per schema); `V4StripRaindropApiTokenMigrationTest` instead inserts a legacy-shaped row (containing `apiToken`) and manually re-executes the V4 `UPDATE` statement against it, then asserts `apiToken` is gone and `collectionId` survives — see [Testing Guide](../testing/guide.md).
- **`V5__article_extracted_content.sql`**: adds `article.extracted_content TEXT` — a cache of the Readability-extracted reader-view HTML for the article's original page (see below).
- **`V6__interest_scoring.sql`**: adds the whole interest-scoring schema in one migration (no later phases add further migrations to it) — `interest_profile` (singleton row), `interest_topic`, `article_score`, `article_topic_score`, `article_feedback`, `article_feedback_topic`. These tables back thumbs-up/down feedback and the "Why N?" score breakdown surfaced on `Article`; their full schema, weights, and scoring rules are documented in [Interest Ranking](interest-ranking.md) rather than here, to keep this page focused on content/organization entities.
- **`V7__engagement.sql`**: adds `article_engagement` (one sticky row per `(article_id, kind)`, `kind IN ('OPEN_ORIGINAL','STAR','BOARD','RAINDROP')`, used to passively track how a user interacted with an article) and `topic_suggestion_dismissal` (one row per article once a topic suggestion on it has been handled, `reason IN ('DISMISSED','TOPIC_CREATED')`) — both detailed in [Interest Ranking](interest-ranking.md).

```mermaid
erDiagram
    FOLDER ||--o{ FEED : groups
    FEED ||--o{ ARTICLE : publishes
    BOARD ||--o{ BOARD_ARTICLE : contains
    ARTICLE ||--o{ BOARD_ARTICLE : "saved as"
    INTEGRATION_CONFIG {
        bigint id
        text type
        text config
        boolean enabled
    }
    ARTICLE {
        bigint id
        bigint feed_id
        text guid
        text content
        text summary
        text extracted_content
        boolean read
        boolean starred
    }
```

### `Feed` (`model/Feed.java` / table `feed`)
Tracks a subscribed source: `url`, `title`, `description`, `siteUrl`, `feedType` (RSS/Atom/JSON — `FeedType` enum), `pollIntervalMinutes`, `folderId`, and **poll health state**: `lastPolledAt`, `lastSuccessfulPollAt`, `errorCount`, `lastError`, `etag`, `lastModifiedHeader`. The last four fields exist purely to support conditional GETs and backoff — see [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md).

### `Article` (`model/Article.java` / table `article`)
One article from a feed: `feedId` (FK, cascade delete), `guid` (dedup key, unique with `feedId`), `title`, `url`, `author`, `content`, `summary`, `imageUrl`, `publishedAt`, `fetchedAt`, `read`, `starred`. The entity also carries `@Transient` (not persisted on the `Article` row itself) fields populated only on specific responses: `interestScore`, `interestBreakdown`, `feedback`, and `engagement` — these are joined in from the interest-scoring and engagement tables described in [Interest Ranking](interest-ranking.md).

`content`/`summary` get nulled out by `RetentionService` after `full-content-days`, and the same cleanup clears `article.extracted_content` in the same `UPDATE` (`ArticleRepository.clearContentOlderThan`), so the cached reader view ages out together with the raw content rather than lingering after it.

**Extracted content (reader view):** `GET /api/articles/{id}/extracted-content` (`ArticleController.extractedContent`) returns an `ExtractedContent(title, contentHtml)` produced by `ArticleExtractionService`. On first request the service fetches the article's original page through `FeedFetcher` (reusing its SSRF guard, size cap, and User-Agent), runs it through `Readability4J` to extract the readable article body, and caches the resulting HTML in `article.extracted_content` via `ArticleRepository.saveExtractedContent`; subsequent requests for the same article are served straight from that cached column (`ArticleRepository.findExtractedContent`) without re-fetching or re-parsing the source page. The service throws `NotFoundException` (404) if the article doesn't exist, `IllegalArgumentException` (400) if it has no URL, and `FeedFetchException`/`FeedParseException` (422) if the page can't be fetched or no readable content can be extracted.

**Sort order rule (important, easy to get wrong):** articles are sorted by `COALESCE(published_at, fetched_at)`, **not** by `id`. Batch-fetched articles (e.g. from a bulk OPML import or a feed with a backlog of items) get sequential DB IDs but widely varied publication dates, so `ORDER BY id` does not produce chronological order. Cursor pagination therefore uses a composite `(published_at, id)` comparison — `ArticleController`/`ArticleService` still expose a single article ID as the cursor, but the service looks up that cursor article's date to build the SQL comparison.

**Pagination shape:** all list endpoints return `PaginatedResponse<T>` (`{items, nextCursor}` — the field is `items`, not `articles`). Controllers fetch `limit + 1` rows and delegate the "does another page exist / trim the extra row" logic to `PaginatedResponse.of(fetched, limit, idExtractor)` (see `controller/PaginatedResponse.java`) — don't reimplement that trimming logic per-controller.

**Reading pane fetch-by-ID:** the reading pane fetches the selected article directly via `GET /api/articles/{id}` (`useArticle(id)`), not by searching the paginated list query client-side. This avoids the reading pane and the article list disagreeing about filters/sort — a pattern also leaned on by `useKeyboardShortcuts` (see [Architecture Overview](../architecture/overview.md)) to resolve the "current article" on views where the visible list and the hook's list diverge.

### `Folder` (`model/Folder.java` / table `folder`)
A named grouping of feeds with a user-controlled `displayOrder` (drag-to-reorder in the sidebar, `c47a2a0`/`4cc1a1b`). A feed's `folderId` is nullable (`ON DELETE SET NULL`), so deleting a folder ungroups its feeds rather than deleting them.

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

Request bodies are typed records per action (e.g. `FeedUpdateRequest`, `CreateBoardRequest`, `MoveFeedToFolderRequest`, `ArticleStateRequest`, `MarkReadRequest`) rather than raw `Map` — see [Architecture Overview](../architecture/overview.md) for the HTTP-layer conventions and exception-to-status mapping shared by all these controllers. Interest-scoring and engagement endpoints (`InterestController`, `InterestRescoreController`, `TopicSuggestionController`, article feedback/engagement routes on `ArticleController`) are covered in [Interest Ranking](interest-ranking.md).

## Business rules worth remembering

- **Article dedup key is `(feed_id, guid)`**, enforced at the DB level and checked in `FeedPollingService` before insert.
- **`read`/`starred` are independent booleans**, both patchable via `PATCH /api/articles/{id}` (`ArticleStateRequest`). "Mark read" also supports bulk operations by article ID list, by feed, or by "older than N days" (`MarkReadRequest` — see `docs/backlog.md` for the UI preset days: 1/3/7/14).
- **`extracted_content` is lazily populated and cached, not pre-fetched**: it stays `NULL` until the first `GET /api/articles/{id}/extracted-content` call for that article, after which it's reused for every subsequent request until retention cleanup clears it.
- **OPML import** (`OpmlService` + `OpmlImportService`) has explicit XXE protection in the XML parser — preserve this if you touch `OpmlService`'s parsing code. Import matches existing feeds by URL (update in place) and folders by case-insensitive name (create if missing); only newly created feeds publish `FeedSavedEvent`.
