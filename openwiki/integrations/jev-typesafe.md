---
type: Integration
title: Jev (TypeSafe) Scoring Integration
description: Documents how myfeeder calls the Jev/TypeSafe interest-scoring API — the app-owned TypeSafeClient bean, its dedicated Reactor Netty transport, the single Resilience4j retry layer and jev circuit breaker, fixed-format event logging, and the exception-to-HTTP-status mapping.
tags: [integration, jev, typesafe, resilience4j, external-api, interest-ranking]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-0a50732f461f501fbe68e757
    resource: repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-1f9e2cb53a6eac922be73dec
    resource: repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java
  - id: openwiki-source-1ccecc8d0cb9715b566fdff9
    resource: repo://src/main/java/org/bartram/myfeeder/integration/JevApiClient.java
  - id: openwiki-source-bfd9e6b64553ce72d0555fce
    resource: repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Jev (TypeSafe) Scoring Integration

Jev is TypeSafe's judgment API (`org.springaicommunity.typesafe`). myfeeder sends each newly ingested article's profile/topic "state" to Jev and gets back a structured judgment (a `Score` against the reader's interest profile plus one `Noul` per topic), which the [Interest Ranking](../domain/interest-ranking.md) domain blends into a 0–100 priority score at query time. This page covers the integration boundary itself: the app-owned client bean, its transport, the resilience configuration tuned for a billed external API, event logging, and how Jev failures surface as HTTP responses. For how the scores are produced, stored and consumed, see the [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) workflow and [Interest Ranking](../domain/interest-ranking.md) domain page.

## Call boundary

`JevApiClient` is a single-method, generic pass-through interface:

```java
JevJudgment judge(Map<String, ?> state, Map<String, ? extends Question> questions);
```

It knows nothing about articles, profiles, or topics — callers build the SDK `Noul`/`Score` question objects themselves. `isConfigured()` is a plain predicate (`StringUtils.hasText(TypeSafeProperties.getApiKey())`) that never calls Jev and is never wrapped by the circuit breaker or retry, so checking configuration state can't itself trip the breaker. `JevApiClientImpl.judge`:

1. Calls `requireConfigured()`, throwing `JevNotConfiguredException` with zero HTTP requests when the key is blank.
2. Validates arguments (`Assert.notNull(state)`, `Assert.notEmpty(questions)`), and asserts every question is a `Noul` or `Score` — a `Choice` question would be billed and then silently dropped by `JevJudgment`, so it is rejected before the HTTP call with an `IllegalArgumentException` that the `jev` breaker ignores.
3. Copies the caller's state into a new `LinkedHashMap`, preserving iteration order, and drops null values. The caller's map is never mutated, and an empty state is sent as `{}`.
4. Calls `client.systemOne(cleaned, questions)`. On `TypeSafeAuthenticationException`/`TypeSafePermissionDeniedException` it logs `TypeSafe rejected the API key (status {}, requestId {})` — status and request id only, never the exception message or response body, which can echo request content — then rethrows.
5. Checks every requested answer is present and of the right kind via the SDK's `noul`/`score` accessors (which throw `TypeSafeMissingAnswerException`/`TypeSafeAnswerTypeException` on mismatch), then returns `JevJudgment.from(response)`.

`@CircuitBreaker(name = "jev")` and `@Retry(name = "jev")` sit directly on `judge`, with the breaker annotation listed first (outer aspect) and no `fallbackMethod` on either — so typed SDK exceptions, `JevNotConfiguredException`, and `CallNotPermittedException` (breaker open) all propagate unchanged to the caller instead of being wrapped into something generic.

```mermaid
sequenceDiagram
    participant Caller
    participant Judge as JevApiClientImpl.judge
    participant Breaker as jev circuit breaker
    participant Retry as jev retry
    participant Client as TypeSafeClient
    participant Jev as TypeSafe Jev API

    Caller->>Judge: judge(state, questions)
    Judge->>Breaker: enter (outer, order 1)
    Breaker->>Retry: enter (order 2)
    Retry->>Client: systemOne(state, questions)
    Client->>Jev: POST request
    Jev-->>Client: 429 / 5xx / timeout
    Retry->>Client: systemOne(state, questions) (attempt 2, after wait)
    Client->>Jev: POST request
    Jev-->>Client: 200 SystemOneResponse
    Retry-->>Breaker: success
    Breaker-->>Judge: success recorded
    Judge-->>Caller: JevJudgment
```
*Call flow for one `judge()` invocation that needs one retried attempt: the breaker wraps the retry and records one outcome for the whole logical call, not per attempt.*

## Why the app owns the `TypeSafeClient` bean

`config/TypeSafeConfig` defines the `TypeSafeClient` `@Bean` itself instead of relying on the `spring-ai-starter-typesafe` auto-configuration:

- The starter's own bean definition asserts that `spring.ai.typesafe.api-key` has text, so a blank `MYFEEDER_TYPESAFE_API_KEY` would crash the pod at startup. Defining the bean in the app makes the starter's `@ConditionalOnMissingBean` back off; a missing or blank key then only disables Jev calls (`isConfigured()` returns false, `judge()` throws `JevNotConfiguredException`), never the app.
- When the key is blank, the bean's construction logs exactly `TypeSafe Jev not configured; interest scoring disabled` at INFO — fixed text only, never the key, its length, or its prefix.
- The key is read only through the SDK's `Supplier<String>` overload of `.apiKey(...)`, never the `String` overload (which asserts non-blank text at build time) and never logged.
- `.baseUrl(properties.getBaseUrl())` is set explicitly so the SDK never falls back to its own `TYPESAFE_*` environment variables, which would otherwise let an unrelated env var silently redirect Jev traffic.
- The bean gets its own Reactor Netty request factory, built with `ClientHttpRequestFactoryBuilder.reactor()` and connect timeout `TypeSafeConfig.JEV_CONNECT_TIMEOUT` (5s) / read timeout `spring.ai.typesafe.timeout` (30s in `application.yaml`). It is set on a `restClientBuilder.clone()` of the auto-configured `RestClient.Builder`, which keeps the shared User-Agent customizer and observations while leaving the feed-fetch/Raindrop transport, and the global `spring.http.clients` 5s/30s settings, completely untouched. Never build a second `TypeSafeClient` bean or point another integration's `RestClient` at this transport.

```java
ReactorClientHttpRequestFactory requestFactory = ClientHttpRequestFactoryBuilder.reactor()
        .build(HttpClientSettings.defaults().withTimeouts(JEV_CONNECT_TIMEOUT, properties.getTimeout()));
return TypeSafeClient.builder()
        .apiKey(() -> Objects.requireNonNullElse(properties.getApiKey(), ""))
        .baseUrl(properties.getBaseUrl())
        .defaultModel(properties.getModel())
        .timeout(properties.getTimeout())
        .retryPolicy(properties.toRetryPolicy())
        .restClientBuilder(restClientBuilder.clone().requestFactory(requestFactory))
        .build();
```

## The single retry layer

`spring.ai.typesafe.retry.max-retries` is pinned to `0` in `application.yaml`, disabling the TypeSafe SDK's own retry policy entirely. The Resilience4j `jev` retry instance is therefore the **only** retry layer:

- `max-attempts: 3`, waiting 1s then 2s by default (`resilience4j.retry.instances.jev.wait-duration: 1s`, doubled per attempt).
- `TypeSafeConfig.jevRetryInterval` is a `RetryConfigCustomizer` that replaces the wait-duration interval function: when the thrown exception is `TypeSafeRateLimitException` and it carries a non-null `retryAfterMs()`, the wait is that value clamped to `[0, MAX_RETRY_AFTER_MS]` (10,000 ms); otherwise it falls back to `base.toMillis() * 2^(attempt-1)` (1s, then 2s), where `base` is read from `resilience4j.retry.instances.jev.wait-duration` via `Binder` (not `@Value`, because `ApplicationContextRunner` has no `Duration` conversion service).
- `retry-exceptions` limits retrying to `TypeSafeRateLimitException` (429), `TypeSafeInternalServerException`/overloaded 5xx, and `TypeSafeApiConnectionException` (connection failures and timeouts — a read timeout on the Jev transport surfaces as this base type, not `TypeSafeApiTimeoutException`). `ignore-exceptions` excludes `JevNotConfiguredException`. Crucially, 400 (`TypeSafeBadRequestException`), 422 (`TypeSafeUnprocessableEntityException`), 401 (`TypeSafeAuthenticationException`), and 403 (`TypeSafePermissionDeniedException`) are never retried: each attempt is a billed Jev call, and retrying a request the server has already rejected as malformed or unauthorized would only multiply cost without changing the outcome.

**Do not re-enable the SDK's own retries.** Setting `spring.ai.typesafe.retry.max-retries` above 0 would stack a second retry layer on top of the Resilience4j one, multiplying the number of billed calls made for a single logical `judge()` invocation (and multiplying 429s instead of absorbing them).

## The `jev` circuit breaker

`resilience4j.circuitbreaker.circuit-breaker-aspect-order: 1` and `resilience4j.retry.retry-aspect-order: 2` make the breaker the **outer** aspect around the retry (lower order wraps higher order), so it records exactly one outcome per logical `judge()` call — not one per retry attempt. The `jev` instance:

| Setting | Value |
|---|---|
| `sliding-window-type` | `COUNT_BASED` |
| `sliding-window-size` | 20 |
| `minimum-number-of-calls` | 10 |
| `failure-rate-threshold` | 50% |
| `slow-call-duration-threshold` | 15s |
| `slow-call-rate-threshold` | 50% |
| `wait-duration-in-open-state` | 60s |
| `automatic-transition-from-open-to-half-open-enabled` | `true` |
| `permitted-number-of-calls-in-half-open-state` | 3 |

Because `automatic-transition-from-open-to-half-open-enabled` is `true`, the breaker moves from OPEN to HALF_OPEN on its own after 60s, without needing an inbound call to trigger the transition — so a scoring sweep paused by an OPEN breaker resumes scoring on its own once the window elapses.

`ignore-exceptions` for the breaker lists `JevNotConfiguredException`, `TypeSafeBadRequestException`, `TypeSafeUnprocessableEntityException`, `TypeSafeMissingAnswerException`, `TypeSafeAnswerTypeException`, and `IllegalArgumentException`. These are deliberately excluded from counting as failures:

- `JevNotConfiguredException` (and any equivalent "Jev is simply not configured" state) must never count as a breaker failure — an unconfigured key is a static precondition, not a transient fault, and letting it accumulate failures would open the breaker for reasons unrelated to Jev's actual availability.
- Per-article 400/422/malformed-question errors are the caller's fault, not Jev's, and happen per-article rather than systemically.

**401/403 (`TypeSafeAuthenticationException`/`TypeSafePermissionDeniedException`) are notably absent from `ignore-exceptions`** — they are recorded as failures like any other error. This is intentional: an invalid or revoked API key should open the breaker (after `minimum-number-of-calls` recorded failures reach the 50% threshold) so that repeated calls stop hammering Jev with a key that will never succeed, rather than being silently ignored forever.

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> OPEN: failure rate >= 50% or slow-call rate >= 50% over last 20 calls (min 10)
    OPEN --> HALF_OPEN: automatic after 60s (wait-duration-in-open-state)
    HALF_OPEN --> CLOSED: trial calls succeed
    HALF_OPEN --> OPEN: trial calls fail
```
*The `jev` circuit breaker's state machine. 401/403 count toward the failure rate; `JevNotConfiguredException` and per-article 400/422 errors never do.*

## Jev event log lines

`config/JevEventLogging` (a `@Configuration` bean) subscribes to the event publishers of the same `jev` `Retry` and `CircuitBreaker` instances the `@CircuitBreaker`/`@Retry` aspects on `JevApiClientImpl.judge` use (fetched by name via `CircuitBreakerRegistry`/`RetryRegistry`, which are get-or-create registries). It only observes; it never reconfigures either instance. It logs three fixed-format lines, each carrying only exception **simple class names** and **numbers** — never an exception message, a response body, or the API key:

- `Jev retry attempt {N} after {ExceptionSimpleName} (waiting {M} ms)` at INFO, on every retry attempt.
- `Jev retries exhausted after {N} attempts: {ExceptionSimpleName}` at WARN, fired only when a retryable call has used all its attempts.
- `Jev circuit breaker {STATE_TRANSITION} (failure rate {X}%, slow-call rate {Y}%)` at WARN, on every breaker state transition. `STATE_TRANSITION` is `StateTransition.name()` (e.g. `CLOSED_TO_OPEN`), not its prose `toString()`.

To find these lines in production:

```bash
kubectl -n myfeeder logs deploy/myfeeder | grep 'Jev '
```

## Exception-to-HTTP-status mapping

`GlobalExceptionHandler` maps Jev-specific exceptions to `ProblemDetail` responses. Every detail string is fixed, app-owned text — a TypeSafe exception's message or response body is never echoed into a response, since either can reflect request content back to the client:

| Exception | HTTP status | Title / detail |
|---|---|---|
| `JevNotConfiguredException` | 503 | "Jev not configured" — the exception's own fixed message |
| `CallNotPermittedException` (breaker open) | 503 | "Jev unavailable" — "Jev is temporarily unavailable" |
| `TypeSafeBadRequestException` / `TypeSafeUnprocessableEntityException` | 422 | "Jev rejected the request" — "Jev rejected the request (HTTP `{status}`)" |
| any other `TypeSafeException` (catch-all: 429, 5xx, 401/403, connection timeouts, missing-answer errors) | 503 | "Jev request failed" — "The Jev request failed. Try again later." |

## Configuration reference

`src/main/resources/application.yaml`:

```yaml
spring:
  ai:
    typesafe:
      api-key: ${MYFEEDER_TYPESAFE_API_KEY:}
      model: jev-1.13.0
      timeout: 30s
      retry:
        max-retries: 0

resilience4j:
  circuitbreaker:
    circuit-breaker-aspect-order: 1
    instances:
      jev:
        sliding-window-type: COUNT_BASED
        sliding-window-size: 20
        minimum-number-of-calls: 10
        failure-rate-threshold: 50
        wait-duration-in-open-state: 60s
        slow-call-duration-threshold: 15s
        slow-call-rate-threshold: 50
        permitted-number-of-calls-in-half-open-state: 3
        automatic-transition-from-open-to-half-open-enabled: true
        ignore-exceptions:
          - org.bartram.myfeeder.integration.JevNotConfiguredException
          - org.springaicommunity.typesafe.exception.TypeSafeBadRequestException
          - org.springaicommunity.typesafe.exception.TypeSafeUnprocessableEntityException
          - org.springaicommunity.typesafe.exception.TypeSafeMissingAnswerException
          - org.springaicommunity.typesafe.exception.TypeSafeAnswerTypeException
          - java.lang.IllegalArgumentException
  retry:
    retry-aspect-order: 2
    instances:
      jev:
        max-attempts: 3
        wait-duration: 1s
        retry-exceptions:
          - org.springaicommunity.typesafe.exception.TypeSafeRateLimitException
          - org.springaicommunity.typesafe.exception.TypeSafeInternalServerException
          - org.springaicommunity.typesafe.exception.TypeSafeApiConnectionException
        ignore-exceptions:
          - org.bartram.myfeeder.integration.JevNotConfiguredException
```

The model (`jev-1.13.0`) is pinned so every stored score records which model produced it. The 30s read timeout reflects calibration showing ~2.6s average and >5s cold-start latency for a profile plus up to 25 topics.

## Related pages

- [Interest Ranking](../domain/interest-ranking.md) — the domain model that stores and blends Jev's raw outputs into a 0–100 score.
- [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) — how articles reach `judge()` via the scoring executor and sweep, and how transient vs. permanent failures affect the eligibility window.
- [Raindrop.io Integration](raindrop.md) — the sibling external integration; compares the API-client-bean resilience pattern and the not-configured/ignore-exceptions convention.
- [Operations Runbook](../operations/runbook.md) — throttle levers and emergency-stop procedures for Jev calls in production.
