---
type: Integration
title: Jev (TypeSafe) AI Scoring Integration
description: Documents the Jev/TypeSafe client myfeeder uses for interest scoring — the app-owned TypeSafeClient bean, its Jev-only Reactor Netty transport, the single Resilience4j retry/breaker layer that replaces the SDK's own retries, the JevEventLogging event lines, and the exception-to-HTTP-status mapping specific to Jev calls.
tags: [integration, jev, typesafe, resilience4j, circuit-breaker, external-api]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-0a50732f461f501fbe68e757
    resource: repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-1f9e2cb53a6eac922be73dec
    resource: repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Jev (TypeSafe) AI Scoring Integration

Jev is the AI judgment service myfeeder calls (through the `org.springaicommunity:spring-ai-starter-typesafe`
SDK, 0.1.0) to score each eligible article against the user's interest profile and topics. This page is
scoped to the **client/transport/resilience layer**: the app-owned `TypeSafeClient` bean, the Jev-only HTTP
transport, the Resilience4j retry/circuit-breaker configuration, the event logging that makes that
resilience behavior observable in production, and the exception-to-HTTP-status mapping. It follows the
same structure as [Raindrop.io Integration](raindrop.md), the pattern reference for
myfeeder's external integrations.

- For how and when this client is actually invoked (the scoring sweep, the queue, backfill), see
  [workflows/interest-scoring.md](../workflows/interest-scoring.md).
- For what a Jev judgment turns into once persisted (scores, topic breakdowns, the rubric), see
  [domain/interest-ranking.md](../domain/interest-ranking.md).

## Why myfeeder owns the `TypeSafeClient` bean

The TypeSafe starter ships its own `@ConditionalOnMissingBean` `TypeSafeClient` bean, which asserts that
`spring.ai.typesafe.api-key` has text — a blank `MYFEEDER_TYPESAFE_API_KEY` would otherwise crash the pod
at startup. `TypeSafeConfig.typeSafeClient` (repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L21-L34)
defines the bean itself so the starter's bean backs off entirely; a missing or blank key then only
disables Jev calls, never the app:

```java
if (!StringUtils.hasText(properties.getApiKey())) {
    // Fixed text only: never the key, its length or its prefix.
    log.info("TypeSafe Jev not configured; interest scoring disabled");
}
```
(repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L39-L42)

Two more properties of this bean matter operationally:

- **The key is read only through a `Supplier`.** `TypeSafeClient.Builder.apiKey(String)` asserts the
  string has text, which would make a blank key illegal even to *construct* the client; the
  `apiKey(Supplier<String>)` overload only asserts non-null, so `.apiKey(() -> Objects.requireNonNullElse(properties.getApiKey(), ""))`
  lets the bean exist with a blank key, deferring the "is it configured" check to call time. The key is
  never logged anywhere in this path.
- **`baseUrl` is set explicitly** from `TypeSafeProperties.getBaseUrl()`, so the SDK never falls back to
  its own `TYPESAFE_BASE_URL` / `TYPESAFE_API_KEY` / `TYPESAFE_DEFAULT_MODEL` environment variables — the
  only source of truth is `spring.ai.typesafe.*` in `application.yaml`.

(repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L43-L52)

`@EnableConfigurationProperties(TypeSafeProperties.class)` is declared directly on `TypeSafeConfig`
because the starter's own auto-configuration — the only other place that would enable
`TypeSafeProperties` — is itself conditional on the key property being present, and
`@ConfigurationPropertiesScan` in `MyfeederApplication` only covers `org.bartram.myfeeder`.

## Jev-only Reactor Netty transport

`TypeSafeConfig` builds a dedicated `ReactorClientHttpRequestFactory` for Jev traffic and attaches it to a
**`clone()`** of the auto-configured `RestClient.Builder`, not the shared builder itself:

```java
ReactorClientHttpRequestFactory requestFactory = ClientHttpRequestFactoryBuilder.reactor()
        .build(HttpClientSettings.defaults().withTimeouts(JEV_CONNECT_TIMEOUT, properties.getTimeout()));
return TypeSafeClient.builder()
        ...
        .restClientBuilder(restClientBuilder.clone().requestFactory(requestFactory))
        .build();
```
(repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L44-L54)

- **Connect timeout:** 5 seconds, the constant `TypeSafeConfig.JEV_CONNECT_TIMEOUT`
  (repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L36).
