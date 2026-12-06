---
type: Integration
title: Raindrop.io Integration
description: Documents how myfeeder exports saved articles to Raindrop.io — the RaindropService/RaindropApiClient split, the Resilience4j circuit breaker and retry configuration, the RaindropNotConfiguredException fallback-rethrow pattern, how the API token is configured without being stored in the database, and the RAINDROP engagement signal recorded after a successful save.
resource: src/main/java/org/bartram/myfeeder/integration
tags: [integration, raindrop, resilience4j, external-api]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-cef6cf34b0ee266bb62a613f
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java
  - id: openwiki-source-8d62a855cfcce2a529d94a39
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
  - id: openwiki-source-0d2b45d6d13f3d35d664203b
    resource: repo://src/test/java/org/bartram/myfeeder/integration/RaindropServiceTest.java
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Raindrop.io Integration

Raindrop.io is a bookmarking service. myfeeder lets a user push a saved `Article` into a chosen Raindrop collection via `POST /api/articles/{id}/raindrop`. This is the only outbound third-party integration currently implemented (Dropbox/Google Drive export is backlog-only — see `docs/backlog.md` and the Quickstart backlog).

## Why the code is split into `RaindropService` + `RaindropApiClientImpl`

This split exists specifically so that **business validation runs outside the circuit breaker** and only the real HTTP call is wrapped:

- **`RaindropService`** (in `integration/`, but the business-rule layer) looks up the `IntegrationConfig` row for `IntegrationType.RAINDROP`, checks `enabled`, deserializes `RaindropConfig` (which holds the selected `collectionId`), and throws `IllegalStateException` (not configured/disabled, →409) or `IllegalArgumentException` (no collection picked, →400) *before* ever calling the API client. It also exposes `listCollections()`, cached via `@Cacheable("raindrop-collections")` (backed by Redis), so the Settings UI's collection picker doesn't hit Raindrop's API on every render.
- **`RaindropApiClientImpl`** (implements `RaindropApiClient`) owns the actual `RestClient` calls (`listCollections`, `createBookmark`) and carries the `@CircuitBreaker(name = "raindrop")` + `@Retry(name = "raindrop")` annotations. This is a **separate Spring bean** deliberately: Resilience4j's annotations are AOP-proxy-based, so if `RaindropService` called an annotated method on *itself* (self-invocation), the proxy — and the resilience behavior — would be bypassed. Putting the annotated methods on a distinct bean that `RaindropService` calls through avoids that trap.

**Convention for future external integrations:** follow this same pattern — `@CircuitBreaker`/`@Retry` on the API-client bean, not the service, with business-rule checks happening in the service before the client call. The Jev/TypeSafe scoring integration follows the identical convention (`JevApiClientImpl.judge` carries its own `@CircuitBreaker`/`@Retry`, kept off the calling service); see [Jev (TypeSafe) Scoring Integration](jev-typesafe.md) for that integration's specifics.

## The fallback rethrow trap (and why it matters)

Resilience4j's `@CircuitBreaker` fallback method wraps *any* throwable reaching it into a generic 5xx by default. `RaindropApiClientImpl`'s fallback methods (`listCollectionsFallback`, `createBookmarkFallback`) explicitly `instanceof`-check for `RaindropNotConfiguredException` and rethrow it as-is — because that exception must reach the global exception handler and become a 503, not get papered over as a 409 "circuit breaker opened" error. Everything else gets wrapped as `IllegalStateException("Raindrop.io is currently unavailable", throwable)` → 409.

For this rethrow to actually take effect, `RaindropNotConfiguredException` is also listed under `ignore-exceptions` for **both** the circuit breaker and retry `raindrop` instances in `application.yaml` — otherwise a simply-unconfigured token would count as a "failure," open the breaker, and burn retry attempts for no reason:

```yaml
resilience4j:
  circuitbreaker:
    circuit-breaker-aspect-order: 1
    instances:
      raindrop:
        failure-rate-threshold: 50
        wait-duration-in-open-state: 30s
        permitted-number-of-calls-in-half-open-state: 3
        sliding-window-type: COUNT_BASED
        sliding-window-size: 10
        minimum-number-of-calls: 5
        ignore-exceptions:
          - org.bartram.myfeeder.integration.RaindropNotConfiguredException
  retry:
    retry-aspect-order: 2
    instances:
      raindrop:
        max-attempts: 3
        wait-duration: 1s
        exponential-backoff-multiplier: 2
        ignore-exceptions:
          - org.bartram.myfeeder.integration.RaindropNotConfiguredException
```

`circuit-breaker-aspect-order: 1` / `retry-aspect-order: 2` make the breaker the outer aspect around the retry for every instance (including `jev`), so one logical `createBookmark`/`listCollections` call records exactly one breaker outcome even when the retry makes multiple attempts underneath it — not one outcome per attempt.

