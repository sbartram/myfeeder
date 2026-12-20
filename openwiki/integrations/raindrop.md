---
type: Integration
title: Raindrop.io Integration
description: Documents how myfeeder exports saved articles to Raindrop.io — the RaindropService/RaindropApiClient split, the Resilience4j circuit breaker and retry configuration, the RaindropNotConfiguredException fallback-rethrow pattern, how the API token is configured without being stored in the database, and how a successful save also records a RAINDROP engagement signal.
resource: src/main/java/org/bartram/myfeeder/integration
tags: [integration, raindrop, resilience4j, external-api]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-828d24ee9ccc8738afe410fb
    resource: repo://deploy.sh
  - id: openwiki-source-61633941f0ae598bce52a4cb
    resource: repo://helm/myfeeder/templates/app-secret.yaml
  - id: openwiki-source-2bb8ede863f7ef1dc40b6b9f
    resource: repo://helm/myfeeder/values.yaml
  - id: openwiki-source-cef6cf34b0ee266bb62a613f
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java
  - id: openwiki-source-8d62a855cfcce2a529d94a39
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

# Raindrop.io Integration

Raindrop.io is a bookmarking service. myfeeder lets a user push a saved `Article` into a chosen Raindrop collection via `POST /api/articles/{id}/raindrop`. This is the only outbound third-party integration currently implemented besides [TypeSafe Jev](jev.md) (Dropbox/Google Drive export is backlog-only — see `docs/backlog.md` and the Quickstart backlog).

## Why the code is split into `RaindropService` + `RaindropApiClientImpl`

This split exists specifically so that **business validation runs outside the circuit breaker** and only the real HTTP call is wrapped:

- **`RaindropService`** ([repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L18-L53](../../src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L18-L53), in `integration/`, but the business-rule layer) looks up the `IntegrationConfig` row for `IntegrationType.RAINDROP`, checks `enabled`, deserializes `RaindropConfig` (which holds the selected `collectionId`), and throws `IllegalStateException` (not configured/disabled, →409) or `IllegalArgumentException` (no collection picked, →400) *before* ever calling the API client. It also exposes `listCollections()`, cached via `@Cacheable("raindrop-collections")` (backed by Redis), so the Settings UI's collection picker doesn't hit Raindrop's API on every render.
- **`RaindropApiClientImpl`** ([repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L13-L64](../../src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L13-L64), implements `RaindropApiClient`) owns the actual `RestClient` calls (`listCollections`, `createBookmark`) and carries the `@CircuitBreaker(name = "raindrop")` + `@Retry(name = "raindrop")` annotations. This is a **separate Spring bean** deliberately: Resilience4j's annotations are AOP-proxy-based, so if `RaindropService` called an annotated method on *itself* (self-invocation), the proxy — and the resilience behavior — would be bypassed. Putting the annotated methods on a distinct bean that `RaindropService` calls through avoids that trap.

**This is the established convention for outbound integrations in this codebase:** `@CircuitBreaker`/`@Retry` on the API-client bean, not the service, with business-rule checks happening in the service before the client call. The [TypeSafe Jev integration](jev.md) follows the same split (`JevApiClient`/`JevApiClientImpl` carrying the resilience annotations, callers doing their own validation first) — see that page for Jev's own specifics rather than re-deriving the pattern here.

## The fallback rethrow trap (and why it matters)

Resilience4j's `@CircuitBreaker` fallback method wraps *any* throwable reaching it into a generic 5xx by default. `RaindropApiClientImpl`'s fallback methods (`listCollectionsFallback`, `createBookmarkFallback`, [repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L68-L83](../../src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L68-L83)) explicitly `instanceof`-check for `RaindropNotConfiguredException` and rethrow it as-is — because that exception must reach `GlobalExceptionHandler` and become a 503, not get papered over as a 409 "circuit breaker opened" error. Everything else gets wrapped as `IllegalStateException("Raindrop.io is currently unavailable", throwable)` → 409.

For this rethrow to actually take effect, `RaindropNotConfiguredException` is also listed under `ignore-exceptions` for **both** the circuit breaker and retry instances in `application.yaml` — otherwise a simply-unconfigured token would count as a "failure," open the breaker, and burn retry attempts for no reason:

```yaml
resilience4j:
  circuitbreaker:
    instances:
      raindrop:
        failure-rate-threshold: 50
        wait-duration-in-open-state: 30s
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

`RaindropApiClientImpl.requireConfigured()` ([repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L26-L30](../../src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L26-L30)) is the trigger: it throws `RaindropNotConfiguredException` whenever the token is blank, and that is the exact type the ignore-exceptions/rethrow chain above exists for.

## Save flow and the RAINDROP engagement signal

`RaindropService.saveToRaindrop(Article)` ([repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L26-L53](../../src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L26-L53)) runs the validation described above, then calls `raindropApiClient.createBookmark(collectionId, url, title)`. Once — and only once — `createBookmark` returns successfully, the service calls `engagementStore.recordQuietly(article.getId(), EngagementKind.RAINDROP)` directly, right after the client call and **outside** the circuit-breaker-wrapped bean ([repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L48-L52](../../src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L48-L52)):

```java
raindropApiClient.createBookmark(config.getCollectionId(), article.getUrl(), article.getTitle());
engagementStore.recordQuietly(article.getId(), EngagementKind.RAINDROP);
```

This ordering is intentional and documented in the source as CAPT-04/D-08 ([repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L26-L30](../../src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L26-L30)): validation throws before the client call, and the client's fallback always throws on any real failure, so a blocked or failed save never reaches the `recordQuietly` line — no engagement is recorded for a save that didn't actually happen. Conversely, `recordQuietly` itself never throws (`ArticleEngagementStore.recordQuietly`, [repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L37-L44](../../src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L37-L44)) — a failure to record the engagement row is logged at WARN (kind, article id, exception class name only) and swallowed, so a created-but-unrecorded bookmark is never surfaced to the user as an error that could invite a duplicate save. The insert itself is idempotent, keyed on `(article_id, kind)` with `ON CONFLICT ... DO NOTHING` ([repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L27-L32](../../src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L27-L32)), so saving the same article twice is harmless.

The resulting `article_engagement` row is read by the interest-ranking engagement-learning blend as an up-vote signal on the topics the saved article matched — see [Interest Ranking & Engagement Learning Lifecycle](../workflows/interest-ranking-lifecycle.md) for how this row (alongside opens, board adds, and star engagements) feeds into score blending.

## Configuration and secret handling

The Raindrop **API token is a config property, not a DB value**: `myfeeder.raindrop.api-token` binds to env var `MYFEEDER_RAINDROP_API_TOKEN` (see `MyfeederProperties.Raindrop`). `V4__strip_raindrop_api_token.sql` (see [Domain Concepts](../domain/concepts.md)) removed an earlier design where the token lived inside `integration_config.config`'s JSON blob — don't reintroduce that.

In deployment, the token flows: local env var → `deploy.sh` (`MYFEEDER_RAINDROP_API_TOKEN`, optional — a warning is printed if unset, integration is simply disabled) → Helm `--set secrets.raindropApiToken` ([repo://deploy.sh#L30](../../deploy.sh#L30)) → chart secret `myfeeder-raindrop-api-token` ([repo://helm/myfeeder/templates/app-secret.yaml#L12](../../helm/myfeeder/templates/app-secret.yaml#L12), [repo://helm/myfeeder/values.yaml#L50](../../helm/myfeeder/values.yaml#L50)). This secret now sits alongside a second, equivalently-optional secret added for the Jev integration, `secrets.typesafeApiKey` (env `MYFEEDER_TYPESAFE_API_KEY`, chart secret key `myfeeder-typesafe-api-key`), wired into `deploy.sh` and the Helm chart the same warn-and-disable way ([repo://deploy.sh#L31](../../deploy.sh#L31), [repo://helm/myfeeder/templates/app-secret.yaml#L13](../../helm/myfeeder/templates/app-secret.yaml#L13), [repo://helm/myfeeder/values.yaml#L51](../../helm/myfeeder/values.yaml#L51)). See [Operations Runbook](../operations/runbook.md) for the full required-secrets list and deploy procedure.

## Testing this integration

`RaindropServiceTest` covers the business-rule layer (not-configured/disabled/no-collection paths, cache behavior, and the engagement-recording order/idempotency). `RaindropApiClientImplTest` covers the HTTP client and the fallback rethrow behavior specifically. See [Testing Guide](../testing/guide.md).
