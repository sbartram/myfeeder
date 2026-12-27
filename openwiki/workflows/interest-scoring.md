---
type: workflow
title: Interest Scoring Pipeline (Jev Sweep, Queue, Eligibility, Status)
description: Documents the runtime flow that scores ingested articles against the user's interest profile/topics via the Jev (TypeSafe) client — the dual enqueue paths, the periodic sweep, the single-threaded scoring executor, eligibility and attempt-cap rules, transient-vs-billed failure handling, and the /api/interest/status fields the UI polls.
tags: [interest-scoring, jev, scoring-pipeline, scheduler, circuit-breaker, workflow]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-2b59042c287fbfa60bd5ed68
    resource: repo://src/main/frontend/src/hooks/useInterest.ts
  - id: openwiki-source-488238bd6a4828fc54072530
    resource: repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-ae4c1267ffc866277d667caf
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestStatusController.java
  - id: openwiki-source-386cfe9689ca6a4bcc1201ca
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java
  - id: openwiki-source-e10d497b6eb67a010f44960a
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java
  - id: openwiki-source-2a86193d3842f7c072ad71de
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java
  - id: openwiki-source-de3e8d1e24d1b39e66e69043
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java
  - id: openwiki-source-f66fb2adbe7eeba77418e0f5
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestStatus.java
  - id: openwiki-source-deb596a17c9668be4b3a78b3
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java
  - id: openwiki-source-22946ccab0653a9123a1669a
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java
  - id: openwiki-source-4805f4a78501939aafe493fa
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Interest Scoring Pipeline

This page documents the **runtime pipeline** that turns a newly ingested article into a Jev score:
how articles get enqueued, how the queue is drained, which articles are eligible, how failures are
classified and capped, and what the UI polls to show progress. It stays out of:

- the persistent schema and invariants behind a score (`article_score`, `article_topic_score`,
  cold start, rubric versioning) — see [Interest Ranking Domain Model](../domain/interest-ranking.md);
- the Jev/TypeSafe client itself (transport, retry/circuit-breaker config, event logging) — see
  [Jev / TypeSafe Integration](../integrations/jev-typesafe.md);
