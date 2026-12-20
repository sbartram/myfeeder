---
type: Architecture Overview
title: myfeeder Architecture Overview
description: Explains the runtime architecture of myfeeder — Spring Boot backend package layout (including the config/scheduler/integration additions for Jev-based interest scoring), Spring Data JDBC persistence, React 19 SPA frontend layout/state, and how backend and frontend fit together in one deployable jar.
resource: src/main/java/org/bartram/myfeeder
tags: [architecture, spring-boot, react, backend, frontend, interest-scoring]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-0386155cb694082a3e8ad543
    resource: repo://src/main/frontend/src/App.tsx
  - id: openwiki-source-1b6c2b01fa0465122f733f37
    resource: repo://src/main/frontend/src/components/FeedbackBar.tsx
  - id: openwiki-source-9c0e5cc8d096b92460d1eef0
    resource: repo://src/main/frontend/src/components/NarrowPicker.tsx
  - id: openwiki-source-b851d2e2d6e546d3a8b83692
    resource: repo://src/main/frontend/src/components/PriorityBanner.tsx
  - id: openwiki-source-d6d102291b1964678af254e9
    resource: repo://src/main/frontend/src/components/ReadingPane.tsx
  - id: openwiki-source-36fc97f388235c853a708a4f
    resource: repo://src/main/frontend/src/components/ScoreRow.tsx
  - id: openwiki-source-3795e451c940de6ce5a911f0
    resource: repo://src/main/frontend/src/components/WhyBreakdown.tsx
  - id: openwiki-source-2b59042c287fbfa60bd5ed68
    resource: repo://src/main/frontend/src/hooks/useInterest.ts
  - id: openwiki-source-488238bd6a4828fc54072530
    resource: repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-cdc24fc3ca0c47ee6972a535
    resource: repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java
  - id: openwiki-source-1f9e2cb53a6eac922be73dec
    resource: repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java
  - id: openwiki-source-016143adecf7d2b7f9c2d654
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestController.java
  - id: openwiki-source-c4dd975523696711a0431829
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestPreviewController.java
  - id: openwiki-source-8981c71714735d00f2c6d6eb
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestRescoreController.java
  - id: openwiki-source-ae4c1267ffc866277d667caf
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestStatusController.java
  - id: openwiki-source-9ff61ecb2e4e04e1866b4b69
    resource: repo://src/main/java/org/bartram/myfeeder/controller/TopicSuggestionController.java
  - id: openwiki-source-bfd9e6b64553ce72d0555fce
    resource: repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java
  - id: openwiki-source-cef6cf34b0ee266bb62a613f
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java
  - id: openwiki-source-e10d497b6eb67a010f44960a
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java
  - id: openwiki-source-5af9bbadd4381dae61b11d89
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleExtractionService.java
  - id: openwiki-source-4805f4a78501939aafe493fa
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

# Architecture Overview

## Backend package structure

