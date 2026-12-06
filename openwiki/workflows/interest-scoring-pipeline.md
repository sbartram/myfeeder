---
type: workflow
title: Interest Scoring Pipeline (Ingestion → Queue → Jev → Learned Weights)
description: How a newly ingested or backlog article gets scored — the dedicated executor and ScoringQueue, the periodic sweep and its eligibility window, the single Jev judge() call and rubric-change discard rule, status polling/tier thresholds, and the resilience levers that protect the billed Jev API.
tags: [interest-ranking, jev, scoring, workflow, resilience4j, circuit-breaker, scheduler]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-2b59042c287fbfa60bd5ed68
    resource: repo://src/main/frontend/src/hooks/useInterest.ts
  - id: openwiki-source-488238bd6a4828fc54072530
    resource: repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-c3ff2e449c60f14eac2534e2
    resource: repo://src/main/java/org/bartram/myfeeder/event/ArticlesIngestedEvent.java
  - id: openwiki-source-386cfe9689ca6a4bcc1201ca
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java
  - id: openwiki-source-e10d497b6eb67a010f44960a
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java
  - id: openwiki-source-2a86193d3842f7c072ad71de
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java
  - id: openwiki-source-74146f2d58936b037f62e557
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedPollingService.java
  - id: openwiki-source-de3e8d1e24d1b39e66e69043
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java
  - id: openwiki-source-deb596a17c9668be4b3a78b3
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java
  - id: openwiki-source-22946ccab0653a9123a1669a
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java
  - id: openwiki-source-4805f4a78501939aafe493fa
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

This page traces one article from ingestion to a stored `article_score` row (or a reason it has
none): the dedicated scoring executor and `ScoringQueue`, the periodic `InterestScoringSweep` that
is the only drain loop for backlog and recovery, the single `JevApiClient.judge()` call and the
rubric-change discard rule that protects it, status polling, and the throttle levers that exist to
protect the billed Jev API. For the schema and learned-weight math the stored rows feed into, see
[Interest Ranking](../domain/interest-ranking.md); for the Jev call boundary, retry/breaker
configuration and event logging, see [Jev (TypeSafe) Scoring Integration](../integrations/jev-typesafe.md);
for the emergency on-call procedure, see the [Operations Runbook](../operations/runbook.md).

## End-to-end path

```mermaid
sequenceDiagram
    participant Poller as FeedPollingService
    participant Listener as InterestScoringListener
    participant Queue as ScoringQueue
    participant Executor as interestScoringExecutor
    participant Scorer as ArticleScoringService
    participant Jev as JevApiClient.judge
    participant Store as ArticleScoreStore
    participant Sweep as InterestScoringSweep

    Poller->>Listener: ArticlesIngestedEvent (AFTER_COMMIT)
    Listener->>Queue: submitIngested(articleIds)
    Queue->>Executor: execute(run(id)) per eligible id
    Executor->>Scorer: score(id)
    Scorer->>Store: loadCandidate / re-check eligibility
    Scorer->>Jev: judge(state, questions)
    Jev-->>Scorer: JevJudgment or exception
    Scorer->>Store: writeScored / writeFailed / writeSkipped
    Sweep->>Store: findNeedingScoring(cutoff, limit)
    Sweep->>Queue: submit(ids) (backlog, recovery, re-score)
```
*Two entry points feed the same queue and the same `ArticleScoringService.score` call: ingestion for new articles, and the periodic sweep for everything else (backlog, outage recovery, re-score, a profile/topic added later).*

## Ingestion path: listener → queue → executor

`FeedPollingService` publishes `ArticlesIngestedEvent(feedId, articleIds)` after a poll inserts new
articles. `InterestScoringListener` is a `@TransactionalEventListener(phase = AFTER_COMMIT,
fallbackExecution = true)`: because `pollFeed` runs without its own transaction, the listener runs
inline on the single polling thread, so it only enqueues work and never throws — any exception is
caught and logged so it can never reach the poll's own error bookkeeping.
(repo://src/main/java/org/bartram/myfeeder/service/FeedPollingService.java#L85,
repo://src/main/java/org/bartram/myfeeder/event/ArticlesIngestedEvent.java,
repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java)