Note that unlike the `jev` circuit breaker instance (see [Jev (TypeSafe) Scoring Integration](jev-typesafe.md)), the `raindrop` instance sets no `slow-call-duration-threshold`/`slow-call-rate-threshold`, so only failure rate (not call latency) can trip it.

## Business logic in `RaindropApiClientImpl`

Beyond the resilience annotations, `RaindropApiClientImpl` carries two small responsibilities that are easy to overlook when reading only `RaindropService`:

- `requireConfigured()` throws `RaindropNotConfiguredException` whenever the bound token is null/blank, *before* either HTTP call is attempted — zero HTTP round-trips for an unconfigured integration.
- `createBookmark` and `listCollections` both send `Authorization: Bearer <token>`; `listCollections` maps Raindrop's `_id`/`title` JSON shape onto the app's own `RaindropCollection(id, title)` record, and `createBookmark` posts a `{link, title, collection: {$id}}` body — Raindrop's own field names (`_id`, `$id`) are confined to private records inside the client and never leak into `RaindropService` or the API layer.

## Engagement signal on a successful save

Immediately after `raindropApiClient.createBookmark(...)` returns — i.e. only once the HTTP call has actually succeeded — `RaindropService.saveToRaindrop` calls `engagementStore.recordQuietly(article.getId(), EngagementKind.RAINDROP)`. This call sits **outside** the circuit-breaker bean, directly in the service method, after the client call it follows:

```java
raindropApiClient.createBookmark(config.getCollectionId(), article.getUrl(), article.getTitle());
engagementStore.recordQuietly(article.getId(), EngagementKind.RAINDROP);
```

Two properties this ordering guarantees:

- **A failed or blocked save records nothing.** Validation failures (not configured/disabled/no collection) throw before `createBookmark` is ever reached; a failed call or an open breaker surfaces through the fallback-rethrow path above as `IllegalStateException`/`RaindropNotConfiguredException`, both of which propagate out of `saveToRaindrop` without `recordQuietly` ever being called. Only a call that actually reached Raindrop and returned succeeds in recording the signal.
- **A successful bookmark is never reported as a save error.** `ArticleEngagementStore.recordQuietly` never throws — it catches `DataAccessException` internally and logs at WARN — so a transient engagement-table write failure can never turn an otherwise-successful Raindrop save into an error response for the caller (which could otherwise invite the user to retry and create a duplicate bookmark).

This is the same `RAINDROP` `EngagementKind` signal the suggestion/scoring subsystem consumes as a learned engagement signal; this page only documents where and why it's written. For the full engagement model — how `RAINDROP`, `OPENED`, and other kinds feed learned topic weights and gap-discovery suggestions — see the [Engagement and Suggestions Workflow](../workflows/engagement-and-suggestions.md).

## Configuration and secret handling

The Raindrop **API token is a config property, not a DB value**: `myfeeder.raindrop.api-token` binds to env var `MYFEEDER_RAINDROP_API_TOKEN` (see `MyfeederProperties.Raindrop`; defaults to empty when unset). `V4__strip_raindrop_api_token.sql` (see [Domain Concepts](../domain/concepts.md)) removed an earlier design where the token lived inside `integration_config.config`'s JSON blob — don't reintroduce that. `RaindropApiClientImpl.requireConfigured()` throws `RaindropNotConfiguredException` whenever the token is blank, which is the trigger for the whole ignore-exceptions/rethrow chain above. `myfeeder.raindrop.api-base-url` (`https://api.raindrop.io/rest/v1`) is the other bound property, used to build the client's `RestClient`.

The Raindrop client reuses the globally auto-configured `RestClient.Builder` (only `.baseUrl(...)` is added), so it inherits the shared `spring.http.clients` connect/read timeouts (5s/30s) rather than defining its own transport — unlike the Jev integration, which builds its own Reactor Netty request factory with dedicated timeouts (see [Jev (TypeSafe) Scoring Integration](jev-typesafe.md)).

In deployment, the token flows: local env var → `deploy.sh` (`MYFEEDER_RAINDROP_API_TOKEN`, optional — a warning is printed if unset, integration is simply disabled) → Helm `--set secrets.raindropApiToken` → chart secret. See [Operations Runbook](../operations/runbook.md).

## Testing this integration

`RaindropServiceTest` covers the business-rule layer: not-configured/disabled/no-collection paths (each asserting `verifyNoInteractions(engagementStore)`), the successful path recording the `RAINDROP` engagement signal in order after `createBookmark` (`InOrder` verification), that a failed or blocked `createBookmark` call (wrapped `IllegalStateException` or `RaindropNotConfiguredException`) records nothing, that repeated saves capture the engagement signal each time, and collection-list sort order. `RaindropApiClientImplTest` covers the HTTP client and the fallback rethrow behavior specifically. See [Testing Guide](../testing/guide.md).
