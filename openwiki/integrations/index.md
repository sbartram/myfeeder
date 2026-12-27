# Files

- [Jev (TypeSafe) AI Scoring Integration](jev-typesafe.md) - Documents the Jev/TypeSafe client myfeeder uses for interest scoring — the app-owned TypeSafeClient bean, its Jev-only Reactor Netty transport, the single Resilience4j retry/breaker layer that replaces the SDK's own retries, the JevEventLogging event lines, and the exception-to-HTTP-status mapping specific to Jev calls.
- [Raindrop.io Integration](raindrop.md) - Documents how myfeeder exports saved articles to Raindrop.io — the RaindropService/RaindropApiClient split, the Resilience4j circuit breaker and retry configuration, the RaindropNotConfiguredException fallback-rethrow pattern, token configuration, and the RAINDROP engagement recorded on a successful save.