The listener short-circuits when Jev is unconfigured, then calls
`ScoringQueue.submitIngested(articleIds)`, which re-filters the ids through
`ArticleScoreStore.filterNeedingScoring` (the same eligibility predicate the sweep uses) before
submitting them newest first — so an old back-catalogue import can never flood the queue with
already-out-of-window articles.
(repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L43-L48,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L196-L209)

`ScoringQueue` hands ids to a dedicated executor bean, `interestScoringExecutor`
(`InterestScoringConfig.EXECUTOR`, threads named `jev-score-`). It is registered with
`defaultCandidate = false` specifically so it does not satisfy Boot's
`@ConditionalOnMissingBean(Executor.class)` and silently replace the default
`applicationTaskExecutor`; consumers inject it explicitly with
`@Qualifier(InterestScoringConfig.EXECUTOR)`. By default it is single-threaded (core = max =
`myfeeder.interest.concurrency`, default `1`) with a bounded `queue-capacity` of `1000`. No
`@Async` is used anywhere — work is always handed to this executor explicitly.
(repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java)

`ScoringQueue` keeps an in-memory `Set<Long>` of in-flight ids so the same id is never submitted
twice while it is already queued or running; the id is released in a `finally` block when scoring
ends (success, failure, or an unexpected `RuntimeException`), so the sweep can always re-enqueue it
later. The default rejection policy on the executor is the abort policy (deliberately *not*
replaced with a discarding policy): when the queue is full, `executor.execute` throws
`TaskRejectedException`, which `ScoringQueue.submit` catches, releases the id from the in-flight
set, and counts as "dropped" in a warning log — a discarding policy would instead leave the id
marked in-flight forever with no way to retry it. `ScoringQueue` never blocks and never throws on a
full queue.
(repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java)

## The sweep: the only drain loop

`InterestScoringSweep` is the single periodic job that drains "needs scoring," because that state
lives entirely in the database (no score row, or a FAILED row under the attempt cap). The same job
therefore covers several distinct situations with one code path: the launch backfill, recovery
after a Jev outage, a key configured after startup, the first scoring pass once a profile/topic is
first saved, and the Re-score drain.
(repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java)

It runs on Spring's shared scheduler thread via `@Scheduled`, bound to
`myfeeder.interest.sweep-delay` (`fixedDelayString`, default `PT2M`) after
`myfeeder.interest.sweep-initial-delay` (`initialDelayString`, default `PT1M`). It only selects ids
and hands them to `ScoringQueue` — the Jev call itself always happens on the `interestScoringExecutor`,
never on the scheduler thread.
(repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L37-L65,
repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L64-L71)

Each run:

1. Returns immediately (no-op) if `jevApiClient.isConfigured()` is false.
2. Returns immediately if the `jev` circuit breaker (from `CircuitBreakerRegistry`) is `OPEN` or
   `FORCED_OPEN`. `HALF_OPEN` is allowed to run, so the automatic `OPEN` → `HALF_OPEN` transition
   resumes scoring on its own without any operator action.
3. Returns immediately if `InterestService.isColdStart()` is true (blank profile and zero topics —
   there is nothing to judge against yet).
4. Computes `room = scoringQueue.remainingCapacity()` (free executor queue slots) and returns if
   `room <= 0`.
5. Calls `ArticleScoreStore.findNeedingScoring(cutoff, min(room, sweepBatchSize))` — eligible
   articles that still need scoring, newest first, capped at `min(free queue room,
   myfeeder.interest.sweep-batch-size)` (default batch size `50`) — and submits whatever it finds
   to `ScoringQueue.submit`.

Any `RuntimeException` from the body is caught and logged at WARN with only the exception's simple
class name; the sweep never propagates a failure out of the scheduled method.
(repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L39-L66)

Enqueuing newest-first (shared with the ingestion path via the same `ORDER BY` fragment) means a
large backlog never makes a freshly ingested article wait behind it, and a bounded batch size means
one sweep tick can never dump an unbounded number of billed calls onto the executor at once.
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L42-L45)

## Scoring one article: `ArticleScoringService.score`

`ArticleScoringService.score(articleId)` is the only place `JevApiClient.judge()` is called for
article scoring (the topic preview uses the same question builders but a separate service). It
runs with no database transaction spanning the call: holding a connection across an HTTP call and
its retries (which can take on the order of 90 seconds with Jev's retry/backoff) would starve the
connection pool, so only `ArticleScoreStore.writeScored` itself is transactional. The service never
retries on its own — only the client's Resilience4j `jev` retry applies — and it never consults the
circuit breaker directly, so a `HALF_OPEN` breaker's single probe call still goes through
`judge()` normally.
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L26-L34)

