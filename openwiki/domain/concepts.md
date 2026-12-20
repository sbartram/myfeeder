---
type: Domain Model
title: myfeeder Domain Concepts (Feed, Article, Folder, Board, Integration)
description: Explains the core data model — Feed, Article, Folder, Board/BoardArticle, IntegrationConfig — their schema, relationships, Flyway migration history, reader-view extraction, and the business rules around article sort order, cursor pagination, and read/starred state that every API consumer must respect.
resource: src/main/resources/db/migration
tags: [domain-model, database, schema, api, reader-view]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-d6d102291b1964678af254e9
    resource: repo://src/main/frontend/src/components/ReadingPane.tsx
  - id: openwiki-source-cdc24fc3ca0c47ee6972a535
    resource: repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java
  - id: openwiki-source-ddb3b890ea464a84e24378db
    resource: repo://src/main/java/org/bartram/myfeeder/model/Article.java
  - id: openwiki-source-c78033cc351517a9d26ceaae
    resource: repo://src/main/java/org/bartram/myfeeder/model/EngagementKind.java
  - id: openwiki-source-467204ca8042feb6892811eb
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleRepository.java
  - id: openwiki-source-5af9bbadd4381dae61b11d89
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleExtractionService.java
  - id: openwiki-source-6e89b5f8c328f7ec4453ba87
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleService.java
  - id: openwiki-source-c2e8a8c86a70a529e75122d8
    resource: repo://src/main/java/org/bartram/myfeeder/service/ExtractedContent.java
  - id: openwiki-source-3fe44905fc0d160960775caa
    resource: repo://src/main/java/org/bartram/myfeeder/service/OpmlService.java
  - id: openwiki-source-e1ca7236dc9fb7545718d969
    resource: repo://src/main/java/org/bartram/myfeeder/service/RetentionService.java
  - id: openwiki-source-51200a041d438c053e6983d3
    resource: repo://src/main/resources/db/migration/V5__article_extracted_content.sql
  - id: openwiki-source-8122e6795ddabaf3e36c6167
    resource: repo://src/main/resources/db/migration/V6__interest_scoring.sql
  - id: openwiki-source-1bf13317d5c3962a6e27f90d
    resource: repo://src/main/resources/db/migration/V7__engagement.sql
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

# Domain Concepts

## Entities and schema evolution

Flyway migrations tell the story of how the domain grew:

- **`V1__initial_schema.sql`**: `feed` and `article` tables (core RSS reader), plus `integration_config` (generic key/value integration settings, unique per `type`).
- **`V2__folders_boards_and_feed_folder.sql`**: adds `folder` (feed grouping, with `display_order` for drag-to-reorder) and `board`/`board_article` (curated collections a user saves articles into — see "read later" in `docs/backlog.md`), plus `feed.folder_id`.
- **`V3__article_image_url.sql`**: adds `article.image_url` (thumbnail extracted from feed content).
- **`V4__strip_raindrop_api_token.sql`**: removes a legacy `apiToken` field that used to live inside `integration_config.config` JSON — the token moved to `myfeeder.raindrop.api-token` (env-var-backed config property) instead of being stored in the DB. See [Raindrop Integration](../integrations/raindrop.md). This migration is unusual in that it can't be re-triggered by normal Flyway test startup (see `V4StripRaindropApiTokenMigrationTest` in [Testing Guide](../testing/guide.md) for the pattern used to test it).
- **`V5__article_extracted_content.sql`**: adds `article.extracted_content TEXT`, a cache of the reader-view HTML extracted from the article's original page (see [Reader-view extraction](#reader-view-extraction-articleextractionservice) below).
- **`V6__interest_scoring.sql`** and **`V7__engagement.sql`**: add the interest-scoring and engagement-capture schema (`interest_profile`, `interest_topic`, `article_engagement`, `topic_suggestion_dismissal`, and related scoring/feedback tables). These are the InterestProfile/InterestTopic/ArticleScore/ArticleFeedback/ArticleEngagement domain and are documented in full on [Interest Scoring Model](interest-scoring-model.md) rather than here.

### `Feed` (`model/Feed.java` / table `feed`)
Tracks a subscribed source: `url`, `title`, `description`, `siteUrl`, `feedType` (RSS/Atom/JSON — `FeedType` enum), `pollIntervalMinutes`, `folderId`, and **poll health state**: `lastPolledAt`, `lastSuccessfulPollAt`, `errorCount`, `lastError`, `etag`, `lastModifiedHeader`. The last four fields exist purely to support conditional GETs and backoff — see [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md).

### `Article` (`model/Article.java` / table `article`)
One article from a feed: `feedId` (FK, cascade delete), `guid` (dedup key, unique with `feedId`), `title`, `url`, `author`, `content`, `summary`, `imageUrl`, `publishedAt`, `fetchedAt`, `read`, `starred`, and `extractedContent` (the reader-view cache, added in V5 — exposed through its own endpoint, not as a JSON field on `Article` itself). `content`/`summary`/`extracted_content` all get nulled out together by `RetentionService` once an article is older than `full-content-days` (see below).