- the exact incident-response commands — see [Operations Runbook](../operations/runbook.md#jev-scoring-incidents-throttle-and-emergency-stop-levers).

## End-to-end flow

```mermaid
flowchart TD
    A[Article ingested] -->|AFTER_COMMIT event| B[InterestScoringListener.onArticlesIngested]
    B -->|jevApiClient.isConfigured| C[ScoringQueue.submitIngested]
    C -->|filterNeedingScoring: eligible + needs scoring| D[ScoringQueue.submit]
    S[InterestScoringSweep.sweep, every sweep-delay] -->|findNeedingScoring: min room, sweep-batch-size, newest first| D
    D -->|inFlight.add dedups| E[interestScoringExecutor]
    D -->|TaskRejectedException| F[release id, sweep retries later]
    E --> G[ArticleScoringService.score]
    G -->|cold start / unconfigured| H[no-op]
    G -->|no guid / no text| I[writeSkipped]
    G -->|jevApiClient.judge| J{Outcome}
    J -->|transient: 429/5xx/connection/open breaker/no key/401/403| K[no row, no attempt burned]
    J -->|non-transient failure or invalid answer| L[writeFailed: attempts++]
    J -->|success, rubric unchanged| M[writeScored]
    J -->|rubric changed mid-call| N[discard, leave for sweep]
```

## Dual enqueue paths

Articles enter the scoring queue through two independent paths that share the same eligibility
predicate and the same `ScoringQueue`, so neither can double-score or starve the other:

1. **Ingest path (uncapped).** `InterestScoringListener.onArticlesIngested` is a
   `@TransactionalEventListener(phase = AFTER_COMMIT, fallbackExecution = true)` on
   `ArticlesIngestedEvent`. Because `pollFeed` runs with no transaction, this listener runs inline
   on the single polling thread; it only enqueues — the Jev call itself runs on the scoring
   executor — and it never lets an exception propagate, so a queueing failure can never corrupt the
   poll's own error bookkeeping (repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java#L13-L37).
   It short-circuits when Jev is unconfigured, then calls `ScoringQueue.submitIngested`, which
   filters the freshly ingested ids through `ArticleScoreStore.filterNeedingScoring` (eligible AND
   needing scoring) before submitting them newest-first; nothing caps how many ids one ingest batch
   can submit (repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L42-L47, repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L196-L208).

2. **Periodic sweep (batched).** `InterestScoringSweep.sweep()` is the only drain loop for interest
   scoring: it is what performs the launch backfill, recovery after an outage, picking up scoring
   after a key is added later or a profile is first written, and the Re-score drain, because "needs
   scoring" is entirely database-driven rather than tracked in memory
   (repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L17-L27). It is
   scheduled with
   `@Scheduled(fixedDelayString = "${myfeeder.interest.sweep-delay}", initialDelayString = "${myfeeder.interest.sweep-initial-delay}")`
   — `sweep-delay` defaults to `PT2M` and `sweep-initial-delay` to `PT1M`
   (repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L41-L42, repo://src/main/resources/application.yaml#L32-L39).
   Each run enqueues at most `min(ScoringQueue.remainingCapacity(), sweep-batch-size)` ids, newest
   first, so a large backlog never makes a fresh arrival wait behind it
   (repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L53-L64). `sweep-batch-size`
   defaults to 50 (repo://src/main/resources/application.yaml#L35).

The sweep **skips entirely** when any of these hold, re-checking next cycle:

- Jev is unconfigured (no API key) — `jevApiClient.isConfigured()` is false.
- the `jev` circuit breaker is `OPEN` or `FORCED_OPEN`.
- `InterestService.isColdStart()` is true (no topics configured yet).

It does **not** skip on `HALF_OPEN`: Resilience4j's automatic `OPEN → HALF_OPEN` transition lets the
sweep probe the breaker and resume scoring on its own once Jev recovers, with no operator action
(repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L21-L27,#L45-L52).
The whole method body is wrapped in a catch-and-log so an unexpected `RuntimeException` never kills
the scheduled task permanently (repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L43-L67).

See [Interest Ranking Domain Model](../domain/interest-ranking.md) for cold start's exact
definition and [Jev / TypeSafe Integration](../integrations/jev-typesafe.md) for the `jev`
breaker's own configuration (thresholds, sliding window, wait duration in `OPEN`).

## Eligibility window and the single predicate

One predicate governs every query that decides whether an article is in scope — the sweep's
selection, the per-id dispatch recheck, the ingest-time filter, the `/status` counts, and Re-score —
so all of them always agree (repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L19-L42):

- **`ELIGIBLE`**: unread (`a."read" = false`) and inside the scoring window —
  `COALESCE(a.published_at, a.fetched_at) > :cutoff`, where `cutoff` is
  `Instant.now().minus(windowDays, DAYS)` and `windowDays` defaults to 14
  (repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L35-L36, repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L64-L78).
- **`NEEDS_SCORING`**: no `article_score` row yet, or a `FAILED` row with `attempts < MAX_ATTEMPTS`
  (3) (repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L32-L39).

An article is picked up by the sweep or the ingest filter only when both hold. Results are always
ordered newest-first (`COALESCE(published_at, fetched_at) DESC`, id as a tiebreak)
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L41-L42).

`ArticleScoringService.score(articleId)` re-runs a scoped version of the same predicate
(`loadCandidate`) immediately before calling Jev, so an article that was read, aged out of the
window, or already scored between enqueue and dispatch is silently skipped rather than scored twice
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L44-L52, repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L91-L102).

## Transient vs. billed failures and the 3-attempt cap

`ScoringFailure.isTransient(Throwable)` classifies a Jev call failure as **transient** — meaning the
outage, rate limit, or missing credential is not the article's fault — for exactly these cases:
`TypeSafeRateLimitException` (429), `TypeSafeInternalServerException` (5xx, including overloaded),
`TypeSafeApiConnectionException` (connection failure/timeout), `CallNotPermittedException` (the
`jev` breaker is open), `JevNotConfiguredException` (missing API key), and the 401/403 pair
`TypeSafeAuthenticationException`/`TypeSafePermissionDeniedException`
(repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java#L25-L35). On a transient
failure, `ArticleScoringService.score` writes **no `article_score` row and burns no attempt**
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L74-L80) — the circuit
breaker records the failure and opens as needed, and the sweep simply re-picks the same article next
cycle once the breaker closes again, with no wasted attempt against the 3-attempt cap.

Everything else — including an unanticipated exception type, an answer that fails schema validation
(`isValid`), or a store write that throws after a successful call — is treated as **non-transient**
and calls `ArticleScoreStore.writeFailed(articleId, description)`, which inserts a `FAILED` row with
`attempts = 1` or increments `attempts` on an existing `FAILED` row
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L95-L109, repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L148-L159). Only non-transient
failures count toward `MAX_ATTEMPTS = 3`
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L32-L34); once a `FAILED`
row reaches 3 attempts it drops out of `NEEDS_SCORING` and is reported as `failed` rather than
`eligibleUnscored` on `/api/interest/status`. The stored `last_error` is always fixed text — the
exception's simple class name, plus HTTP status and request id for API errors — never the exception
message or response body, since those can echo request content
(repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java#L37-L46).

Two more write-path rules worth noting:

- **No transaction spans the Jev HTTP call.** Only `ArticleScoreStore.writeScored` is transactional;
  the service never retries a call itself, only the client's own Resilience4j retry applies, and the
  breaker state is never checked directly in `score()` — `judge()` is allowed to probe a `HALF_OPEN`
  breaker (repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L28-L33).
- **A rubric change mid-call discards the result.** Because a call can take up to roughly 90 seconds
  with retries, the service re-reads the profile/topic versions after `judge()` returns; if the
  rubric changed while the call was in flight (e.g. a Re-score just landed), it writes nothing and
  leaves the article for the sweep to re-pick against the current rubric, rather than pinning a
  score against a replaced rubric (repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L82-L90).

## Single-threaded scoring executor

`InterestScoringConfig` registers a dedicated `interestScoringExecutor` bean
(`@Bean(name = "interestScoringExecutor", defaultCandidate = false)`), injected everywhere by
`@Qualifier(InterestScoringConfig.EXECUTOR)` so it never collides with (or silently removes) Boot's
default `applicationTaskExecutor`
(repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L9-L38). Both core and
max pool size are bound to `myfeeder.interest.concurrency`, which defaults to and is kept at **1**
(D-07) — one scoring call in flight at a time
(repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L29-L34, repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L65-L66). The queue backing it has
capacity `myfeeder.interest.queue-capacity` (default 1000)
(repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L33, repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L66). Concurrency stays at 1 rather than
scaling out, because Jev throughput is already the limiting factor and a single in-flight call keeps
`sweep-batch-size`/`sweep-delay` as the only throttle lever that matters (see
[Jev / TypeSafe Integration](../integrations/jev-typesafe.md) for the breaker/retry config
that bounds per-call latency).

The default **abort** rejection policy is kept deliberately: when the bounded queue is full,
`ThreadPoolTaskExecutor.execute` throws `TaskRejectedException` rather than silently discarding the
task. `ScoringQueue.submit` catches exactly that exception, removes the id from its own `inFlight`
set, and logs a warning — so the sweep can re-enqueue the same id on its next pass instead of the id
being marked in-flight forever (which a discarding rejection policy would cause)
(repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L52-L68, repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L15-L19).

`ScoringQueue` also deduplicates: an id already queued or running (tracked in a
`ConcurrentHashMap`-backed `inFlight` set) is never submitted twice, and it is released whether
scoring succeeds, throws, or is rejected, via a `finally` block
(repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L28-L30,#L72-L80). No `@Async`
annotation is used anywhere in the pipeline — every handoff to this executor is an explicit
`executor.execute(...)` call, so the flow of work is traceable without reflection-based dispatch.

## Status endpoint and frontend polling

`InterestStatusService.status()` assembles the `InterestStatus` record served at
`GET /api/interest/status` from live sources, all read without side effects — reading the breaker
state does not trip or reset it, and cold start is delegated to `InterestService.isColdStart()`
rather than reimplemented (repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L12-L30, repo://src/main/java/org/bartram/myfeeder/controller/InterestStatusController.java#L10-L19):

| Field | Source | Meaning |
|---|---|---|
| `configured` | `jevApiClient.isConfigured()` | a TypeSafe API key is set |
| `breakerState` | `circuitBreakerRegistry.circuitBreaker("jev").getState().name()` | `CLOSED`/`OPEN`/`HALF_OPEN`/`FORCED_OPEN`, passed through verbatim, point-in-time |
| `coldStart` | `InterestService.isColdStart()` | no topics configured yet |
| `eligibleUnscored` | `ArticleScoreStore.counts(cutoff)` | eligible articles with no row, or `FAILED` under 3 attempts |
| `failed` | `ArticleScoreStore.counts(cutoff)` | eligible articles whose `FAILED` row exhausted 3 attempts |
| `tiers` | `myfeeder.interest.blend.tiers` | badge thresholds (`high`, `neutral`) for the display score |

(repo://src/main/java/org/bartram/myfeeder/service/InterestStatus.java#L7-L22, repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L71-L76,#L231-L239)

Both counts come from a single `ArticleScoreStore.counts` query, so `eligibleUnscored` and `failed`
are always a consistent snapshot of the same moment
(repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L13-L15, repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L231-L239).

On the frontend, `useInterestStatus` (TanStack Query) refetches on every dialog open (`staleTime: 0`,
since the server owns `coldStart`) and polls every **15 seconds** only while
`configured && !coldStart && eligibleUnscored > 0`
(repo://src/main/frontend/src/hooks/useInterest.ts#L14-L29). Critically, this condition keeps polling
through an `OPEN` breaker: it does not check `breakerState` at all, because an open breaker
self-recovers through Resilience4j's automatic `HALF_OPEN` transition and the sweep resumes on its
own, so the UI should keep showing the same "N waiting" line draining rather than stop polling on a
breaker trip. `useInterestTiers` shares the same query cache key but never polls itself
(`staleTime: Infinity`), only reading the `tiers` field once it is cached
(repo://src/main/frontend/src/hooks/useInterest.ts#L31-L42).

## Incident response: throttle and stop levers

Three levers exist to slow or stop the pipeline without waiting for a code change; the exact
commands live in the [Operations Runbook](../operations/runbook.md#jev-scoring-incidents-throttle-and-emergency-stop-levers)
and are only summarized here:

1. **Durable throttle** — lower `myfeeder.interest.sweep-batch-size` and/or lengthen
   `myfeeder.interest.sweep-delay` in `application.yaml` and ship a normal release
   (repo://src/main/resources/application.yaml#L32-L39).
2. **Emergency throttle without a release** — `kubectl set env deploy/myfeeder
   MYFEEDER_INTEREST_SWEEPBATCHSIZE=<n>` overrides the batch size on the live Deployment (this
   restarts the pod). Once a durable value lands in `application.yaml` and ships through a normal
   release, the override must be explicitly removed with `kubectl set env deploy/myfeeder
   MYFEEDER_INTEREST_SWEEPBATCHSIZE-` before the next Helm upgrade — otherwise a Helm three-way merge
   can leave the stale out-of-band env var silently overriding the new yaml value.
3. **Emergency full stop** — redeploy with `MYFEEDER_TYPESAFE_API_KEY` unset/blank. The app-owned
   `TypeSafeClient` bean backs off on a blank key rather than failing startup (see
   [Jev / TypeSafe Integration](../integrations/jev-typesafe.md)), so this cleanly disables
   all interest scoring, and `jevApiClient.isConfigured()` returning false makes both the listener
   and the sweep no-op.

Across all of these, `myfeeder.interest.concurrency` should stay at 1 (D-07), and the TypeSafe SDK's
own retry layer should never be re-enabled alongside the single Resilience4j `jev` retry — stacking a
second retry layer multiplies outbound calls during exactly the kind of rate-limit incident these
levers exist to relieve.

## Related pages

- [Interest Ranking Domain Model](../domain/interest-ranking.md) — schema, cold start, rubric
  versioning, and score/engagement invariants.
- [Jev / TypeSafe Integration](../integrations/jev-typesafe.md) — the client bean, transport,
  retry/circuit-breaker configuration, and event logging.
- [Operations Runbook](../operations/runbook.md) — exact throttle/emergency-stop commands and
  required secrets.
- [Engagement Learning Workflow](engagement-learning.md) — how engagement signals
  feed back into learned topic weights after scoring.
- [Feed Lifecycle Workflow](feed-lifecycle.md) — how `ArticlesIngestedEvent` is
  produced upstream of `InterestScoringListener`.
- [Testing Guide](../testing/guide.md) — why tests never exercise a live Jev call.
