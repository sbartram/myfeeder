---
type: architecture
title: Interest Ranking & Engagement Learning Architecture
description: Runtime shape of the Jev-based interest-scoring subsystem - the app-owned TypeSafeClient bean, the bounded scoring executor/queue, the periodic sweep, event-driven ingest scoring, and the query-time blend that re-ranks articles without extra Jev calls.
tags: [interest-scoring, jev, resilience4j, scoring-executor, interest-ranking, engagement-learning]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-488238bd6a4828fc54072530
    resource: repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java
  - id: openwiki-source-0a50732f461f501fbe68e757
    resource: repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-94dc2121850c84810cb8a419
    resource: repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java
  - id: openwiki-source-e10d497b6eb67a010f44960a
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java
  - id: openwiki-source-2a86193d3842f7c072ad71de
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java
  - id: openwiki-source-de3e8d1e24d1b39e66e69043
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java
  - id: openwiki-source-54ee9600bde3e6d1f8016bed
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestService.java
  - id: openwiki-source-deb596a17c9668be4b3a78b3
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java
  - id: openwiki-source-22946ccab0653a9123a1669a
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java
  - id: openwiki-source-4805f4a78501939aafe493fa
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

## Scope

This page documents the **runtime machinery** around interest scoring: how an article gets a Jev
judgment, how that judgment is stored, and how reads turn stored judgments into the Priority sort
and the "Why N?" badge. The scoring math itself (hinge transform, learned weight formulas, caps,
schema) is owned by [Interest Scoring Model](../domain/interest-scoring-model.md); the external
Jev client and its resilience configuration are owned by [Jev Integration](../integrations/jev.md).
This page cross-links both rather than repeating their detail.

## Design: store raw, blend at query time

Scoring writes **raw Jev outputs only**, once per article: `article_score` holds the profile
`Score` (value, max level, confidence) and `article_topic_score` holds one `Noul` per topic, written
by `ArticleScoreStore#writeScored` from [ArticleScoringService](../../src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java).
Nothing about topic weights, thumbs votes, or engagement is baked into those rows.

Every read - the Priority sort, the id-scoped badge lookup, and the "Why N?" breakdown - goes
through the same blend built in
[InterestScoreQueries](../../src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L24-L37),
so the sort order and the displayed badge can never disagree. The blend is a chain of CTEs built by
`LEARNED_CTE` (`repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L117-L148`):

- `learned` - sums `vote * max(0, (noul-0.5)*2)` per topic from `article_feedback` joined to
  `article_topic_score`, honoring `topics_narrowed`/`article_feedback_topic` picks.
- `engaged` - collapses `article_engagement` to one `MAX(strength)` per article (a save beats an
  open; one article counts once), excluding any article that already has a thumbs vote (the vote
  replaces the engagement signal).
- `eng_learned` - sums `strength * hinge` per topic over SCORED articles, with no age/read window.
- `eff` - scales the thumbs sum by `learnRate` and clamps it to `+/- learnedCap`; scales the
  engagement sum the same way and caps it at `engagementCap` with a zero floor (`cap 0` disables
  engagement learning regardless of weights); both are forced to 0 when the topic's base weight is
  negative.
- `eff2` - applies the sign clamp inside `-50..+50` once, producing `w_thumbs` (thumbs-only
  effective weight) and `w` (thumbs + engagement effective weight), so
  `baseWeight + learnedWeight == weight` always holds.

Because the blend runs on every read, **editing a topic's base weight, casting or retracting a
thumbs vote, or opening/saving an article all change the served rank and badge immediately** -
no re-scoring, no extra Jev call, and no write to the score tables. `InterestScoreQueries` is
read-only: it never changes read/starred state and never calls Jev
(`repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L26-L28`). The
formulas behind `learned`/`eng`/`eff2` and the resulting 0-100 badge math are detailed in
[Interest Scoring Model](../domain/interest-scoring-model.md); this page only establishes that
the blend, not the stored row, is the source of truth for rank and badge.

### Flow: ingest to Priority view

