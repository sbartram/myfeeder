---
type: Workflow
title: Feed Lifecycle Workflow (Subscribe, Poll, Backoff, Retention)
description: Walks through how a feed is subscribed, scheduled, polled on a recurring basis with error backoff, kept in sync via application events on save/delete, and eventually has old article content cleared by the retention job. Key file for anyone changing polling, scheduling, or article ingestion behavior.
resource: src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java
tags: [workflow, scheduling, polling, events]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-3fc6a75fee36d9e5cebafb69
    resource: repo://src/main/java/org/bartram/myfeeder/parser/FeedParser.java
  - id: openwiki-source-f645bebddc8435267a067d4f
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java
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
  - id: openwiki-source-dc52751c9213b210ffa4f78c
    resource: repo://src/main/java/org/bartram/myfeeder/service/OpmlImportService.java
  - id: openwiki-source-e1ca7236dc9fb7545718d969
    resource: repo://src/main/java/org/bartram/myfeeder/service/RetentionService.java
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

# Feed Lifecycle Workflow

This is the core business process of myfeeder: get new articles from subscribed feeds into the database reliably, without hammering slow or broken feeds.

```mermaid
flowchart TD
    A[FeedService.subscribe] -->|fetch + parse + save| B[Feed row created]
    B -->|publish FeedSavedEvent| C[FeedPollingScheduler.onFeedSaved]
    C -->|registerFeed| D[scheduleAtFixedRate]
    D --> E[FeedPollingService.pollFeed]
    E -->|200: new articles| F[dedup by feed_id+guid, insert]
    E -->|304| G[update lastPolledAt only]
    E -->|exception| H[errorCount++, lastError set]
    F --> I[publish ArticlesIngestedEvent]
    I -.hand-off, no effect on latency.-> J[InterestScoringListener / scoring queue]
    E --> K[pollAndAdjust re-reads error state]
    K -->|interval changed| D
    L[FeedService.delete] -->|publish FeedDeletedEvent| M[FeedPollingScheduler.onFeedDeleted / cancelFeed]
    N[RetentionService.cleanupOldContent, daily cron] -->|clears content/summary| O[(articles older than full-content-days)]
```

## 1. Subscribe

`FeedService.subscribe(feedUrl, folderId)` (`repo://src/main/java/org/bartram/myfeeder/service/FeedService.java#L37-L54`):
1. Calls `FeedFetcher.fetch(url)` — an **unconditional** GET (see [Architecture Overview](../architecture/overview.md) on `FeedFetcher` being the single fetch path).
2. Parses the response with `FeedParser` (ROME for RSS/Atom, Jackson for JSON Feed) into a `ParsedFeed`. `FeedParser.parse` throws `FeedParseException` (→422) if the result has no title and no articles — this guards against "200 OK with garbage" responses that would otherwise violate the `feed.title NOT NULL` constraint (`repo://src/main/java/org/bartram/myfeeder/parser/FeedParser.java#L52-L58`).
3. Saves a new `Feed` row with `pollIntervalMinutes` from `myfeeder.polling.default-interval-minutes` (default 15, `repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L45-L50`).
4. Publishes `FeedSavedEvent(saved)` via `ApplicationEventPublisher` — this is what actually schedules polling (see step 2).

`OpmlImportService.importOpml` follows the same "create feed → publish `FeedSavedEvent`" pattern per new feed when bulk-importing an OPML file; existing feeds matched by URL are updated in place (title, folder) and are **not** re-published (`repo://src/main/java/org/bartram/myfeeder/service/OpmlImportService.java#L44-L69`).

### Fetch safety: SSRF guard and body cap

Every fetch — subscribe-time and poll-time — goes through `FeedFetcher`, which delegates to `FeedUrlValidator.validate(url)` before issuing the request. The validator requires an `http`/`https` scheme, resolves the host, and rejects any resolved address that is non-public (loopback, link-local, RFC1918/site-local, any-local, multicast, carrier-grade-NAT 100.64.0.0/10, IPv4-mapped/unique-local IPv6, limited broadcast) — this stops a subscribed feed URL from steering the server at internal targets such as the database, in-cluster services, or a cloud metadata endpoint (`repo://src/main/java/org/bartram/myfeeder/service/FeedUrlValidator.java#L11-L16,L55-L135`). The validator documents two accepted gaps for this single-user/LAN deployment: it does not pin the connection to the validated IP, so DNS can rebind between validation and the actual connect (TOCTOU), and it does not re-validate redirect targets per hop (`repo://src/main/java/org/bartram/myfeeder/service/FeedUrlValidator.java#L18-L26`).

