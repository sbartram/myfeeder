---
type: Integration
title: Raindrop.io Integration
description: Documents how myfeeder exports saved articles to Raindrop.io — the RaindropService/RaindropApiClient split, the Resilience4j circuit breaker and retry configuration, the RaindropNotConfiguredException fallback-rethrow pattern, token configuration, and the RAINDROP engagement recorded on a successful save.
resource: src/main/java/org/bartram/myfeeder/integration
tags: [integration, raindrop, resilience4j, external-api]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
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
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Raindrop.io Integration

Raindrop.io is a bookmarking service. myfeeder lets a user push a saved `Article` into a chosen Raindrop collection via `POST /api/articles/{id}/raindrop`. This is the only outbound third-party integration currently implemented (Dropbox/Google Drive export is backlog-only — see `docs/backlog.md` and the Quickstart backlog).

## Why the code is split into `RaindropService` + `RaindropApiClientImpl`

This split exists specifically so that **business validation runs outside the circuit breaker** and only the real HTTP call is wrapped:

- **`RaindropService`** (in `integration/`, but the business-rule layer) looks up the `IntegrationConfig` row for `IntegrationType.RAINDROP`, checks `enabled`, deserializes `RaindropConfig` (which holds the selected `collectionId`), and throws `IllegalStateException` (not configured/disabled, →409) or `IllegalArgumentException` (no collection picked, →400) *before* ever calling the API client. It also exposes `listCollections()`, cached via `@Cacheable("raindrop-collections")` (backed by Redis), so the Settings UI's collection picker doesn't hit Raindrop's API on every render ([RaindropService.java](../../src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L18-L62)).
- **`RaindropApiClientImpl`** (implements `RaindropApiClient`) owns the actual `RestClient` calls (`listCollections`, `createBookmark`) and carries the `@CircuitBreaker(name = "raindrop")` + `@Retry(name = "raindrop")` annotations. This is a **separate Spring bean** deliberately: Resilience4j's annotations are AOP-proxy-based, so if `RaindropService` called an annotated method on *itself* (self-invocation), the proxy — and the resilience behavior — would be bypassed. Putting the annotated methods on a distinct bean that `RaindropService` calls through avoids that trap ([RaindropApiClientImpl.java](../../src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L13-L62)).

**Convention for future external integrations:** follow this same pattern — `@CircuitBreaker`/`@Retry` on the API-client bean, not the service, with business-rule checks happening in the service before the client call. The [Jev/TypeSafe integration](jev-typesafe.md) follows this same `JevApiClient`/`JevApiClientImpl` split for the same reason, so Raindrop remains the canonical reference for the pattern.

## RAINDROP engagement capture on a successful save

Once `raindropApiClient.createBookmark(...)` returns without throwing, `RaindropService.saveToRaindrop` records a `RAINDROP` engagement for the article via `ArticleEngagementStore.recordQuietly(article.getId(), EngagementKind.RAINDROP)` — a call made directly on the plain `RaindropService` method, outside the circuit-breaker-wrapped `RaindropApiClientImpl` bean ([RaindropService.java#L27-L53](../../src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L27-L53)). Because every validation failure (`IllegalStateException`/`IllegalArgumentException`) and every client failure (the fallback always throws, whether as the rethrown `RaindropNotConfiguredException` or the wrapped "currently unavailable" `IllegalStateException`) happens before this line, a blocked or failed save never records an engagement; only a confirmed bookmark creation does. `recordQuietly` itself never throws, so the capture can't turn a successful save into a reported error that might invite a duplicate retry — see [RaindropServiceTest.java#L80-L120](../../src/test/java/org/bartram/myfeeder/integration/RaindropServiceTest.java#L80-L120) for the ordering and no-op-on-failure cases. This is the same capture mechanism the Board and starring flows use; see [Engagement Learning workflow](../workflows/engagement-learning.md) for how `RAINDROP` (along with `STAR`, `BOARD`, `OPEN_ORIGINAL`) feeds the learned-interest blend instead of being re-explained here.

## The fallback rethrow trap (and why it matters)

Resilience4j's `@CircuitBreaker` fallback method wraps *any* throwable reaching it into a generic 5xx by default. `RaindropApiClientImpl`'s fallback methods (`listCollectionsFallback`, `createBookmarkFallback`) explicitly `instanceof`-check for `RaindropNotConfiguredException` and rethrow it as-is — because that exception must reach `GlobalExceptionHandler` and become a 503, not get papered over as a 409 "circuit breaker opened" error ([RaindropApiClientImpl.java#L66-L80](../../src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L66-L80)). Everything else gets wrapped as `IllegalStateException("Raindrop.io is currently unavailable", throwable)` → 409.

For this rethrow to actually take effect, `RaindropNotConfiguredException` is also listed under `ignore-exceptions` for **both** the circuit breaker and retry instances in `application.yaml` — otherwise a simply-unconfigured token would count as a "failure," open the breaker, and burn retry attempts for no reason:

```yaml
resilience4j:
  circuitbreaker:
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
    instances:
      raindrop:
        max-attempts: 3
        wait-duration: 1s
        exponential-backoff-multiplier: 2
        ignore-exceptions:
          - org.bartram.myfeeder.integration.RaindropNotConfiguredException
```

([application.yaml#L60-L100](../../src/main/resources/application.yaml#L60-L100))

## Configuration and secret handling

The Raindrop **API token is a config property, not a DB value**: `myfeeder.raindrop.api-token` binds to env var `MYFEEDER_RAINDROP_API_TOKEN` and `myfeeder.raindrop.api-base-url` defaults to `https://api.raindrop.io/rest/v1` ([application.yaml#L28-L31](../../src/main/resources/application.yaml#L28-L31)). `V4__strip_raindrop_api_token.sql` (see [Domain Concepts](../domain/concepts.md)) removed an earlier design where the token lived inside `integration_config.config`'s JSON blob — don't reintroduce that. `RaindropApiClientImpl.requireConfigured()` throws `RaindropNotConfiguredException` whenever the token is blank ([RaindropApiClientImpl.java#L17-L28](../../src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L17-L28)), which is the trigger for the whole ignore-exceptions/rethrow chain above. `RaindropNotConfiguredException`'s message points operators at the exact env var to set ([RaindropNotConfiguredException.java#L1-L7](../../src/main/java/org/bartram/myfeeder/integration/RaindropNotConfiguredException.java#L1-L7)).

In deployment, the token flows: local env var → `deploy.sh` (`MYFEEDER_RAINDROP_API_TOKEN`, optional — a warning is printed if unset, integration is simply disabled) → Helm `--set secrets.raindropApiToken` → chart secret. See [Operations Runbook](../operations/runbook.md).

## Testing this integration

`RaindropServiceTest` covers the business-rule layer (not-configured/disabled/no-collection paths, cache behavior, and the engagement-capture ordering and no-op-on-failure behavior described above). `RaindropApiClientImplTest` covers the HTTP client and the fallback rethrow behavior specifically. See [Testing Guide](../testing/guide.md).