```mermaid
flowchart TD
    Ingest["Feed poll commits new articles\n(ArticlesIngestedEvent)"] --> Listener["InterestScoringListener\n(AFTER_COMMIT listener)"]
    Sweep["InterestScoringSweep\n(fixedDelay/initialDelay)"] --> Queue
    Listener --> Queue["ScoringQueue\n(in-flight dedup set)"]
    Queue -->|executor.execute| Executor["interestScoringExecutor\n(concurrency 1, queue 1000)"]
    Executor --> Scorer["ArticleScoringService.score"]
    Scorer -->|"judge(state, questions)"| Jev["Jev via TypeSafeClient\n(breaker + retry)"]
    Jev --> Scorer
    Scorer -->|"write-once"| Store["article_score / article_topic_score\n(raw Score + Noul)"]
    Store --> Blend["InterestScoreQueries blend CTEs\n(learned, engaged, eng_learned, eff, eff2)"]
    Votes["article_feedback (thumbs)"] --> Blend
    Engagement["article_engagement (open/save)"] --> Blend
    Weights["interest_topic.weight edits"] --> Blend
    Blend --> Priority["Priority view: sort + 0-100 badge + Why breakdown"]
```
*Ingest-time and sweep-time paths both converge on the single scoring executor; every subsequent
read re-runs the blend over the stored raw outputs plus the latest weights/votes/engagement.*

## Scoring executor and queue

The Jev call never runs inline on the poller or the scheduler thread. A dedicated bean,
`interestScoringExecutor`
(`repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L26-L36`), is a
`ThreadPoolTaskExecutor` with core and max pool size both set to
`myfeeder.interest.concurrency` (1) and a bounded queue of `myfeeder.interest.queue-capacity`
(1000, `repo://src/main/resources/application.yaml#L33-L36`). It is registered as a **non-default**
bean (`defaultCandidate = false`) so it does not make Boot's
`@ConditionalOnMissingBean(Executor.class)` back off and silently remove the application's own
`applicationTaskExecutor`; consumers inject it by name with
`@Qualifier(InterestScoringConfig.EXECUTOR)`
(`repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L7-L19`).

[ScoringQueue](../../src/main/java/org/bartram/myfeeder/service/ScoringQueue.java) is the single
submission point. It keeps an in-memory `ConcurrentHashMap`-backed set of article ids currently
queued or running (`inFlight`) so the same id is never submitted twice; the id is released when
scoring ends, even on an unexpected exception, or when the executor rejects the submission
(`repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L50-L68`). Because the pool's
core and max size are equal, a full queue causes Spring's default **abort** rejection policy to
throw `TaskRejectedException` rather than growing threads or silently discarding work; `ScoringQueue`
catches that exception, removes the id from `inFlight`, and logs a count so the next sweep can
re-enqueue it — a discarding policy would instead leave the id marked in flight forever
(`repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L15-L19`,
`repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L58-L64`). `remainingCapacity()`
reports free queue slots for a `ThreadPoolTaskExecutor` (unbounded for any other `TaskExecutor`
implementation), which the sweep uses to size its batch
(`repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L84-L89`).

## Ingest-time scoring

When a feed poll commits new articles it publishes an `ArticlesIngestedEvent`.
[InterestScoringListener](../../src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java)
is a `@TransactionalEventListener` bound to `AFTER_COMMIT` with `fallbackExecution = true`, so it
also fires when the publishing code has no transaction
(`repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java#L26-L35`). It runs
inline on the single polling thread, so it must never throw back into the poll's error bookkeeping:
it checks `jevApiClient.isConfigured()`, then calls `ScoringQueue.submitIngested`, swallowing any
`RuntimeException` into a warning log. `submitIngested` re-filters the ids through the same
eligibility predicate the sweep uses (`store.filterNeedingScoring`,
`repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L44-L48`) before submitting them
newest first, so an article that aged out or was already scored between publish and commit is not
queued.

## The periodic sweep

[InterestScoringSweep](../../src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java) is
the **only drain loop**: it is what performs the launch backfill, recovers after an outage, picks up
articles once a profile/API key is first configured, and drains the Re-score queue after a rubric
edit. It is a `@Scheduled` method with `fixedDelayString = myfeeder.interest.sweep-delay` (2 minutes)
and `initialDelayString = myfeeder.interest.sweep-initial-delay` (1 minute)
(`repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L39-L41`,
`repo://src/main/resources/application.yaml#L34-L36`). Each run:

1. Returns immediately if Jev is unconfigured (blank API key).
2. Returns immediately if the `jev` circuit breaker is `OPEN` or `FORCED_OPEN`; `HALF_OPEN` is
   allowed to run, so Resilience4j's automatic `OPEN -> HALF_OPEN` transition resumes scoring on its
   own without sweep-side bookkeeping.
3. Returns immediately during cold start (`InterestService.isColdStart()` - blank profile text and
   zero topics, the single predicate every gate reuses:
   `repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L127-L136`).
4. Computes `room = scoringQueue.remainingCapacity()` and returns if there is none.
5. Selects at most `min(room, sweep-batch-size)` (batch size 50) article ids still needing scoring,
   newest first, and submits them via `ScoringQueue.submit`, so a backlog never makes fresh arrivals
   wait behind older articles
   (`repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L43-L66`).

