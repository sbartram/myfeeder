---
type: Workflow
title: Feed Lifecycle Workflow (Subscribe, Poll, Backoff, Retention)
description: Walks through how a feed is subscribed, scheduled, polled on a recurring basis with error backoff, kept in sync via application events on save/delete, and eventually has old article content cleared by the retention job — including the FeedUrlValidator SSRF guard, FeedFetcher body-size cap, and FeedParser charset resolution on the single fetch path.
resource: src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java
tags: [workflow, scheduling, polling, events, security]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-1f9e2cb53a6eac922be73dec
    resource: repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java
  - id: openwiki-source-3fc6a75fee36d9e5cebafb69
    resource: repo://src/main/java/org/bartram/myfeeder/parser/FeedParser.java
  - id: openwiki-source-f645bebddc8435267a067d4f
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java
  - id: openwiki-source-92b6e647240c8425fe97dcaa
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedFetcher.java
  - id: openwiki-source-74146f2d58936b037f62e557
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedPollingService.java
  - id: openwiki-source-0ca4313738bd1faeedf7586c
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedUrlValidator.java
  - id: openwiki-source-de3e8d1e24d1b39e66e69043
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Feed Lifecycle Workflow

This is the core business process of myfeeder: get new articles from subscribed feeds into the database reliably, without hammering slow or broken feeds, and without letting a caller-supplied feed URL turn the server into an SSRF proxy.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
    A["FeedService.subscribe"] -->|FeedFetcher.fetch unconditional| B["FeedUrlValidator.validate"]
    B -->|rejects non-public / non-http(s)| X["IllegalArgumentException -> 400"]
    B --> C["FeedParser.parse"]
    C --> D["Feed row saved"]
    D -->|FeedSavedEvent, AFTER_COMMIT| E["FeedPollingScheduler.registerFeed"]
    E --> F["scheduleAtFixedRate(pollAndAdjust, computeEffectiveInterval)"]
    F --> G["FeedPollingService.pollFeed"]
    G -->|conditional fetch: ETag / If-Modified-Since| H["FeedFetcher.fetch"]
    H -->|304| I["update lastPolledAt only"]
    H -->|200, dedup by feed_id+guid| J["new Article rows"]
    J -->|ArticlesIngestedEvent| K["InterestScoringListener -> ScoringQueue.submitIngested"]
    G --> L["re-read errorCount, computeEffectiveInterval"]
    L -->|interval changed| F
    M["FeedService.delete"] -->|FeedDeletedEvent| N["FeedPollingScheduler.cancelFeed"]
    O["RetentionService.cleanupOldContent (cron, independent)"] --> P["clear content/summary older than full-content-days"]
