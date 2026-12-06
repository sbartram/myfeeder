---
type: Workflow
title: Feed Lifecycle Workflow (Subscribe, Poll, Backoff, Retention, Reader View)
description: End-to-end walk-through of subscribing a feed, event-driven scheduling, polling with conditional requests and dedup, the self-adjusting backoff interval, retention cleanup, and the reader-view/content-extraction path that reuses the same fetch pipeline.
tags: [workflow, scheduling, polling, events, ssrf, retention, reader-view]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-2a9daaac1604f238ef4c63fb
    resource: repo://build.gradle.kts
  - id: openwiki-source-cdc24fc3ca0c47ee6972a535
    resource: repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java
  - id: openwiki-source-1f9e2cb53a6eac922be73dec
    resource: repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java
  - id: openwiki-source-3fc6a75fee36d9e5cebafb69
    resource: repo://src/main/java/org/bartram/myfeeder/parser/FeedParser.java
  - id: openwiki-source-467204ca8042feb6892811eb
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleRepository.java
  - id: openwiki-source-f645bebddc8435267a067d4f
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java
  - id: openwiki-source-5af9bbadd4381dae61b11d89
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleExtractionService.java
  - id: openwiki-source-92b6e647240c8425fe97dcaa
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedFetcher.java
  - id: openwiki-source-74146f2d58936b037f62e557
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedPollingService.java
  - id: openwiki-source-dfb755641f905ce59b84925b
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedService.java
  - id: openwiki-source-0ca4313738bd1faeedf7586c
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedUrlValidator.java
  - id: openwiki-source-de3e8d1e24d1b39e66e69043
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java
  - id: openwiki-source-e1ca7236dc9fb7545718d969
    resource: repo://src/main/java/org/bartram/myfeeder/service/RetentionService.java
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Feed Lifecycle Workflow

This is the core business process of myfeeder: get new articles from subscribed feeds into the database reliably, without hammering slow or broken feeds, and let readers view extracted article content from the same hardened fetch path.

## 1. Subscribe

`FeedService.subscribe(feedUrl, folderId)`:
1. Calls `FeedFetcher.fetch(url)` — an **unconditional** GET (see [Architecture Overview](../architecture/overview.md) on `FeedFetcher` being the single fetch path; never call a raw `RestClient` for feed or article content).
2. Parses the response with `FeedParser` (ROME for RSS/Atom, Jackson for JSON Feed) into a `ParsedFeed`. `FeedParser.parse` throws `FeedParseException` (→422, via `GlobalExceptionHandler`) if the result has no title **and** no articles — this guards against "200 OK with garbage" responses that would otherwise violate the `feed.title NOT NULL` constraint.
3. Saves a new `Feed` row with `pollIntervalMinutes` from `myfeeder.polling.default-interval-minutes`.
4. Publishes `FeedSavedEvent(saved)` via `ApplicationEventPublisher` — this is what actually schedules polling (see step 2).

`OpmlImportService.importOpml` follows the same "create feed → publish `FeedSavedEvent`" pattern per new feed when bulk-importing an OPML file (existing feeds by URL are updated in place, not re-published).

`FeedService.update` re-publishes `FeedSavedEvent` after any edit (e.g. a changed `pollIntervalMinutes`), so the scheduler always re-registers against the latest row.

## 2. `FeedFetcher` / `FeedUrlValidator`: the one hardened fetch path