Control flow for one id:

1. Re-checks `jevApiClient.isConfigured()` and `interestService.isColdStart()` (the single shared
   predicates — never reimplemented here) and returns if either blocks scoring.
2. Loads the candidate with `ArticleScoreStore.loadCandidate(articleId, cutoff)` — this re-applies
   eligibility and the needs-scoring predicate at dispatch time, so an article that was read, aged
   out of the window, or already scored between enqueue and execution is silently skipped (no
   write).
3. Writes `SKIPPED` ("no guid") if the article has no GUID, or ("no text") if
   `ArticleStateBuilder.hasJudgeableText` finds no judgeable text. SKIPPED is terminal and
   write-once.
4. Snapshots the current `InterestProfile` and topic list **before** the Jev call, builds the
   question map via `InterestQuestions.forRubric`, and returns (no write, no attempt) if that map
   is empty — a cold-start race where the rubric emptied between dispatch and execution.
5. Calls `jevApiClient.judge(state, questions)` exactly once.
6. On a transient failure (see below), writes nothing and logs at DEBUG. On any other failure,
   writes a FAILED row via `ArticleScoreStore.writeFailed` with fixed descriptive text.
7. **Rubric-change discard rule** (see next section).
8. Validates the judgment's shape; an answer the schema would otherwise accept but that is out of
   range is treated as a failed attempt, not silently dropped, so it cannot loop forever.
9. Writes `SCORED` via `ArticleScoreStore.writeScored`. If the write itself throws, it still
   records a FAILED attempt — the Jev call was already billed, so the attempt budget must reflect
   that.
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L44-L108)

## Rubric-change discard rule

Because a `judge()` call can take tens of seconds, the profile or a topic description can change
while a call is in flight (for example, just before an operator triggers Re-score). After `judge()`
returns successfully, `ArticleScoringService.score` re-reads the current profile version and every
current topic's version and compares them against the versions captured **before** the call
(`sameRubric`). If the profile version or the set of topic id → version pairs differs at all, the
result is discarded entirely: no `SCORED` row is written, no `FAILED` attempt is recorded, and the
article is simply left for the sweep to pick up again and judge against the current rubric.
Changing only a topic's `name` or `weight` does **not** bump that topic's version (version bumps
only when the judged `description` text, or the profile text, actually changes), so a
cosmetic/weight-only edit mid-call does not trigger a discard.
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L87-L120)

This check matters because `article_score`/`article_topic_score` rows are stamped with the
`profile_version`/`topic_version` in force at judge time and are write-once for a SCORED row — if
the service skipped this re-check, a result judged against a stale rubric could get permanently
pinned under the wrong version stamp.

## Status: `InterestStatusService` and frontend polling

`InterestStatusService.status()` assembles one `InterestStatus` object from live sources, with a
single `ArticleScoreStore.counts(cutoff)` query backing both numeric fields so they are a
consistent snapshot of the same moment:

- `configured` — `jevApiClient.isConfigured()`.
- `breakerState` — the `jev` breaker's current state name from `CircuitBreakerRegistry`; reading it
  does not trip or reset the breaker.
- `coldStart` — delegated to `InterestService.isColdStart()`, never reimplemented here.
- `eligibleUnscored` — eligible articles with no score row, or a FAILED row under
  `ArticleScoreStore.MAX_ATTEMPTS` (3) attempts.
- `failed` — eligible articles with a FAILED row that has exhausted all 3 attempts.
- `tiers` — `{high, neutral}` from `myfeeder.interest.blend.tiers.*`, the badge display thresholds.
(repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L74-L80,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L218-L227)