The sweep runs on the shared scheduler thread and only selects/enqueues ids; the actual Jev call
happens on the `jev-score-` executor thread, so a slow or retried judgment never blocks the next
sweep tick.

## Scoring one article: eligibility, the call, and mid-call invalidation

[ArticleScoringService.score](../../src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java)
scores exactly one article per invocation and uses no transaction around the Jev call, so a database
connection is never held across the HTTP request and its retries - only `ArticleScoreStore.writeScored`
is transactional
(`repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L28-L32`). The method:

1. Re-checks `jevApiClient.isConfigured()` and `interestService.isColdStart()` (the single SCOR-06
   gate, never reimplemented) and returns if either holds
   (`repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L46-L48`).
2. Loads the candidate; an empty result means the article is read, aged out of the eligibility
   window, or already scored, and the method returns with no attempt.
3. Writes a skipped row if the article has no GUID or no judgeable text, instead of ever attempting
   a Jev call for it.
4. **Snapshots the profile and topics before the call** (`interestService.getProfile()`,
   `interestService.listTopics()`), builds the question map, and calls `jevApiClient.judge(state,
   questions)`. The service never checks the circuit breaker itself, so a `judge()` call is allowed
   to probe a `HALF_OPEN` breaker.
5. On a `RuntimeException`, `ScoringFailure.isTransient` classifies it
   (`repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java#L28-L35`): rate limits,
   5xx, connection failures, a not-permitted call (open breaker), an unconfigured client, and
   401/403 are all transient — no row is written and no attempt is recorded, since the breaker
   already pauses the sweep for these. Anything else (including an unanticipated exception type) is
   permanent and is written via `store.writeFailed`, bounding retries to a fixed attempt count
   instead of re-billing every sweep.
6. **Mid-call invalidation (the rubric race):** a Jev call can take on the order of 90 seconds with
   retries. After `judge()` returns, the service re-reads the current profile version and topic
   id-to-version map and compares them with the snapshot taken before the call
   (`sameRubric`, `repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L139-L148`).
   Versions bump only when judged text actually changes, so a name- or weight-only edit still counts
   as the same rubric. If the rubric changed while the call was in flight (e.g. the profile or a
   topic was edited just before a Re-score), the service **discards the judgment, writes nothing,
   and records no attempt** — it logs at debug level and lets the sweep re-pick the article against
   the now-current rubric
   (`repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L95-L100`). This
   prevents a write-once `SCORED` row from permanently pinning answers to a rubric that no longer
   exists.
7. An answer that fails schema validation (`isValid`: every requested noul present, finite, in
   `[0,1]`; a requested profile score finite, in `[0, maxLevel]`, with finite confidence) is treated
   as a **failed attempt**, not a write, and not a silent retry loop.
8. On success, `store.writeScored` persists the raw outputs write-once; if the write itself throws,
   the service records a failed attempt instead, since the call was already billed and an unrecorded
   failure would let the sweep re-bill it indefinitely.

## Resilience: breaker, retry, and their logging

The `jev` Resilience4j circuit breaker and retry instances wrap `JevApiClient.judge` via the SDK's
own aspects. **Aspect order is explicit and fixed**: `circuit-breaker-aspect-order: 1` (outer) and
`retry-aspect-order: 2` (inner,
`repo://src/main/resources/application.yaml#L59-L60`,
`repo://src/main/resources/application.yaml#L92-L93`), so the breaker wraps the retry and records
exactly one outcome per logical call — a call that is retried three times and ultimately succeeds
still counts as one success to the breaker's sliding window, not four.

The breaker's `ignore-exceptions` deliberately **excludes** `TypeSafeAuthenticationException` and
`TypeSafePermissionDeniedException`: a bad or revoked API key is meant to trip the breaker, not be
silently absorbed. It ignores `JevNotConfiguredException` and a handful of client-side validation
exceptions (bad request, unprocessable entity, missing/mismatched answer shape,
`IllegalArgumentException`) that represent a malformed request rather than a remote failure
(`repo://src/main/resources/application.yaml#L82-L90`). The retry instance only retries rate limits,
5xx, and connection failures - not the client-side validation exceptions - over 3 attempts
(`repo://src/main/resources/application.yaml#L94-L109`).

**Retry-after handling**: `TypeSafeConfig.jevRetryInterval`
(`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L62-L79`) replaces
Resilience4j's wait-duration interval function for the `jev` retry instance. When the thrown
exception is a `TypeSafeRateLimitException` carrying a server-supplied `retryAfterMs`, the wait is
that value clamped to `[0, MAX_RETRY_AFTER_MS]` (10,000 ms); otherwise it backs off exponentially
from the configured base wait duration (1s, doubling per attempt: 1s, then 2s). This keeps
Resilience4j as the single retry layer while still honoring a 429's `Retry-After` hint.