<!-- openwiki: broken internal link [#6-reader-view--content-extraction] heading anchor "6-reader-view--content-extraction" does not exist in /openwiki/workflows/feed-lifecycle.md. Fix the href or restore the target, then delete this comment. -->
`FeedFetcher` is the single component allowed to make outbound HTTP calls for feed documents (and, as described in [§6](#6-reader-view--content-extraction), for original article pages too). It is deliberately narrow:

- **SSRF guard.** Every `fetch(...)` call first runs the URL through `FeedUrlValidator.validate`, which requires an `http`/`https` scheme, resolves the host, and rejects any address that is loopback, link-local, RFC1918 site-local, any-local (`0.0.0.0`), multicast, IPv6 unique-local (`fc00::/7`, not covered by `isSiteLocalAddress`), CGNAT (`100.64.0.0/10`), the IPv4 limited-broadcast address, or an IPv4-mapped IPv6 address wrapping any of the above. A violation throws `IllegalArgumentException` → mapped to **400**. This stops a subscribed/malicious feed URL (or an article URL extracted from feed content) from steering the server at internal targets such as the database, in-cluster services, or a cloud metadata endpoint. Known accepted gaps (documented in the validator itself, acceptable for a single-user LAN deployment): DNS rebinding/TOCTOU between validation and the `RestClient`'s own connection-time resolution, and redirects not being re-validated per hop.
- **Body size cap.** The response body is read with `readNBytes(maxFeedBytes + 1)` against `DEFAULT_MAX_FEED_BYTES` (10 MiB); exceeding it throws `FeedFetchException` → mapped to **422**. This bounds heap use so a huge or streaming response can't OOM the process.
- **Conditional requests.** `fetch(url, etag, lastModified)` sets `If-None-Match`/`If-Modified-Since` when those are non-null; a 304 response short-circuits to `FetchResult.notModified304()`. Any other 4xx/5xx status throws `FeedFetchException` (→422). `fetch(url)` is the unconditional one-argument overload used at subscribe time and by `ArticleExtractionService`.
- **Raw bytes out, charset resolution deferred.** `FeedFetcher` returns the body as raw bytes plus the `Content-Type` header; it does **not** decode text itself. `FeedParser` resolves the charset for XML feeds following HTTP semantics: an explicit `charset=` in `Content-Type` wins; otherwise ROME's `XmlReader` raw-mode detection runs (BOM, then the XML prolog's `encoding=`, then UTF-8). JSON feeds are UTF-8 by spec and Jackson auto-detects the UTF family. The reader-view path (`ArticleExtractionService`) does its own analogous charset resolution via jsoup (header charset, else jsoup's BOM/meta-tag detection) since the payload there is HTML, not a feed.

Any new code that needs to fetch a feed URL or an article's original page **must** go through `FeedFetcher` — adding a direct `RestClient`/`HttpClient` call anywhere else reintroduces the SSRF and resource-exhaustion risks this component exists to close.

## 3. Event-driven scheduling

**Never call `FeedPollingScheduler.registerFeed`/`cancelFeed` directly from new feed-mutating code.** Publish `FeedSavedEvent` or `FeedDeletedEvent` instead — this decouples the scheduler from the services that own `Feed` persistence.

`FeedPollingScheduler` listens with:
```java
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
```
on both `onFeedSaved`/`onFeedDeleted`. `AFTER_COMMIT` ensures the scheduler only reacts once the feed row is actually durable; `fallbackExecution = true` makes it still fire in non-transactional contexts (e.g. tests without a transaction). On app startup, `onStartup()` (`@EventListener(ApplicationReadyEvent.class)`) registers every existing feed from `feedRepository.findAll()`.

`registerFeed` computes an **effective interval** (see backoff below) and schedules `pollAndAdjust` via `TaskScheduler.scheduleAtFixedRate`.

```mermaid
sequenceDiagram
    participant Svc as FeedService
    participant Pub as ApplicationEventPublisher
    participant Sch as FeedPollingScheduler
    participant Task as TaskScheduler

    Svc->>Svc: save Feed row (in transaction)
    Svc->>Pub: publishEvent(FeedSavedEvent)
    Note over Pub,Sch: delivered AFTER_COMMIT
    Pub->>Sch: onFeedSaved(event)
    Sch->>Sch: cancelFeed(id) (idempotent)
    Sch->>Sch: computeEffectiveInterval(feed)
    Sch->>Task: scheduleAtFixedRate(pollAndAdjust, interval)
```

## 4. Poll + dedup

`FeedPollingService.pollFeed(feedId)`:
1. Conditional fetch via `FeedFetcher.fetch(url, etag, lastModifiedHeader)` — sends `If-None-Match`/`If-Modified-Since`. A 304 short-circuits (just updates `lastPolledAt`, saves, and returns).
2. On 200, re-parses with `FeedParser` and **dedups articles by `(feed_id, guid)`** using `articleRepository.existsByFeedIdAndGuid` before inserting — this is the mechanism that prevents duplicate articles across polls.
3. On success: `errorCount` resets to 0, `lastError` is cleared, `lastSuccessfulPollAt` is updated, and the feed row is saved.
4. On any exception: `errorCount` increments and `lastError` is recorded (`e.toString()`), `lastPolledAt` is updated, but the exception is swallowed (logged at `warn`, not rethrown) — a single bad poll never crashes the scheduler thread.

New articles trigger interest scoring: after a successful poll inserts one or more articles, `FeedPollingService` publishes `ArticlesIngestedEvent(feedId, newIds)` in its own try/catch (so a scoring-side failure can never flow back into the error-count bookkeeping above). `InterestScoringListener` consumes it (`@TransactionalEventListener(AFTER_COMMIT, fallbackExecution = true)`) and hands the ids to `ScoringQueue.submitIngested`, which feeds the scoring pipeline — see [Interest Scoring Pipeline](interest-scoring-pipeline.md) for what happens after ingestion.

## 5. Backoff — the interval self-adjusts after every poll

After `pollFeed` returns (success or failure), `FeedPollingScheduler.pollAndAdjust` **re-reads the feed's current error state from the DB** and recomputes the effective interval via `computeEffectiveInterval`:

- If `errorCount >= backoffThreshold` (default 5), the interval is `pollIntervalMinutes * 2^min(errorCount / backoffThreshold, 30)` (using `long` arithmetic so repeated doubling can't overflow into a negative `Duration`, which would make `scheduleAtFixedRate` throw and crash startup for a feed with many accumulated errors), capped at `maxIntervalMinutes` (default 1440 = 24h).
- Otherwise, the interval is just the feed's configured `pollIntervalMinutes`.

If the desired interval differs from the currently scheduled one, the task is cancelled and replaced with a new `scheduleAtFixedRate` starting one full interval from now. This means backoff **engages progressively** as a feed keeps failing, and **clears immediately** once it succeeds again — without ever needing an external cron sweep. The interval re-evaluation itself is wrapped in a try/catch that logs a warning and keeps the current schedule on failure, so a transient DB blip during re-evaluation can't silently unschedule a feed.

There's an inherent, accepted race: a concurrent external `registerFeed`/`cancelFeed` (e.g. the user edits the feed at the same moment a poll completes) could in theory conflict with this self-replacement; worst case is redundant polling until the feed is next edited or deleted. The code comment in `FeedPollingScheduler` explicitly accepts this as fine for a single-user deployment.

```mermaid
stateDiagram-v2
    [*] --> Healthy
    Healthy --> Healthy: poll succeeds (errorCount=0, interval=pollIntervalMinutes)
    Healthy --> Backing_off: errorCount reaches backoffThreshold
    Backing_off --> Backing_off: poll fails again (interval doubles, capped at maxIntervalMinutes)
    Backing_off --> Healthy: poll succeeds (errorCount reset to 0, interval restored immediately)
    Healthy --> [*]: FeedDeletedEvent / NotFoundException mid-poll
    Backing_off --> [*]: FeedDeletedEvent / NotFoundException mid-poll
```

## 6. Deletion

`FeedService.delete(id)` deletes the row (cascades to articles via FK `ON DELETE CASCADE` — see [Domain Concepts](../domain/concepts.md)) and publishes `FeedDeletedEvent(id)`, which the scheduler uses to cancel the scheduled task. `FeedPollingScheduler.pollAndAdjust` also self-cancels if `pollFeed` throws `NotFoundException` (feed deleted mid-flight, between the scheduled trigger and the repository lookup).

## 7. Reader view / content extraction

`GET /api/articles/{id}/extracted-content` (`ArticleController.extractedContent`) serves a "reader view" of an article's original page for sources whose feed content is thin, dark-styled, or otherwise unreadable in the app's own UI. The whole path is handled by `ArticleExtractionService.extract(articleId)`:

1. Looks up the `Article`; 404 (`NotFoundException`) if missing, 400 (`IllegalArgumentException`) if it has no `url`.
2. Checks the cache: `articleRepository.findExtractedContent(id)` reads the `article.extracted_content` column; if non-null, it's returned immediately alongside the article's stored title — no network call on cache hit.
3. On a cache miss, it calls **`FeedFetcher.fetch(article.getUrl())`** — the same unconditional-fetch entrypoint used at subscribe time, so the extraction path is covered by the identical SSRF guard (`FeedUrlValidator`) and 10 MiB body cap as feed polling. There is no separate/raw `RestClient` for article pages.
4. The fetched bytes are decoded to HTML via jsoup (`Jsoup.parse(InputStream, charsetName, baseUri)`), using the response's header charset when declared, else jsoup's own BOM/meta-tag detection.
5. The HTML is parsed with **Readability4J** (`new Readability4J(url, html).parse()`). If extraction throws, or if the result has no content/text (`contentHtml == null || textContent == null || textContent.isBlank()`), a `FeedParseException` is thrown → mapped to **422**, same status family as a feed parse failure.
6. On success, the extracted HTML is cached via `articleRepository.saveExtractedContent(id, contentHtml)` into `article.extracted_content`, and an `ExtractedContent(title, contentHtml)` is returned (falling back to the article's existing title if Readability4J didn't find one).

`article.extracted_content` ages out the same way as the feed-sourced `content`/`summary` columns: `RetentionService.cleanupOldContent()` clears all three together (`UPDATE article SET content = NULL, extracted_content = NULL WHERE fetched_at < :cutoff AND (content IS NOT NULL OR extracted_content IS NOT NULL)`), so a reader-view extraction is re-fetched and re-extracted on demand after the retention window, just like feed content is dropped and never re-synthesized.

**Rule of thumb for this codebase: never fetch feed or article content with a raw `RestClient` — always go through `FeedFetcher`,** whether the caller is `FeedService` (subscribe), `FeedPollingService` (poll), or `ArticleExtractionService` (reader view).

## 8. Retention (separate, unrelated cron)

`RetentionService.cleanupOldContent()` is a plain `@Scheduled(cron = myfeeder.retention.cleanup-cron)` job (default daily at 03:00) that clears the `content` and `extracted_content` columns (`summary` is left alone) on articles older than `full-content-days` (default 30), via `articleRepository.clearContentOlderThan`. This is independent of the polling/backoff mechanism above — it only trims stored content, it does not delete rows or unschedule anything.

## What to watch out for when changing this

- Any new code path that creates/updates/deletes a `Feed` must publish the corresponding event — don't add a second way to register/cancel scheduled polling.
- `computeEffectiveInterval` lives only in `FeedPollingScheduler`; if you change backoff math, there's exactly one place to change it.
- Any new code that fetches a feed or an article's original page must go through `FeedFetcher`, not a raw `RestClient`/`HttpClient` — that is the only place the SSRF guard and size cap are enforced.
- `FeedParser.parse` rejects an all-empty result (no title and no articles) with `FeedParseException`; don't special-case "feed had zero items" differently from "feed didn't parse" unless the feed actually produced a title.
- `rome-modules:2.1.0` (separate artifact from `rome`) supplies Media RSS/iTunes/GeoRSS namespace support; `FeedParser.extractImageUrl` reads it via `entry.getModule(MediaEntryModule.URI)`.
- New articles publish `ArticlesIngestedEvent`; if you add another ingestion path (e.g. a manual re-import), publish it too or new articles silently won't be scored — see [Interest Scoring Pipeline](interest-scoring-pipeline.md).
- Tests: `FeedPollingSchedulerTest`, `FeedPollingServiceTest`, `FeedServiceTest`, `FeedFetcherTest`, `FeedUrlValidatorTest`, `FeedParserTest`, `ArticleExtractionServiceTest`, `RetentionServiceTest`, `OpmlImportServiceTest` — see [Testing Guide](../testing/guide.md).