On the frontend, `useInterestStatus` (`hooks/useInterest.ts`) fetches `/api/interest/status` with
`staleTime: 0` (so every dialog open refetches it) and polls on a 15-second interval, but
**only** while `configured && !coldStart && eligibleUnscored > 0` — the identical condition that
drives the "N waiting" line in the UI, so that line stays live exactly as long as it is showing a
non-trivial number. It keeps polling through an `OPEN` breaker on purpose: breaker recovery to
`HALF_OPEN` is automatic (no operator action needed), so polling must not stop just because the
breaker is currently tripped. `useInterestTiers` reads the same query key but never polls
(`staleTime: Infinity`, no `refetchInterval`), falling back to a default 70/40 tier split until the
first status response lands.
(repo://src/main/frontend/src/hooks/useInterest.ts#L14-L44)

## Eligibility window and the attempt cap

Every query in `ArticleScoreStore` — the sweep's selection, the dispatch-time recheck, the status
counts, and Re-score's scope — is built from the same two SQL fragments, so all of them agree on
scope by construction:

- `ELIGIBLE`: `a."read" = false AND COALESCE(a.published_at, a.fetched_at) > :cutoff`, where
  `:cutoff = now − myfeeder.interest.window-days` (default 14 days).
- `NEEDS_SCORING`: no `article_score` row at all, or a row with `status = 'FAILED'` and
  `attempts < 3` (`MAX_ATTEMPTS`).
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L35-L45)

Within that window, failures are split into two classes by `ScoringFailure.isTransient`:

- **Transient** (write no row, burn no attempt): HTTP 429 (`TypeSafeRateLimitException`), 5xx
  including "overloaded" (`TypeSafeInternalServerException`), connection/timeout failures
  (`TypeSafeApiConnectionException`), an already-open breaker (`CallNotPermittedException`), a
  missing/blank API key (`JevNotConfiguredException`), and 401/403
  (`TypeSafeAuthenticationException` / `TypeSafePermissionDeniedException`). These are classed as
  "not the article's fault" — an outage, a rate limit, or a bad key should not burn through an
  article's attempt budget, and the circuit breaker (which does record 401/403 and opens on them)
  already pauses the sweep for the duration of the outage.
- **Everything else** (including unknown/unanticipated exception types) is permanent: it writes a
  `FAILED` row and increments `attempts`, bounding a persistently-failing article at 3 billed
  attempts rather than re-billing it on every sweep forever.
(repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java)

`ScoringFailure.describe` renders only fixed text for storage and logs — the exception's simple
class name, plus HTTP status and request id for API exceptions — and never the exception message or
response body, since either can echo request content.
(repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java#L39-L47)

## Throttle levers

Three levers exist specifically to protect the billed, rate-limited Jev API, in increasing order of
urgency:

- **`myfeeder.interest.sweep-batch-size`** (default 50) — lower it to shrink each sweep tick's
  maximum burst of enqueued (and thus billed) calls.
- **`myfeeder.interest.sweep-delay`** (default `PT2M`) — lengthen it to reduce how often the sweep
  fires at all.
- **`myfeeder.interest.concurrency`** (default `1`) — the executor's core/max pool size; this is an
  invariant, not a tuning knob — it is intentionally kept at 1 and must not be raised as a
  throttling "fix" in either direction, since raising it increases the request rate rather than
  reducing it.

For an emergency without a full release cycle, Spring Boot's relaxed binding lets
`sweep-batch-size` be overridden live via `kubectl -n myfeeder set env deploy/myfeeder
MYFEEDER_INTEREST_SWEEPBATCHSIZE=20` (this restarts the pod). That override must be explicitly
removed once the durable value lands in `application.yaml`, because a later Helm upgrade's
three-way merge can otherwise keep the stale out-of-band env var. The full emergency procedure
(including the full-stop option of unsetting the Jev API key entirely) is the Operations Runbook's
responsibility — see [Operations Runbook § Interest-ranking operations](../operations/runbook.md).

## Related pages

- [Interest Ranking](../domain/interest-ranking.md) — the six-table schema, write-once/attempt-cap
  invariants in full, and the learned-weight blend math the stored scores feed.
- [Jev (TypeSafe) Scoring Integration](../integrations/jev-typesafe.md) — the `TypeSafeClient` bean,
  the single Resilience4j retry layer, the `jev` circuit breaker configuration, and event logging.
- [Operations Runbook](../operations/runbook.md) — the on-call throttle and emergency-stop
  procedure.
- [Engagement and Suggestions Workflow](../workflows/engagement-and-suggestions.md) — how engaged,
  SCORED-but-uncovered articles become topic suggestions.
- [Feed Lifecycle](../workflows/feed-lifecycle.md) — how `FeedPollingService` ingests the articles
  that trigger this pipeline.
- [Testing Guide](../testing/guide.md) — why Jev must never be called from the plain test suite.