[JevEventLogging](../../src/main/java/org/bartram/myfeeder/config/JevEventLogging.java) subscribes to the
same named breaker/retry instances' event publishers (get-or-create by name, so it observes exactly
the instances the `judge` aspects use) and logs fixed-text lines only — the exception's simple class
name and numbers, never a message, response body, or the API key
(`repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L18-L23`):

- `onRetry`: attempt number, exception class name, and wait interval in ms.
- `onError` (retries exhausted): attempt count and exception class name.
- `onStateTransition`: the breaker's `StateTransition.name()` (e.g. `CLOSED_TO_OPEN`, chosen over
  its prose `toString()`), plus the current failure rate and slow-call rate.

These log lines are the operational evidence channel for confirming the breaker stayed `CLOSED`
during a backfill and that rate limits were absorbed by the retry; see
[Operations Runbook](../operations/runbook.md) for how they are used operationally and
[Jev Integration](../integrations/jev.md) for the full client/exception/config reference.

## Why TypeSafeConfig owns the TypeSafeClient bean

[TypeSafeConfig](../../src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java) defines the
`TypeSafeClient` bean itself instead of letting the `spring-ai-community` TypeSafe starter
auto-configure it, for three reasons:

- **Blank-key backoff.** The starter's own bean construction asserts that
  `spring.ai.typesafe.api-key` has text, which would crash the pod on startup if
  `MYFEEDER_TYPESAFE_API_KEY` is unset or blank. Defining the bean here, and binding the key through
  a supplier (`() -> ...`) rather than the string overload that asserts text, makes a blank key
  legal at build time: Jev calls are disabled (`isConfigured()` reports false), but the application
  still starts
  (`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L22-L28`,
  `repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L46-L48`). Defining this
  bean is what makes the starter's own `@ConditionalOnMissingBean` back off.
- **Explicit base URL.** `baseUrl` is set explicitly from `TypeSafeProperties` so the SDK never
  silently falls back to its own `TYPESAFE_*` environment variables
  (`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L49-L50`).
- **Jev-only Reactor Netty transport.** The client's `RestClient.Builder` is a `clone()` of the
  auto-configured builder with a dedicated `ReactorClientHttpRequestFactory` set on the clone
  (5s connect timeout, response timeout from `spring.ai.typesafe.timeout`). Cloning preserves the
  shared builder's User-Agent customizer and observations while changing only the Jev client's
  transport and timeouts, leaving every other `RestClient` consumer (feed fetches, Raindrop)
  untouched
  (`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L29-L32`,
  `repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L42-L51`).

The SDK's **own retry is disabled** (`spring.ai.typesafe.retry.max-retries: 0`,
`repo://src/main/resources/application.yaml#L14-L16`) and the client's `retryPolicy` is built from
that same configuration, so the Resilience4j `jev` retry instance is the **only** retry layer; a
double-retrying stack would multiply the effective attempt count and defeat the aspect-order/billing
reasoning above.

## Status, cold start, and eligibility

[InterestStatusService](../../src/main/java/org/bartram/myfeeder/service/InterestStatusService.java)
assembles the status surface from live sources rather than cached state: whether Jev is configured,
the `jev` breaker's current state name (read-only - reading it never trips or resets the breaker),
the cold-start predicate (delegated to `InterestService.isColdStart`, never reimplemented), and
eligible/failed article counts from one `ArticleScoreStore.counts` call plus the configured badge
tier thresholds
(`repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L25-L33`). The
eligibility window itself (`myfeeder.interest.window-days`, 14 days,
`repo://src/main/resources/application.yaml#L31-L31`,
`repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L63-L77`) is the one
`eligibilityCutoff()` both the sweep and `ArticleScoringService` use to find or validate candidates,
so "needs scoring" has a single definition regardless of whether it is reached via sweep, ingest
event, or the status endpoint.

## Related pages

- [Interest Scoring Model](../domain/interest-scoring-model.md) - schema, blend math, caps,
  and the learned-weight formulas summarized above.
- [Jev Integration](../integrations/jev.md) - the Jev client surface, exception taxonomy, and
  full resilience configuration reference.
- [Interest Ranking Lifecycle](../workflows/interest-ranking-lifecycle.md) - the end-to-end
  workflow from profile/topic edits through Re-score to the Priority view.
- [Operations Runbook](../operations/runbook.md) - operational use of the breaker/retry log
  lines and sweep health signals.
- [Architecture Overview](overview.md) - how this subsystem fits the rest of
  the application.
