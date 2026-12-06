# Files

- [Jev (TypeSafe) Scoring Integration](jev-typesafe.md) - Documents how myfeeder calls the Jev/TypeSafe interest-scoring API — the app-owned TypeSafeClient bean, its dedicated Reactor Netty transport, the single Resilience4j retry layer and jev circuit breaker, fixed-format event logging, and the exception-to-HTTP-status mapping.
- [Raindrop.io Integration](raindrop.md) - Documents how myfeeder exports saved articles to Raindrop.io — the RaindropService/RaindropApiClient split, the Resilience4j circuit breaker and retry configuration, the RaindropNotConfiguredException fallback-rethrow pattern, how the API token is configured without being stored in the database, and the RAINDROP engagement signal recorded after a successful save.