`FeedFetcher` also bounds the response body: it reads at most `DEFAULT_MAX_FEED_BYTES` + 1 bytes (10 MiB) and throws `FeedFetchException` if the body exceeds that cap, so a huge or streaming response can't exhaust heap (`repo://src/main/java/org/bartram/myfeeder/service/FeedFetcher.java#L18-L19,L66-L72`).

### Charset resolution

`FeedParser` resolves the character encoding of XML (RSS/Atom) bodies in this order: an explicit `charset=` in the response's `Content-Type` header wins; otherwise ROME's `XmlReader` is used in raw-detection mode, which checks the byte-order mark, then the XML prolog's `encoding=` attribute, then falls back to UTF-8. HTTP-mode detection is deliberately avoided because it would apply RFC 3023's `us-ascii` default for `text/xml` and mojibake multi-byte content (`repo://src/main/java/org/bartram/myfeeder/parser/FeedParser.java#L38-L45,L94-L105`). JSON Feed bodies are UTF-8 by spec and Jackson auto-detects the UTF family from the raw bytes.

## 2. Event-driven scheduling

**Never call `FeedPollingScheduler.registerFeed`/`cancelFeed` directly from new feed-mutating code.** Publish `FeedSavedEvent` or `FeedDeletedEvent` instead and let the scheduler react — this decouples the scheduler from the services that mutate feeds.

`FeedPollingScheduler` listens with:
```java
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
```
on both `onFeedSaved`/`onFeedDeleted` (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L43-L51`). `AFTER_COMMIT` ensures the scheduler only reacts once the feed row is actually durable; `fallbackExecution = true` makes it still fire in non-transactional contexts (e.g. tests without a transaction). On app startup, `onStartup()` (`@EventListener(ApplicationReadyEvent.class)`) registers every existing feed (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L37-L41`).

