---
type: Integration
title: TypeSafe Jev Integration
description: Documents the TypeSafe Jev judgment-model integration - the app-owned TypeSafeClient bean, what a judge() call sends and returns, the Resilience4j breaker/retry configuration (including 429 retry-after handling and aspect order), fixed-format event logging, the Jev-specific exception-to-status mapping, and the operational throttle levers used during incidents.
tags: [integration, jev, typesafe, resilience4j, interest-scoring, external-api]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-0a50732f461f501fbe68e757
    resource: repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-1f9e2cb53a6eac922be73dec
    resource: repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java
  - id: openwiki-source-1ccecc8d0cb9715b566fdff9
    resource: repo://src/main/java/org/bartram/myfeeder/integration/JevApiClient.java
  - id: openwiki-source-bfd9e6b64553ce72d0555fce
    resource: repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java
  - id: openwiki-source-8b10caef201106b11757d8a6
    resource: repo://src/main/java/org/bartram/myfeeder/integration/JevJudgment.java
  - id: openwiki-source-2a86193d3842f7c072ad71de
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java
  - id: openwiki-source-2007d56b8e8e8f8b82a51fb9
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleStateBuilder.java
  - id: openwiki-source-22946ccab0653a9123a1669a
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

# TypeSafe Jev Integration

TypeSafe Jev is the external **judgment API** that powers interest scoring in myfeeder. Unlike a
chat model, Jev does not return free text: a call is `systemOne(state, Map<String, Question>)`,
where `state` is a small JSON object of facts and each `Question` is a typed judgment request
(`Noul` — a 0..1 relevance signal, or `Score` — a leveled score with a confidence). The response
carries one typed answer per requested question, never prose. myfeeder uses this to judge how well
an article matches a reader's profile and topic rubric; see [Interest Scoring Model](../domain/interest-scoring-model.md)
for the scoring math and [Interest Ranking & Engagement Learning Architecture](../architecture/interest-ranking.md)
for how `judge()` calls fit into the sweep/query-time blend.

This page follows the same `service validates, client bean carries resilience annotations`
convention established for the outbound Raindrop.io integration — see
[Raindrop.io Integration](raindrop.md) for the pattern's rationale — and
documents Jev's own specifics rather than re-deriving that split.

## The app-owned `TypeSafeClient` bean

`TypeSafeConfig` (`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L33-L58`)
defines the `TypeSafeClient` bean itself instead of letting the TypeSafe Spring AI starter
auto-configure it. The starter's own bean asserts `spring.ai.typesafe.api-key` has text, which
would crash the pod on startup if `MYFEEDER_TYPESAFE_API_KEY` were blank. Defining the bean here
makes the starter's `@ConditionalOnMissingBean` back off, so a missing or blank key only disables
Jev calls — the app still starts (`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L22-L30,L42-L45`).

The client's transport is a Jev-only Reactor Netty request factory (5s connect timeout, response
timeout from `spring.ai.typesafe.timeout`), applied to a `clone()` of the auto-configured
`RestClient.Builder` so the shared User-Agent customizer and observations are kept without
affecting any other bean's transport (`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L45-L56`).
The model is pinned in configuration (`jev-1.13.0`) and the SDK's own retry is turned off
(`spring.ai.typesafe.retry.max-retries: 0`), because the Resilience4j `jev` retry instance is the
only retry layer (`repo://src/main/resources/application.yaml#L9-L18`).

## What a `judge()` call sends and returns

`JevApiClient.judge(Map<String, ?> state, Map<String, ? extends Question> questions)`
(`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClient.java#L17-L32`) is a generic
pass-through: the client knows nothing about articles or topics. `JevApiClientImpl.judge`
(`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L44-L82`):

1. Checks `isConfigured()` and throws `JevNotConfiguredException` if the key is blank
   (`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L37-L42`).
   `isConfigured()` itself never throws, never calls Jev, and is **not** wrapped by the breaker or
   retry (`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClient.java#L9-L14`,
   `repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L33-L36`).
2. Asserts every question is a `Noul` or `Score` — never a `Choice` — before the HTTP call, so an
   unsupported question type never gets billed (`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L52-L56`).
2. Copies the caller's state into a new `LinkedHashMap`, dropping null values, and never mutates
   the caller's map; an empty state is still sent as `{}` and preserves the caller's key order
   (`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L58-L60`,
   `repo://src/main/java/org/bartram/myfeeder/integration/JevApiClient.java#L19-L21`).
3. Calls `client.systemOne(cleaned, questions)`. A 401/403 (`TypeSafeAuthenticationException` /
   `TypeSafePermissionDeniedException`) is logged with only the status and request id before being
   rethrown — never the exception message or body, which can echo request content
   (`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L62-L68`).