Base package: `org.bartram.myfeeder`. Entry point: [MyfeederApplication](../../src/main/java/org/bartram/myfeeder/MyfeederApplication.java#L1-L17) (`@EnableScheduling`, `@ConfigurationPropertiesScan`).

```
config/       MyfeederProperties (myfeeder.* config), RestClientConfig (User-Agent customizer), SpaForwardController,
              TypeSafeConfig (app-owned Jev TypeSafeClient bean + Retry-After-aware retry interval),
              InterestScoringConfig (dedicated jev-score- executor bean), JevEventLogging (Resilience4j event logging)
model/        Feed, FeedType, Article, Folder, Board, BoardArticle, IntegrationConfig, IntegrationType, UnreadCount,
              InterestProfile, InterestTopic and related interest-scoring model types
repository/   Spring Data JDBC repositories (one per model), @Query-based custom queries;
              InterestScoreQueries/ArticleScoreStore for the scoring blend (see interest-ranking.md)
parser/       FeedParser (ROME for RSS/Atom + Jackson for JSON Feed), ParsedFeed/ParsedArticle records, OpmlFeed/OpmlParseException
service/      FeedService, ArticleService, FeedPollingService, FeedFetcher, FolderService, BoardService, RetentionService,
              OpmlService, OpmlImportService, ArticleExtractionService (reader view), ArticleFeedbackService (thumbs votes/learned weights),
              ArticleScoringService (per-article Jev judgment -> stored score), PriorityService (Priority page queries),
              ScoringQueue (bounded hand-off to the scoring executor), InterestService/InterestPreviewService/InterestRescoreService/
              InterestStatusService/TopicSuggestionService (interest profile, topics, rescoring, status, suggestions)
integration/  RaindropService, RaindropApiClient(Impl), RaindropConfig — see integrations/raindrop.md;
              JevApiClient(Impl) — the TypeSafe/Jev scoring client — see integrations/jev.md
event/        FeedSavedEvent, FeedDeletedEvent — after-commit scheduling signals
controller/   REST controllers + typed request records + PaginatedResponse + GlobalExceptionHandler;
              Interest*Controller family + TopicSuggestionController for /api/interest
scheduler/    FeedPollingScheduler — dynamic per-feed polling with backoff;
              InterestScoringSweep — the single periodic drain loop for interest scoring backfill/recovery
```

This is a classic layered architecture (controller → service → repository), with cross-cutting mechanisms worth understanding before changing anything: the **event-driven scheduler** (see [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md)), the **single fetch path** through `FeedFetcher` (used by both subscribe and poll and, now, by `ArticleExtractionService`'s reader-view fetch — never issue a raw `RestClient` call to fetch feed or page content), and the **interest-scoring runtime** (`ScoringQueue` + `InterestScoringSweep` + the dedicated executor), whose end-to-end flow, blend design and scoring math are documented separately in [Interest Ranking & Engagement Learning Architecture](interest-ranking.md) and [Interest Scoring Model](../domain/interest-scoring-model.md) rather than duplicated here.

Persistence uses **Spring Data JDBC, not JPA**: entities use `@Table`/`@Id` from `org.springframework.data.annotation`, there is no lazy loading, and custom queries require `@Query` (no derived query methods). See [Domain Concepts](../domain/concepts.md) for the schema.

## Configuration

`MyfeederProperties` (prefix `myfeeder`) binds configuration groups from `application.yaml`, including:
- `myfeeder.polling.*` — `default-interval-minutes`, `max-interval-minutes`, `backoff-threshold` (drives [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md))
- `myfeeder.retention.*` — `full-content-days`, `cleanup-cron` (drives `RetentionService`)
- `myfeeder.raindrop.*` — `api-base-url`, `api-token` (env `MYFEEDER_RAINDROP_API_TOKEN`) — see [Raindrop Integration](../integrations/raindrop.md)
- `myfeeder.interest.*` — `window-days`, `concurrency`, `queue-capacity`, `sweep-batch-size`, `sweep-delay`/`sweep-initial-delay`, plus nested `blend` (profile points, learn rate, learned cap, badge tiers, engagement constants) and `suggestions`; these drive `InterestScoringConfig`, `ScoringQueue` and `InterestScoringSweep` — see [Interest Ranking & Engagement Learning Architecture](interest-ranking.md) and [Interest Scoring Model](../domain/interest-scoring-model.md) ([repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L63-L92](../../src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L63-L92))
- TypeSafe/Jev client configuration (`spring.ai.typesafe.*`, env `MYFEEDER_TYPESAFE_API_KEY`) is bound by the TypeSafe starter's own `TypeSafeProperties`, but the `TypeSafeClient` bean itself is defined in `TypeSafeConfig` rather than by the starter — see [Jev Integration](../integrations/jev.md)

`InterestScoringConfig` registers a dedicated `ThreadPoolTaskExecutor` (`interestScoringExecutor`, qualifier `InterestScoringConfig.EXECUTOR`) sized from `myfeeder.interest.concurrency`/`queue-capacity`, deliberately **not** a default `Executor` candidate so it never displaces Boot's `applicationTaskExecutor`; `ScoringQueue` hands article ids to it explicitly (no `@Async`), tracking in-flight ids so an id already queued or running is never submitted twice ([repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L7-L39](../../src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java#L7-L39), [repo://src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L17-L44](../../src/main/java/org/bartram/myfeeder/service/ScoringQueue.java#L17-L44)).

## HTTP layer conventions

- `GlobalExceptionHandler` (`@RestControllerAdvice`) maps domain exceptions to `ProblemDetail` responses: `NotFoundException`→404, `IllegalArgumentException`→400, `OpmlParseException`→400, `IllegalStateException`→409, `FeedParseException`/`FeedFetchException`→422, `RaindropNotConfiguredException`→503. For Jev, `JevNotConfiguredException`→503, Resilience4j's `CallNotPermittedException` (open breaker)→503 "Jev is temporarily unavailable", TypeSafe's `TypeSafeBadRequestException`/`TypeSafeUnprocessableEntityException`→422 "Jev rejected the request", and the catch-all `TypeSafeException` (429, 5xx, auth failures, timeouts, missing answers)→503; every Jev-mapped response carries only fixed app text because TypeSafe exception messages/bodies can echo request content ([repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L58-L105](../../src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L58-L105)). Services should throw the specific exception type rather than have controllers catch/translate.
- Request bodies are typed Java records per endpoint (e.g. `FeedUpdateRequest`, `CreateBoardRequest`, `MarkReadRequest`, `FeedbackRequest`, `RescoreRequest`) rather than raw `Map` bodies — this was a deliberate refactor to get compile-time binding checks.
- List endpoints return `PaginatedResponse<T>` (`{items, nextCursor}`); see [Domain Concepts](../domain/concepts.md) for the cursor/sort rules that make this correct. The `/api/articles/priority` endpoint reuses the same cursor shape over a different sort key (the blended interest score, then date) via `PriorityPage`.
- API surface: `/api/feeds`, `/api/articles` (including `/api/articles/priority`, `/api/articles/{id}/feedback`, `/api/articles/{id}/engagement[/open]`, `/api/articles/{id}/extracted-content`), `/api/interest` (`/profile`, `/topics`, `/topics/learned`, `/preview`, `/rescore`, `/status`, `/suggestions`), `/api/integrations`, `/api/opml`, `/api/boards`, `/api/folders` ([repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java#L22-L127](../../src/main/java/org/bartram/myfeeder/controller/ArticleController.java#L22-L127), [repo://src/main/java/org/bartram/myfeeder/controller/InterestController.java#L14-L49](../../src/main/java/org/bartram/myfeeder/controller/InterestController.java#L14-L49)).
- Feedback (`PUT`/`DELETE /api/articles/{id}/feedback`) is routed through `ArticleFeedbackService`; engagement (`PUT /api/articles/{id}/engagement/open`, `DELETE /api/articles/{id}/engagement`) through `ArticleService`; readable-page extraction (`GET /api/articles/{id}/extracted-content`) through `ArticleExtractionService`, which refetches via `FeedFetcher` (keeping the SSRF guard/size cap/User-Agent) and caches the extracted content on first request.

## Resilience4j-wrapped integrations

myfeeder now wraps two external integrations with Resilience4j, following one shared convention: `@CircuitBreaker` and `@Retry` are placed on a dedicated API-client bean's public methods (`RaindropApiClientImpl`, `JevApiClientImpl`), **never** on the service that calls it, so the breaker/retry state reflects only the external call and services stay testable without Resilience4j. Both breakers run with `circuit-breaker-aspect-order: 1` ahead of `retry-aspect-order: 2`, so the breaker sees the retried call as a single unit of work ([repo://src/main/resources/application.yaml#L60-L94](../../src/main/resources/application.yaml#L60-L94)).

- **Raindrop** (`integration/RaindropApiClientImpl`): `@CircuitBreaker(name = "raindrop", fallbackMethod = ...)` + `@Retry(name = "raindrop")` on `listCollections`/`createBookmark`; the fallback re-throws `RaindropNotConfiguredException` as-is (matched by `resilience4j.ignore-exceptions`) and otherwise wraps the failure as `IllegalStateException` ([repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L30-L51](../../src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java#L30-L51)). Details: [Raindrop Integration](../integrations/raindrop.md).
- **Jev** (`integration/JevApiClientImpl`): `@CircuitBreaker(name = "jev")` + `@Retry(name = "jev")` on `judge`, deliberately with **no** `fallbackMethod` so typed TypeSafe SDK exceptions and `CallNotPermittedException` propagate unchanged for `GlobalExceptionHandler` to map; `isConfigured()` carries no resilience annotations so a configuration check never touches the breaker ([repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L32-L48](../../src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L32-L48)). `TypeSafeConfig` owns the `TypeSafeClient` bean itself (rather than the TypeSafe starter) so a blank API key only disables Jev calls instead of crashing the app, and a custom `RetryConfigCustomizer` honors a 429's server-supplied `Retry-After` (capped at 10s) before falling back to exponential backoff ([repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L35-L84](../../src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java#L35-L84)). `JevEventLogging` subscribes to the `jev` breaker/retry event publishers to log state transitions and retry attempts as evidence, without adding metrics or reconfiguring the registries ([repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L27-L45](../../src/main/java/org/bartram/myfeeder/config/JevEventLogging.java#L27-L45)). Details, including the scoring call shape and failure semantics: [Jev Integration](../integrations/jev.md).
- `InterestScoringSweep` (the scheduler that drains unscored articles) checks the same `jev` circuit breaker's state directly before enqueuing work, so it skips while the breaker is `OPEN`/`FORCED_OPEN` and resumes automatically on the breaker's own transition to `HALF_OPEN` ([repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L17-L54](../../src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L17-L54)).

## Frontend

`src/main/frontend/` is a React 19 + TypeScript SPA built with Vite.

- **Layout**: `App.tsx`'s `MainLayout` composes `AppShell` around three resizable panels — feed tree (`FeedPanel`), article list, and reading pane (`ReadingPane`) — routed with `react-router-dom`. The article-list panel is a `Routes` switch between feed/folder/starred/all/board views and a dedicated **`/priority` route** rendering `PriorityList`, myfeeder's interest-ranked view ([repo://src/main/frontend/src/App.tsx#L112-L123](../../src/main/frontend/src/App.tsx#L112-L123)).
- **Data layer**: `src/api/*.ts` are thin fetch wrappers per domain (feeds, articles, folders, boards, integrations, opml, interest, version); `src/hooks/*.ts` wrap them in TanStack Query hooks (`useArticles`, `useFeeds`, `useFolders`, `useBoards`, `useOpml`, `useInterest*`, `useFeedback`, `useEngagement`, `usePriorityArticles`). `App.tsx` composes route components (`FeedArticles`, `FolderArticles`, `StarredArticles`, `AllArticles`, `BoardArticles`) that each derive TanStack Query filters from Zustand preferences (sort order, hide-read).
- **State**: Zustand stores in `src/stores/` — `uiStore` (selection/focus/panel state), `preferencesStore` (localStorage-persisted settings: theme, font sizes, sort order, hide-read), `priorityStore` (Priority-view UI state such as the "Why N?" toggle and the "ranking changed" hint), and `feedbackStore`. `preferencesStore` uses Zustand's `persist`; adding a field with a default does **not** retroactively apply to existing users (see Testing/Gotchas) — needs a `merge` function or version migration.
- **Interest scoring UI**: a `TierContext` (provided at the `App.tsx` root from `useInterestTiers()`, which reads badge-tier thresholds off the `/api/interest/status` cache and falls back to `DEFAULT_TIERS`) feeds `InterestBadge`, the small tier-colored score pill rendered wherever an article shows a score ([repo://src/main/frontend/src/App.tsx#L14-L21](../../src/main/frontend/src/App.tsx#L14-L21), [repo://src/main/frontend/src/App.tsx#L113-L114](../../src/main/frontend/src/App.tsx#L113-L114), [repo://src/main/frontend/src/hooks/useInterest.ts#L33-L42](../../src/main/frontend/src/hooks/useInterest.ts#L33-L42), [repo://src/main/frontend/src/components/InterestBadge.tsx#L1-L21](../../src/main/frontend/src/components/InterestBadge.tsx#L1-L21)). In the reading pane, `ScoreRow` shows the badge plus per-topic chips and engagement status under the title, with a "Why N?" toggle that opens `WhyBreakdown` — a panel rendering the server's score rows, applied thumbs/engagement weights and capped/floored total verbatim, with no client-side score recomputation ([repo://src/main/frontend/src/components/ScoreRow.tsx#L15-L29](../../src/main/frontend/src/components/ScoreRow.tsx#L15-L29), [repo://src/main/frontend/src/components/WhyBreakdown.tsx#L9-L16](../../src/main/frontend/src/components/WhyBreakdown.tsx#L9-L16)). `FeedbackBar` renders the thumbs up/down vote controls, and a thumbs-down vote can open `NarrowPicker`, a popover letting the user narrow which matched topics the vote applies to ([repo://src/main/frontend/src/components/FeedbackBar.tsx#L18-L30](../../src/main/frontend/src/components/FeedbackBar.tsx#L1-L24), [repo://src/main/frontend/src/components/NarrowPicker.tsx#L20-L29](../../src/main/frontend/src/components/NarrowPicker.tsx#L20-L29)). `InterestsDialog` is the settings surface for the free-text profile and the topic list (weights, learned adjustments, suggestions). Above the Priority list, `PriorityBanner` shows at most one status line (not configured / cold start / scoring paused / N waiting) sourced from the shared `useInterestStatus` query, and `PriorityList` renders the ranked, cursor-paginated feed itself, including the "ranking changed" refresh affordance ([repo://src/main/frontend/src/components/PriorityBanner.tsx#L9-L15](../../src/main/frontend/src/components/PriorityBanner.tsx#L9-L15)).
- **Reader view**: `ReadingPane` can render an article's own feed content or a server-extracted "reader view" fetched from `/api/articles/{id}/extracted-content`. The toggle defaults to auto — reader view turns on only when the feed supplied no content/summary for the article — but the user can force it on or off per article; the manual choice resets to auto whenever the selected article changes ([repo://src/main/frontend/src/components/ReadingPane.tsx#L36-L45](../../src/main/frontend/src/components/ReadingPane.tsx#L36-L45)).
- **Keyboard shortcuts**: `useKeyboardShortcuts` hook implements vim-style navigation (`j`/`k`/`n`/`p`/`m`/`s`/`o`/`b`/`v`/`r`) plus `g`-prefixed chords (`ga`, `gs`, `gb`) and `+`/`-` font-size adjustment on the focused panel, with Priority-view-specific hooks for next-page and refresh. It resolves the "current article" via `useArticle(selectedArticleId)` (direct fetch by ID) so single-article actions work even on views (Starred/Folder/Priority) whose visible list is queried differently from the list this hook receives — a known partial fix (see backlog bug on `j`/`k` navigation).
- **Themes**: 6 themes (3 dark/3 light) in `src/themes.ts`, applied via `useTheme`, persisted in `preferencesStore`.
- **Build/embed**: `npm run build` outputs to `src/main/resources/static/`; the Gradle `npmBuild` task wires this into `./gradlew build` so the SPA ships inside the Spring Boot jar. `SpaForwardController` (in `config/`) forwards non-API routes to the SPA's `index.html` for client-side routing. See [Operations Runbook](../operations/runbook.md) for the full build/deploy sequence — the frontend must be rebuilt with `clean` before every image build or a stale bundle ships.

## Infrastructure dependencies

- **PostgreSQL**: primary datastore, Flyway-migrated (`src/main/resources/db/migration/`), external at `pg.bartram.org` in production (not deployed by the Helm chart — see [Operations Runbook](../operations/runbook.md)).
- **Redis**: backs `@Cacheable` (currently only `RaindropService.listCollections`) via Spring Cache abstraction.
- **TypeSafe/Jev**: an external scoring API reached only through `JevApiClientImpl`; its own dedicated `jev-score-` thread pool keeps Jev latency off the shared scheduler and polling threads. See [Jev Integration](../integrations/jev.md).
- **Docker**: required locally for both `./gradlew test` (Testcontainers-backed repository/integration tests) and `./gradlew bootRun` (Compose-managed Postgres/Redis). `./gradlew bootTestRun` runs the app itself against Testcontainers-managed services with no external Compose needed.