`registerFeed` computes an **effective interval** (see backoff below) and schedules `pollAndAdjust` via `TaskScheduler.scheduleAtFixedRate` (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L53-L61`).

## 3. Poll + dedup

`FeedPollingService.pollFeed(feedId)` (`repo://src/main/java/org/bartram/myfeeder/service/FeedPollingService.java#L31-L73`):
1. Conditional fetch via `FeedFetcher.fetch(url, etag, lastModifiedHeader)` — sends `If-None-Match`/`If-Modified-Since`. A 304 short-circuits (just updates `lastPolledAt`).
2. On 200, re-parses and **dedups articles by `(feed_id, guid)`** using `articleRepository.existsByFeedIdAndGuid` before inserting — this is the mechanism that prevents duplicate articles across polls.
3. On success: `errorCount` resets to 0, `lastError` cleared, `lastSuccessfulPollAt` and `lastPolledAt` updated, and (if any articles were inserted) an `ArticlesIngestedEvent(feedId, newIds)` is published.
4. On any exception: `errorCount` increments and `lastError` is recorded (`e.toString()`), but the exception is swallowed (logged, not rethrown) — a single bad poll never crashes the scheduler thread.

### Hand-off to interest scoring (out of scope here)

Each batch of newly inserted articles is announced via `ArticlesIngestedEvent`, published from inside its own try/catch right after the success bookkeeping completes, so a scoring failure can never reach the catch block that increments `errorCount` (`repo://src/main/java/org/bartram/myfeeder/service/FeedPollingService.java#L75-L89`). `pollFeed` runs without a Spring transaction, so the `@TransactionalEventListener(..., fallbackExecution = true)` on `InterestScoringListener.onArticlesIngested` fires inline on the same polling thread; it only enqueues ids onto the bounded scoring queue and swallows its own exceptions, so it adds negligible latency to the poll and cannot affect poll success/failure semantics (`repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java#L13-L37`). The scoring work itself — Jev judgments, topic weighting, learned adjustments — is detailed in [Interest Ranking & Engagement Learning Architecture](../architecture/interest-ranking.md), not here.

## 4. Backoff — the interval self-adjusts after every poll

After `pollFeed` returns (success or failure), `FeedPollingScheduler.pollAndAdjust` **re-reads the feed's current error state from the DB** and recomputes the effective interval via `computeEffectiveInterval` (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L79-L103`):

- If `errorCount >= backoffThreshold` (default 5), the interval is `pollIntervalMinutes * 2^min(errorCount / backoffThreshold, 30)`, computed with `long` arithmetic and capped at `maxIntervalMinutes` (default 1440 = 24h). The exponent cap and `long` multiplier exist specifically so repeated doubling can't overflow into a negative interval, which would make `scheduleAtFixedRate` throw and crash startup for a feed with many accumulated errors (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L105-L120`).
- Otherwise, the interval is just the feed's configured `pollIntervalMinutes`.

If the desired interval differs from the currently scheduled one, the task is cancelled and replaced with a new `scheduleAtFixedRate` whose first run starts one full interval from now (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L89-L98`). This means backoff **engages progressively** as a feed keeps failing, and **clears immediately** once it succeeds again — without ever needing an external cron sweep. The interval re-evaluation is wrapped in its own try/catch that logs a warning and keeps the current schedule on failure, so a transient DB blip during re-evaluation can't silently unschedule a feed (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L100-L102`).

There's an inherent, accepted race: a concurrent external `registerFeed`/`cancelFeed` (e.g. the user edits the feed at the same moment a poll completes) could in theory conflict with this self-replacement. The method's doc comment explicitly accepts this as fine for a single-user deployment — worst case is redundant polling until the feed is next edited or deleted (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L71-L78`).

## 5. Deletion

`FeedService.delete(id)` deletes the row (cascades to articles via FK `ON DELETE CASCADE` — see [Domain Concepts](../domain/concepts.md)) and publishes `FeedDeletedEvent(id)`, which the scheduler uses to cancel the scheduled task (`repo://src/main/java/org/bartram/myfeeder/service/FeedService.java#L74-L77`). `FeedPollingScheduler.pollAndAdjust` also self-cancels if `pollFeed` throws `NotFoundException` (feed deleted mid-flight) (`repo://src/main/java/org/bartram/myfeeder/scheduler/FeedPollingScheduler.java#L79-L85`).

## 6. Retention (separate, unrelated cron)

`RetentionService.cleanupOldContent()` is a plain `@Scheduled(cron = myfeeder.retention.cleanup-cron)` job (default `0 0 3 * * *`, i.e. daily at 03:00) that clears `content`/`summary` text on articles older than `full-content-days` (default 30) via `articleRepository.clearContentOlderThan` (`repo://src/main/java/org/bartram/myfeeder/service/RetentionService.java#L20-L27`, config defaults `repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L52-L56`). This is independent of the polling/backoff mechanism above — it only trims stored content, it does not delete rows or unschedule anything.

## What to watch out for when changing this

- Any new code path that creates/updates/deletes a `Feed` must publish the corresponding event — don't add a second way to register/cancel scheduled polling.
- `computeEffectiveInterval` lives in exactly one place (`FeedPollingScheduler`); if you change backoff math, there's exactly one place to change it.
- `FeedUrlValidator` runs on every fetch, not just subscribe — a feed that validated once can later start resolving to a private address (DNS rebinding); the validator's own doc comment accepts this gap for the current single-user/LAN deployment.
- Changing feed-scoring coupling: `ArticlesIngestedEvent` must keep being published only after the success path and from inside its own guarded block — moving it before the dedup/save or outside its try/catch would let a scoring-side exception corrupt poll error bookkeeping.
- Tests: `FeedPollingSchedulerTest`, `FeedPollingServiceTest`, `FeedServiceTest`, `OpmlImportServiceTest` — see [Testing Guide](../testing/guide.md).