The `Article` model also carries four `@Transient` fields that are populated only on specific reads and are otherwise omitted from JSON: `interestScore`, `interestBreakdown`, `feedback`, and `engagement`. See [Interest Scoring Model](interest-scoring-model.md) for what these represent; this page only tracks where they are (and aren't) populated.

**Sort order rule (important, easy to get wrong):** articles are sorted by `COALESCE(published_at, fetched_at)`, **not** by `id`. Batch-fetched articles (e.g. from a bulk OPML import or a feed with a backlog of items) get sequential DB IDs but widely varied publication dates, so `ORDER BY id` does not produce chronological order. Cursor pagination therefore uses a composite `(published_at, id)` comparison (`ArticleRepository.findFilteredBefore`/`findFilteredAfter`) — `ArticleController`/`ArticleService` still expose a single article ID as the cursor, but the service looks up that cursor article's date to build the SQL comparison.

**Pagination shape:** all list endpoints return `PaginatedResponse<T>` (`{items, nextCursor}` — the field is `items`, not `articles`). Controllers fetch `limit + 1` rows and delegate the "does another page exist / trim the extra row" logic to `PaginatedResponse.of(fetched, limit, idExtractor)` (see `controller/PaginatedResponse.java`) — don't reimplement that trimming logic per-controller.

**Reading pane fetch-by-ID:** the reading pane fetches the selected article directly via `GET /api/articles/{id}` (`useArticle(id)`), not by searching the paginated list query client-side. This avoids the reading pane and the article list disagreeing about filters/sort — a pattern also leaned on by `useKeyboardShortcuts` (see [Architecture Overview](../architecture/overview.md)) to resolve the "current article" on views where the visible list and the hook's list diverge.

**`GET /api/articles/{id}` carries more than list responses.** `ArticleService.findByIdWithBreakdown` — used only by the single-article endpoint and the feedback endpoints — populates `interestScore`/`interestBreakdown` from the blend CTE, `feedback` (the stored thumbs vote, `null` when there is none), and `engagement` (the list of `EngagementKind` values the user has triggered for that article — `OPEN_ORIGINAL`, `STAR`, `BOARD`, `RAINDROP` — `[]` when there are none). List endpoints (`GET /api/articles`, `GET /api/articles/priority`) use plain `findFiltered`/scoring paths that never set `feedback` or `engagement`, so those fields are always absent from list JSON. See [Interest Scoring Model](interest-scoring-model.md) for what the score, breakdown, feedback, and engagement values mean and how they're computed/recorded.

### `Folder` (`model/Folder.java` / table `folder`)
A named grouping of feeds with a user-controlled `displayOrder` (drag-to-reorder in the sidebar, `c47a2a0`/`4cc1a1b`). A feed's `folderId` is nullable (`ON DELETE SET NULL`), so deleting a folder ungroups its feeds rather than deleting them.

### `Board` / `BoardArticle` (`model/Board.java`, `BoardArticle.java` / tables `board`, `board_article`)
A board is a named, user-created collection (e.g. "Read Later"); `board_article` is the join table (`UNIQUE(board_id, article_id)` — adding the same article twice is a no-op, see `BoardService.addArticle`). `BoardService.getOrCreateByName` backs the "Read Later" quick-action so it doesn't need a separate creation step in the UI.

### `IntegrationConfig` (`model/IntegrationConfig.java` / table `integration_config`)
Generic per-integration settings row (`type` unique, JSON `config` blob, `enabled` flag). Currently the only consumer is Raindrop.io — see [Raindrop Integration](../integrations/raindrop.md) for how `RaindropConfig` is deserialized from the `config` column and how the token itself is deliberately **not** stored here (V4 migration).

## Reader-view extraction (`ArticleExtractionService`)

Many feeds publish only a short summary, or an article's own page renders poorly in the app's theme (dark backgrounds, intrusive styling). myfeeder's "reader view" extracts a clean, readable version of the article's original page on demand:

```mermaid
sequenceDiagram
    participant UI as ReadingPane (frontend)
    participant API as ArticleController
    participant Svc as ArticleExtractionService
    participant Fetch as FeedFetcher
    participant R4J as Readability4J
    participant DB as article.extracted_content

    UI->>API: GET /api/articles/{id}/extracted-content
    API->>Svc: extract(id)
    Svc->>DB: findExtractedContent(id)
    alt cached
        DB-->>Svc: contentHtml
        Svc-->>API: ExtractedContent(title, contentHtml)
    else not cached
        Svc->>Fetch: fetch(article.url)
        Fetch-->>Svc: FetchResult (bytes, content-type)
        Svc->>Svc: decode via Jsoup (charset header or BOM/meta detection)
        Svc->>R4J: new Readability4J(url, html).parse()
        R4J-->>Svc: extracted content/title/text
        Svc->>DB: saveExtractedContent(id, contentHtml)
        Svc-->>API: ExtractedContent(title, contentHtml)
    end
    API-->>UI: 200 ExtractedContent (or 404/400/422)
    UI->>UI: DOMPurify.sanitize(contentHtml, {FORBID_TAGS:['style'], FORBID_ATTR:['style']})
```

Backend (`service/ArticleExtractionService.java`):
- `GET /api/articles/{id}/extracted-content` (`ArticleController`) calls `ArticleExtractionService.extract(articleId)`.
- The first request fetches the article's original page through `FeedFetcher` — reusing its SSRF guard, size cap, and User-Agent rather than opening a second, less-guarded HTTP path — decodes the bytes (HTTP header charset if declared, else Jsoup's BOM/meta-tag detection), and runs `net.dankito.readability4j.Readability4J` to extract the readable `content`/`textContent`/`title`.
- The extracted HTML is cached in `article.extracted_content` via `ArticleRepository.saveExtractedContent`; subsequent requests for the same article are served from that cache (`ArticleRepository.findExtractedContent`) without re-fetching or re-parsing.
- Failure modes are deliberate HTTP statuses: missing article → `NotFoundException` (404), article with no URL → `IllegalArgumentException` (400), page fetch failure → `FeedFetchException` (422), and no extractable content (blank/null Readability4J result) → `FeedParseException` (422).
- `RetentionService.cleanupOldContent()` (scheduled via `myfeeder.retention.cleanup-cron`) nulls `content`, `summary`, and `extracted_content` together once `fetched_at` is older than `myfeeder.retention.full-content-days` — the reader-view cache ages out on the same schedule as the raw feed content, not separately, so an aged-out article's reader view is re-fetched and re-extracted from scratch on next request.