```

## 1. Subscribe

`FeedService.subscribe(feedUrl, folderId)` ([FeedService.java](../../src/main/java/org/bartram/myfeeder/service/FeedService.java#L35-L51)):
1. Calls `FeedFetcher.fetch(url)` — an **unconditional** GET (see [Architecture Overview](../architecture/overview.md) on `FeedFetcher` being the single fetch path). Before any network I/O, `FeedFetcher.fetch` runs the URL through `FeedUrlValidator.validate` (see the SSRF guard below).
2. Parses the response with `FeedParser` (ROME for RSS/Atom, Jackson for JSON Feed) into a `ParsedFeed`. `FeedParser.parse` throws `FeedParseException` (→422) if the result has no title and no articles — this guards against "200 OK with garbage" responses that would otherwise violate the `feed.title NOT NULL` constraint ([FeedParser.java#L41-L59](../../src/main/java/org/bartram/myfeeder/parser/FeedParser.java#L41-L59)).
3. Saves a new `Feed` row with `pollIntervalMinutes` from `myfeeder.polling.default-interval-minutes` (default 15; [application.yaml#L22-L25](../../src/main/resources/application.yaml#L22-L25)).
4. Publishes `FeedSavedEvent(saved)` via `ApplicationEventPublisher` — this is what actually schedules polling (see step 2).

`OpmlImportService.importOpml` follows the same "create feed → publish `FeedSavedEvent`" pattern per new feed when bulk-importing an OPML file (existing feeds by URL are updated in place, not re-published).

## 2. SSRF guard and body-size cap on the single fetch path

`FeedFetcher` is the single HTTP fetch path for both subscribe (unconditional GET) and poll (conditional GET), and it enforces two safety checks before and during every request ([FeedFetcher.java#L17-L47](../../src/main/java/org/bartram/myfeeder/service/FeedFetcher.java#L17-L47)):

- **SSRF guard** — `FeedUrlValidator.validate(url)` runs first. It requires an `http`/`https` scheme and resolves the host via DNS, rejecting the request (`IllegalArgumentException`, mapped to 400) if any resolved address is loopback, link-local, RFC1918/site-local, any-local (`0.0.0.0`), or multicast; it also explicitly blocks IPv6 unique-local (`fc00::/7`, not covered by `isSiteLocalAddress`), IPv4-mapped IPv6 addresses (re-checked against the embedded IPv4), CGNAT (`100.64.0.0/10`), and the limited broadcast address `255.255.255.255` ([FeedUrlValidator.java#L50-L130](../../src/main/java/org/bartram/myfeeder/service/FeedUrlValidator.java#L50-L130)). This stops a subscribed feed URL from steering the server at internal targets such as the database, in-cluster services, or a cloud metadata endpoint.
  - **Accepted limitations**, documented in the validator itself and treated as fine for a single-user LAN deployment: DNS rebinding/TOCTOU (the validator resolves and checks the host, but `RestClient` resolves again when it connects, so a host whose DNS answer changes between the two lookups can slip through), and redirects are not re-validated per hop, so a permitted URL may redirect to a blocked one ([FeedUrlValidator.java#L17-L26](../../src/main/java/org/bartram/myfeeder/service/FeedUrlValidator.java#L17-L26)).
- **Body-size cap** — `FeedFetcher` reads at most `DEFAULT_MAX_FEED_BYTES + 1` bytes (10 MiB, `10 * 1024 * 1024`) from the response body; if the body is larger, it throws `FeedFetchException`, which `GlobalExceptionHandler` maps to HTTP 422 ([FeedFetcher.java#L19-L20](../../src/main/java/org/bartram/myfeeder/service/FeedFetcher.java#L19-L20), [#L67-L73](../../src/main/java/org/bartram/myfeeder/service/FeedFetcher.java#L67-L73), [GlobalExceptionHandler.java#L29-L30](../../src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L29-L30)). This bounds heap usage so one huge or streaming response can't exhaust memory. A 4xx/5xx HTTP status from the remote server is likewise mapped to `FeedFetchException`/422, and 304 short-circuits to `FetchResult.notModified304()` without reading a body.

`FetchResult` carries the raw, undecoded transport bytes plus the raw `Content-Type` header; charset decoding is deliberately left to `FeedParser`, not done in `FeedFetcher` ([FetchResult.java#L1-L13](../../src/main/java/org/bartram/myfeeder/service/FetchResult.java#L1-L13)).

## 3. Charset resolution in FeedParser

`FeedParser.parse(rawContent, contentType)` decodes XML feeds (RSS/Atom) in this priority order ([FeedParser.java#L36-L59](../../src/main/java/org/bartram/myfeeder/parser/FeedParser.java#L36-L59), [#L92-L102](../../src/main/java/org/bartram/myfeeder/parser/FeedParser.java#L92-L102)):

1. **Explicit charset in the `Content-Type` header wins.** If the header contains `charset=`, ROME's `XmlReader` is constructed in HTTP-aware mode with that header so the declared charset is honored.
2. **Otherwise, BOM/XML-prolog detection via ROME's `XmlReader`** in "raw" mode: it inspects the byte-order mark, then falls back to the `<?xml ... encoding=...?>` prolog.
3. **Otherwise, UTF-8.**

The code deliberately avoids RFC 3023's HTTP-mode default of `us-ascii` for `text/xml` without an explicit charset, because that would mojibake multi-byte characters — this is why raw mode (not HTTP mode) is used whenever the header lacks a charset. JSON Feed documents are treated as UTF-8 by spec, with Jackson auto-detecting the UTF family from the raw bytes; feed-type sniffing itself (`detectFeedType`) reads the bytes as ISO-8859-1 purely to find ASCII markers (`{`, `<feed`, the Atom namespace), which works regardless of the document's real encoding because ISO-8859-1 maps every byte to a character ([FeedParser.java#L61-L70](../../src/main/java/org/bartram/myfeeder/parser/FeedParser.java#L61-L70)). This charset-resolution order supersedes any simpler prior handling that decoded bytes with a single fixed or header-only charset.

## 4. Event-driven scheduling

**Never call `FeedPollingScheduler.registerFeed`/`cancelFeed` directly from new feed-mutating code.** Publish `FeedSavedEvent` or `FeedDeletedEvent` instead — this decouples the scheduler from services that create/update/delete feeds.

`FeedPollingScheduler` listens with:
```java
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
```
on both `onFeedSaved`/`onFeedDeleted` ([FeedPollingScheduler.java#L42-L49](../../src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L42-L49)). `AFTER_COMMIT` ensures the scheduler only reacts once the feed row is actually durable; `fallbackExecution = true` makes it still fire in non-transactional contexts (e.g. tests without a transaction). On app startup, `onStartup()` (`@EventListener(ApplicationReadyEvent.class)`) registers every existing feed ([#L36-L40](../../src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L36-L40)).

`registerFeed` computes an **effective interval** (see backoff below) and schedules `pollAndAdjust` via `TaskScheduler.scheduleAtFixedRate` ([#L51-L58](../../src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L51-L58)).

## 5. Poll + dedup

`FeedPollingService.pollFeed(feedId)` ([FeedPollingService.java#L30-L70](../../src/main/java/org/bartram/myfeeder/service/FeedPollingService.java#L30-L70)):
1. Conditional fetch via `FeedFetcher.fetch(url, etag, lastModifiedHeader)` — sends `If-None-Match`/`If-Modified-Since`. A 304 short-circuits (just updates `lastPolledAt`).
2. On 200, re-parses and **dedups articles by `(feed_id, guid)`** using `articleRepository.existsByFeedIdAndGuid` before inserting — this is the mechanism that prevents duplicate articles across polls.
3. On success: `errorCount` resets to 0, `lastError` cleared, `lastSuccessfulPollAt` updated, and if any articles were new, an `ArticlesIngestedEvent(feedId, newIds)` is published.
4. On any exception: `errorCount` increments and `lastError` is recorded, but the exception is swallowed (logged, not rethrown) — a single bad poll never crashes the scheduler thread.

New articles feed straight into interest scoring: `InterestScoringListener.onArticlesIngested` (another `AFTER_COMMIT`, `fallbackExecution = true` listener) hands the new article ids to `ScoringQueue.submitIngested`, and never throws back into the poll's error bookkeeping ([InterestScoringListener.java#L10-L36](../../src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java#L10-L36), [FeedPollingService.java#L72-L85](../../src/main/java/org/bartram/myfeeder/service/FeedPollingService.java#L72-L85)). See [Interest Scoring Workflow](interest-scoring.md) for how the queue scores those articles; that detail is not duplicated here.

## 6. Backoff — the interval self-adjusts after every poll

After `pollFeed` returns (success or failure), `FeedPollingScheduler.pollAndAdjust` **re-reads the feed's current error state from the DB** and recomputes the effective interval via `computeEffectiveInterval` ([FeedPollingScheduler.java#L75-L117](../../src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L75-L117)):

- If `errorCount >= backoffThreshold` (default 5), the interval is `pollIntervalMinutes * 2^min(errorCount / backoffThreshold, 30)`, computed with `long` arithmetic and capped at `maxIntervalMinutes` (default 1440 = 24h). The exponent cap and long arithmetic exist specifically so repeated doubling can never overflow into a negative `Duration`, which would otherwise make `scheduleAtFixedRate` throw and crash startup for a feed with many accumulated errors.
- Otherwise, the interval is just the feed's configured `pollIntervalMinutes` (default 15; configurable per feed via `FeedService.update`).

If the desired interval differs from the currently scheduled one, the task is cancelled and replaced with a new `scheduleAtFixedRate` starting one full interval from now. This means backoff **engages progressively** as a feed keeps failing, and **clears immediately** once it succeeds again — without ever needing an external cron sweep. The interval re-evaluation itself is wrapped in a try/catch that logs a warning and keeps the current schedule on failure, so a transient DB blip during re-evaluation can't silently unschedule a feed.

There's an inherent, accepted race: a concurrent external `registerFeed`/`cancelFeed` (e.g. the user edits the feed at the same moment a poll completes) could in theory conflict with this self-replacement; the worst case is redundant polling until the feed is next edited or deleted. The code comment in `FeedPollingScheduler` explicitly accepts this as fine for a single-user deployment.

## 7. Deletion

`FeedService.delete(id)` deletes the row (cascades to articles via FK `ON DELETE CASCADE` — see [Domain Concepts](../domain/concepts.md)) and publishes `FeedDeletedEvent(id)`, which the scheduler uses to cancel the scheduled task ([FeedService.java#L74-L78](../../src/main/java/org/bartram/myfeeder/service/FeedService.java#L74-L78)). `FeedPollingScheduler.pollAndAdjust` also self-cancels if `pollFeed` throws `NotFoundException` (feed deleted mid-flight) ([FeedPollingScheduler.java#L76-L80](../../src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L76-L80)).

## 8. Retention (separate, unrelated cron)

`RetentionService.cleanupOldContent()` is a plain `@Scheduled(cron = myfeeder.retention.cleanup-cron)` job (default daily at 03:00) that clears `content`/`summary` text on articles older than `full-content-days` (default 30) via `articleRepository.clearContentOlderThan` ([RetentionService.java#L20-L27](../../src/main/java/org/bartram/myfeeder/service/RetentionService.java#L20-L27), [application.yaml#L26-L28](../../src/main/resources/application.yaml#L26-L28)). This is independent of the polling/backoff mechanism above — it only trims stored content, it does not delete rows or unschedule anything.

## What to watch out for when changing this

- Any new code path that creates/updates/deletes a `Feed` must publish the corresponding event — don't add a second way to register/cancel scheduled polling.
- `computeEffectiveInterval` lives only in `FeedPollingScheduler`; if you change backoff math, there's exactly one place to change it.
- Any new HTTP-fetching code path for feeds should go through `FeedFetcher`, not around it — that is the only place the SSRF guard and body-size cap are enforced.
- If you add a new charset-sensitive input path, follow the same explicit-header → BOM/prolog → UTF-8 order documented in `FeedParser`; don't reintroduce ad hoc single-charset decoding.
- Tests: `FeedPollingSchedulerTest`, `FeedPollingServiceTest`, `FeedServiceTest`, `FeedFetcherTest`, `FeedUrlValidatorTest`, `FeedParserTest`, `OpmlImportServiceTest` — see [Testing Guide](../testing/guide.md).