- **Read timeout:** `spring.ai.typesafe.timeout`, which defaults to 30 seconds
  (repo://src/main/resources/application.yaml#L11-L17).

Cloning keeps the shared builder's User-Agent customizer and observation registration while giving Jev
calls their own timeouts, independent of the global `spring.http.clients` settings (connect 5s / read 30s)
that the feed-fetch and Raindrop `RestClient` calls use
(repo://src/main/resources/application.yaml#L5-L10). Because `clone()` is used rather than mutating the
injected builder in place, **this Jev-only request factory must never be reused for feed fetching or
Raindrop traffic** — doing so would silently change those paths' timeouts and transport.

## Single retry layer: Resilience4j is the only one

The SDK's own retry is turned off:

```yaml
spring:
  ai:
    typesafe:
      retry:
        max-retries: 0
```
(repo://src/main/resources/application.yaml#L11-L17)

The Resilience4j `jev` retry instance is the sole retry layer (`JevApiClientImpl.judge` carries the
`@Retry(name = "jev")` annotation):

```yaml
resilience4j:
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
(repo://src/main/resources/application.yaml#L104-L111)

- **3 attempts total**, so at most two waits occur.
- **Wait interval:** `TypeSafeConfig.jevRetryInterval`, a `RetryConfigCustomizer` bean, replaces the plain
  wait-duration with retry-after-aware logic: when the thrown exception is a `TypeSafeRateLimitException`
  (HTTP 429) carrying a non-null `retryAfterMs()`, it waits that value clamped to `[0, MAX_RETRY_AFTER_MS]`
  (10,000 ms); otherwise it backs off exponentially from the YAML base (1s, then 2s)
  (repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L58-L80).
- **What gets retried, and why that list is exhaustive for "transient":** `TypeSafeRateLimitException`
  (429), `TypeSafeInternalServerException` (any 5xx, including `TypeSafeOverloadedException` for HTTP 529
  since it is declared as a subclass), and `TypeSafeApiConnectionException` (connection failures *and*
  timeouts — Reactor Netty connect/read timeouts surface as this base type, never a distinct
  `TypeSafeApiTimeoutException`). **400, 422, 401 and 403 are never retried.**

## The `jev` circuit breaker

`JevApiClientImpl.judge` also carries `@CircuitBreaker(name = "jev")`, backed by this configuration:

```yaml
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
```
(repo://src/main/resources/application.yaml#L63-L89)

Key behaviors:

- **COUNT_BASED window of 20 calls**, needing at least **10 calls** before the failure rate is evaluated,
  trips at a **50% failure rate**, or at a **50% slow-call rate** against a **15s slow-call threshold**.
- Once **OPEN**, it stays open for **60 seconds**, then transitions to **HALF_OPEN automatically**
  (`automatic-transition-from-open-to-half-open-enabled: true`) without needing an inbound call to trigger
  it — important because a paused scoring sweep has no traffic of its own to flip the breaker back.
- **The breaker is the outer aspect relative to retry**: `circuit-breaker-aspect-order: 1` vs.
  `retry-aspect-order: 2` (repo://src/main/resources/application.yaml#L65-L66,
  repo://src/main/resources/application.yaml#L104). Every retry attempt is therefore counted as part of
  one logical call from the breaker's point of view, not three separate outcomes.
- **400 and 422 are ignored by the breaker** (not recorded as failures, cannot open it) because they mean
  the request itself was malformed, not that Jev is unhealthy. **401 and 403 are deliberately absent from
  `ignore-exceptions`** — they count as breaker failures, so a bad or revoked API key opens the breaker by
  itself rather than failing silently call after call.

## Exception-to-status mapping (`GlobalExceptionHandler`)

`GlobalExceptionHandler` maps Jev-specific exceptions to `ProblemDetail` responses with **fixed detail
text only** — a TypeSafe exception's message or response body is never echoed back, because it can contain
request content (repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L68-L105):

| Exception | HTTP status | Response detail |
|---|---|---|
| `JevNotConfiguredException` | 503 | The app's own fixed message (not TypeSafe output) |
| `CallNotPermittedException` (breaker open) | 503 | `"Jev is temporarily unavailable"` |
| `TypeSafeBadRequestException` / `TypeSafeUnprocessableEntityException` | 422 | `"Jev rejected the request (HTTP " + ex.status() + ")"` |
| Any other `TypeSafeException` (429, other 5xx, 401/403, connection timeouts, missing-answer, etc.) | 503 | `"The Jev request failed. Try again later."` |

(repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L70-L105)

This is a strict catch-all ordering: the two specific Jev handlers (not-configured, breaker-open) and the
two-exception 422 handler are matched first; everything else that is a `TypeSafeException` — including a
401/403 that was recorded by the breaker but still reached the caller, or a 429 that exhausted its
retries — falls through to the generic 503 handler.

## `JevEventLogging`: observing retry and breaker behavior without leaking data

`JevEventLogging` (repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L27-L46) is a
plain `@Configuration` class, not a `@Component` that does work — its constructor looks up the same
`circuitBreaker("jev")` and `retry("jev")` instances the `@CircuitBreaker`/`@Retry` aspects on
`JevApiClientImpl.judge` already use (registries are get-or-create by name) and subscribes to their event
publishers purely as an observer; it never reconfigures them. It logs exactly three lines, and the
Javadoc's "Fixed text only" rule is load-bearing: **every line carries only the exception's simple class
name and numbers — never an exception message, a response body, or the API key**:

1. **Retry attempt** (INFO): `"Jev retry attempt {} after {} (waiting {} ms)"` — the attempt number, the
   simple class name of the last throwable, and the wait interval in milliseconds
   (repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L32-L35).
2. **Retries exhausted** (WARN): `"Jev retries exhausted after {} attempts: {}"` — fires only once a
   retryable call has used all its attempts, logging the attempt count and the last throwable's simple
   class name (repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L36-L38).
3. **Breaker state transition** (WARN): `"Jev circuit breaker {} (failure rate {}%, slow-call rate {}%)"` —
   `StateTransition.name()` (e.g. `CLOSED_TO_OPEN`), not its prose `toString()`, plus the breaker's current
   failure rate and slow-call rate (repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L40-L43).

No metric is added for any of this; these log lines are the only evidence channel for Jev resilience
behavior. To find them in production logs:

```
kubectl -n myfeeder logs deploy/myfeeder | grep 'Jev '
```

All three lines start with `Jev `, so this one grep surfaces retry attempts, exhausted retries and breaker
transitions together. See [Operations Runbook](../operations/runbook.md) for the broader incident
playbook (throttling the sweep, stopping Jev calls entirely by unsetting the API key) and
[Testing Guide](../testing/guide.md) for how the resilience wiring is exercised without Docker or a
live Jev key.