Frontend (`ReadingPane.tsx`):
- Reader view defaults to **auto**: `readerViewChoice` starts `null`, and the pane computes `readerView = readerViewChoice ?? (!!article && !hasFeedContent)` — i.e. it auto-enables only when the feed supplied neither `content` nor `summary` for the article.
- A **manual toggle** button ("📖 Reader View" / "📖 Feed View") lets the user override the auto choice for the currently open article; the override resets back to auto whenever a different article is selected (`useEffect` keyed on `article?.id`).
- `useExtractedArticle(article?.id, readerView)` (in `hooks/useArticles.ts`) only calls the extraction endpoint while `readerView` is true, so feed-view reads never trigger a fetch/extract.
- Whichever HTML is shown — the feed's own `content`/`summary`, or the extracted `contentHtml` — is sanitized with `DOMPurify.sanitize` before being rendered via `dangerouslySetInnerHTML`. Reader-view HTML additionally forbids `style` tags/attributes (`FORBID_TAGS: ['style'], FORBID_ATTR: ['style']`) so publisher styling (e.g. dark backgrounds) is stripped and the app's own theme applies; feed-view HTML is sanitized with DOMPurify defaults only.

## API surface (by domain)

| Domain | Controller | Base path |
|---|---|---|
| Feed | `FeedController` | `/api/feeds` |
| Article | `ArticleController` | `/api/articles` |
| Folder | `FolderController` | `/api/folders` |
| Board | `BoardController` | `/api/boards` |
| Integration | `IntegrationConfigController` | `/api/integrations` |
| OPML | `OpmlController` | `/api/opml` |

Request bodies are typed records per action (e.g. `FeedUpdateRequest`, `CreateBoardRequest`, `MoveFeedToFolderRequest`, `ArticleStateRequest`, `MarkReadRequest`) rather than raw `Map` — see [Architecture Overview](../architecture/overview.md) for the HTTP-layer conventions and exception-to-status mapping shared by all these controllers. The interest-scoring and engagement-capture endpoints (`InterestController`, `InterestRescoreController`, `TopicSuggestionController`, article `/feedback` and `/engagement/*`) are documented on [Interest Scoring Model](interest-scoring-model.md).

## Business rules worth remembering

- **Article dedup key is `(feed_id, guid)`**, enforced at the DB level and checked in `FeedPollingService` before insert.
- **`read`/`starred` are independent booleans**, both patchable via `PATCH /api/articles/{id}` (`ArticleStateRequest`). "Mark read" also supports bulk operations by article ID list, by feed, or by "older than N days" (`MarkReadRequest` — see `docs/backlog.md` for the UI preset days: 1/3/7/14).
- **OPML import** (`OpmlService` + `OpmlImportService`) has explicit XXE protection in the XML parser (`disallow-doctype-decl`, external general/parameter entities disabled, secure processing enabled) — preserve this if you touch `OpmlService`'s parsing code. Import matches existing feeds by URL (update in place) and folders by case-insensitive name (create if missing); only newly created feeds publish `FeedSavedEvent`.