4. Checks every requested question has a present, correctly-typed answer; the SDK itself throws
   `TypeSafeMissingAnswerException` or `TypeSafeAnswerTypeException` when it doesn't. Unrequested
   answers in the response are ignored (`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L73-L80`).
5. Returns a `JevJudgment` — an SDK-free record (`model`, `requestId`, `nouls`, `scores`,
   `inputTokens`, `outputTokens`) built from the response, so no TypeSafe SDK type crosses the
   `JevApiClient` boundary (`repo://src/main/java/org/bartram/myfeeder/integration/JevJudgment.java#L10-L44`).

Typed SDK exceptions (`org.springaicommunity.typesafe.exception.*`) and `CallNotPermittedException`
(open breaker) propagate unchanged — there is no fallback method that would swallow or rewrap them
(`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L44-L46`,
`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClient.java#L22-L30`).

### Per-article state: title + summary, with fallback, plus feed name

For interest scoring, `ArticleStateBuilder.build(feedTitle, article)`
(`repo://src/main/java/org/bartram/myfeeder/service/ArticleStateBuilder.java#L29-L37`) builds the
state sent to `judge()`. It carries only factual article text, in this fixed order, with blank
fields omitted:

- `feed` — the feed's title.
- `title` — the article's title, HTML-stripped.
- `summary` — the article's summary, HTML-stripped; if the summary is blank, it **falls back to
  the article's content**, HTML-stripped. The result is truncated to 1500 characters
  (`MAX_SUMMARY_CHARS`) at a word boundary where possible
  (`repo://src/main/java/org/bartram/myfeeder/service/ArticleStateBuilder.java#L22-L23,L29-L36,L52-L72`).

Raw HTML is capped at 50,000 characters before parsing (the bundled jsoup version predates a
known HTML-parsing CVE fix), and titles/summaries — sourced from untrusted feeds — travel only as
state data, never interpolated into question text, since question text is the prompt-injection
surface (`repo://src/main/java/org/bartram/myfeeder/service/ArticleStateBuilder.java#L17-L20,L41-L46`).
Evaluative text (the reader profile, topic descriptions) goes into the *questions*, never into the
state. `ArticleScoringService` skips an article entirely (no Jev call, no stored row) when neither
`title` nor `summary` ends up present (`repo://src/main/java/org/bartram/myfeeder/service/ArticleStateBuilder.java#L78-L80`,
`repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L58-L61`). The same
builder is shared verbatim by the topic preview (`InterestPreviewService`) and the sweep scorer
(`ArticleScoringService`).

## Resilience configuration

### Retry (`resilience4j.retry.instances.jev`)

- **3 attempts** (`max-attempts: 3`), base wait **1s** doubling to **2s** on the second retry
  (`repo://src/main/resources/application.yaml#L99-L102`).
- A `TypeSafeRateLimitException` (HTTP 429) with a server-supplied `retryAfterMs` waits that long
  instead of the exponential backoff, **clamped to 0..10s** (`MAX_RETRY_AFTER_MS`). This is
  implemented by a custom `IntervalBiFunction` installed via `RetryConfigCustomizer`
  (`repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L60-L78`).
- Only **429, 5xx (`TypeSafeInternalServerException`, which covers "overloaded"), and connection/
  timeout failures (`TypeSafeApiConnectionException`)** are retried
  (`repo://src/main/resources/application.yaml#L103-L106`). **400 and 422 are never retried**
  (`TypeSafeBadRequestException`, `TypeSafeUnprocessableEntityException` — the request itself is
  invalid, so retrying wastes attempts) nor are **401/403** retried; `JevNotConfiguredException` is
  also ignored by the retry (`repo://src/main/resources/application.yaml#L106-L107,L83-L89`).

### Circuit breaker (`resilience4j.circuitbreaker.instances.jev`)

- **COUNT_BASED** sliding window of **20** calls, minimum **10** calls before the failure rate is
  evaluated, **50%** failure-rate threshold to open
  (`repo://src/main/resources/application.yaml#L74-L78`).
- **Slow-call** detection: a call over **15s** counts as slow, and a **50%** slow-call rate also
  opens the breaker (`repo://src/main/resources/application.yaml#L78-L80`).
- **OPEN for 60s**, then **automatically transitions to HALF_OPEN** (no probe call required), so a
  sweep paused by an outage resumes on its own once the window elapses
  (`repo://src/main/resources/application.yaml#L76,L82-L83`).
- `JevNotConfiguredException`, 400/422, `TypeSafeMissingAnswerException`,
  `TypeSafeAnswerTypeException`, and `IllegalArgumentException` are **ignored** by the breaker — they
  are caller/config errors, not Jev failures. **401/403 are deliberately *not* ignored**: a bad key
  is recorded as a breaker failure and can open it
  (`repo://src/main/resources/application.yaml#L84-L90`).

### Aspect order: breaker wraps retry

`circuit-breaker-aspect-order: 1` and `retry-aspect-order: 2` (`repo://src/main/resources/application.yaml#L68-L70,L95`)
mean the **circuit breaker is the outer aspect** and the **retry is the inner aspect**: the breaker
records exactly one outcome per logical `judge()` call (success, or final failure after all retries
are exhausted), not one per HTTP attempt. This keeps the breaker's failure-rate accounting aligned
with the caller's view of a single call, regardless of how many times the retry re-sent the request
underneath it.

## Event logging (`JevEventLogging`)

`JevEventLogging` (`repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L27-L45`)
subscribes to the event publishers of the same `CircuitBreaker` and `Retry` registry instances
(named `"jev"`) that the `@CircuitBreaker`/`@Retry` annotations on `JevApiClientImpl.judge` use — it
only observes them, never reconfigures them. It logs exactly three fixed-format line shapes:

```
Jev retry attempt {n} after {ExceptionSimpleName} (waiting {ms} ms)
Jev retries exhausted after {n} attempts: {ExceptionSimpleName}
Jev circuit breaker {STATE_TRANSITION_NAME} (failure rate {x}%, slow-call rate {y}%)
```

Every line carries only the throwable's simple class name and numbers — **never an exception
message, a response body, or the API key** (`repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L20-L24,L31-L36,L39-L43`).
State transitions log `StateTransition.name()` (e.g. `CLOSED_TO_OPEN`), not its prose `toString()`.
Because the text is fixed, grepping production logs for `Jev circuit breaker` or `Jev retr` reliably
surfaces breaker transitions and retry activity without risking a leaked key or article body, e.g.:

```bash
kubectl -n myfeeder logs deploy/myfeeder | grep -E 'Jev (retry|circuit breaker)'
```

## Exception-to-HTTP-status mapping

`GlobalExceptionHandler` maps Jev failures to fixed-text `ProblemDetail` responses that **never
echo the TypeSafe exception message or response body**, since those can contain request content
(`repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L69-L105`):

| Exception | HTTP status | Response detail |
|---|---|---|
| `JevNotConfiguredException` | 503 | the app's own fixed "not configured" text |
| `CallNotPermittedException` (breaker open) | 503 | fixed "Jev is temporarily unavailable" |
| `TypeSafeBadRequestException` / `TypeSafeUnprocessableEntityException` | 422 | fixed text including the upstream HTTP status only |
| any other `TypeSafeException` (429, 5xx, 401/403, connection/timeout, missing-answer, etc.) | 503 | fixed "Jev request failed. Try again later." |

`ScoringFailure` (`repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java#L28-L36`)
applies a parallel classification inside the sweep: 429, 5xx, connection failures/timeouts, an open
breaker, a missing key, and 401/403 are all treated as **transient** — nothing is written and no
scoring attempt is consumed, so the sweep simply retries the article later. Everything else
(including unrecognized errors) is **permanent** and is written as a failed attempt
(`repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java#L14-L18,L39-L50`), bounding
retries for an unanticipated error class instead of re-billing it every sweep.

## Operational throttle levers

Interest scoring's pacing is controlled by `myfeeder.interest.*` properties
(`repo://src/main/resources/application.yaml#L33-L37`, defaults in
`repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L65-L68`):

- **`myfeeder.interest.sweep-batch-size`** (default `50`) — how many candidate articles one sweep
  pass scores.
- **`myfeeder.interest.sweep-delay`** (default `PT2M`) — the pause between sweep passes.

For an incident (e.g. Jev rate-limiting the sweep, or an unexpected cost spike), these can be
lowered without a redeploy or, for a full stop, the API key can be unset:

```bash
# Slow the sweep down (emergency throttle)
kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_INTEREST_SWEEPBATCHSIZE=5

# Emergency stop: disable Jev calls entirely (isConfigured() becomes false, breaker is bypassed)
kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_TYPESAFE_API_KEY-
```

Unsetting `MYFEEDER_TYPESAFE_API_KEY` makes `isConfigured()` return `false`
(`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L33-L36`), which
short-circuits scoring before the breaker or retry are ever touched — this is the hard stop when
even throttling the sweep batch size isn't fast enough. See
[Operations Runbook](../operations/runbook.md) for the full deployment/incident procedure
(`kubectl` context, secrets, and rollout commands).

## Testing

See [Testing Guide](../testing/guide.md) for this repository's general test conventions
(Testcontainers-backed integration tests, frontend Vitest suite). Jev-specific behavior —
`ArticleStateBuilder`'s truncation/fallback rules, the retry interval customizer's retry-after
clamping, and the exception-to-status mapping — is covered by unit tests alongside the
corresponding production classes rather than by live calls to TypeSafe.
