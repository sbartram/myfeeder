---
type: Architecture Overview
title: myfeeder Architecture Overview
description: Explains the runtime architecture of myfeeder — Spring Boot backend package layout (including the interest-scoring/Jev packages), Spring Data JDBC persistence, the outbound RestClient story, configuration surface, HTTP conventions, and the React SPA build/embed.
resource: src/main/java/org/bartram/myfeeder
tags: [architecture, spring-boot, react, backend, frontend, interest-scoring]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-2a9daaac1604f238ef4c63fb
    resource: repo://build.gradle.kts
  - id: openwiki-source-0386155cb694082a3e8ad543
    resource: repo://src/main/frontend/src/App.tsx
  - id: openwiki-source-4e3c83bd1ddd2a18abdf4834
    resource: repo://src/main/frontend/src/components/InterestBadge.tsx
  - id: openwiki-source-5a4b8a5a0a0ff7abed2ae511
    resource: repo://src/main/frontend/src/components/InterestsDialog.tsx
  - id: openwiki-source-2b59042c287fbfa60bd5ed68
    resource: repo://src/main/frontend/src/hooks/useInterest.ts
  - id: openwiki-source-dff2d10e92f2b5124ace0f9e
    resource: repo://src/main/frontend/src/hooks/usePriorityArticles.ts
  - id: openwiki-source-488238bd6a4828fc54072530
    resource: repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java
  - id: openwiki-source-0a50732f461f501fbe68e757
    resource: repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-2837caa12b7e70d7e094eb88
    resource: repo://src/main/java/org/bartram/myfeeder/config/RestClientConfig.java
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-1f9e2cb53a6eac922be73dec
    resource: repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java
  - id: openwiki-source-cef6cf34b0ee266bb62a613f
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropApiClientImpl.java
  - id: openwiki-source-e10d497b6eb67a010f44960a
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java
  - id: openwiki-source-92b6e647240c8425fe97dcaa
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedFetcher.java
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Architecture Overview

## Backend package structure

Base package: `org.bartram.myfeeder`. Entry point: `MyfeederApplication` (`@EnableScheduling`, `@ConfigurationPropertiesScan`).

```
config/       MyfeederProperties (myfeeder.* config, also a Validator), RestClientConfig (User-Agent
              customizer), SpaForwardController, InterestScoringConfig (dedicated scoring executor),
              TypeSafeConfig (owns the TypeSafeClient bean + Jev retry interval), JevEventLogging
              (logs jev retry/circuit-breaker events)
model/        Feed, FeedType, Article, Folder, Board, BoardArticle, IntegrationConfig, IntegrationType,
              UnreadCount, InterestProfile, InterestTopic, SuggestionDismissalReason
repository/   Spring Data JDBC repositories (one per model), @Query-based custom queries, plus the
              interest-scoring stores: ArticleScoreStore, ArticleEngagementStore, ArticleFeedbackStore,
              TopicSuggestionStore, InterestScoreQueries (priority/ranking queries), InterestProfileRepository,
              InterestTopicRepository
parser/       FeedParser (ROME for RSS/Atom + Jackson for JSON Feed), ParsedFeed/ParsedArticle records, OpmlFeed/OpmlParseException
service/      Feed/article/board/folder CRUD (FeedService, ArticleService, FeedPollingService, FeedFetcher,
              FolderService, BoardService, RetentionService, OpmlService, OpmlImportService) plus the
              interest-scoring/engagement/suggestion service group — see below
integration/  RaindropService, RaindropApiClient(Impl), RaindropConfig (see
              integrations/raindrop.md); JevApiClient(Impl), JevJudgment, JevNotConfiguredException
              (see integrations/jev-typesafe.md)
event/        FeedSavedEvent, FeedDeletedEvent, ArticlesIngestedEvent — after-commit scheduling/scoring signals
controller/   REST controllers + typed request records + PaginatedResponse + GlobalExceptionHandler
scheduler/    FeedPollingScheduler (dynamic per-feed polling with backoff), InterestScoringSweep (the one
              drain loop that enqueues articles needing an interest score)
```

This is a classic layered architecture (controller → service → repository), with cross-cutting mechanisms worth understanding before changing anything: the **event-driven scheduler** (see [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md)), the **single fetch path** through `FeedFetcher` (used by both subscribe and poll — never issue a raw `RestClient` call to fetch feed content), and the **interest-scoring pipeline** (see [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) and [Interest Ranking](../domain/interest-ranking.md)).

Persistence uses **Spring Data JDBC, not JPA**: entities use `@Table`/`@Id` from `org.springframework.data.annotation`, there is no lazy loading, and custom queries require `@Query` (no derived query methods). See [Domain Concepts](../domain/concepts.md) for the schema.

### The interest-scoring / Jev service group

Beyond CRUD services, `service/` holds the components that turn ingested articles into ranked, explainable scores:

- `InterestService` — owns the single interest profile and its topic rubric (limits on profile length, topic count, weights are enforced here, not only in the UI).
- `ScoringQueue` — the in-process hand-off from "an article needs scoring" to the dedicated executor; tracks in-flight ids so nothing is submitted twice, and releases an id on any outcome (success, scorer exception, or executor rejection) so the sweep can retry it.
- `ArticleScoringService` — scores one article with a single Jev call via `JevApiClient`, reusing the same state/question builders as the topic preview; writes raw outputs once through `ArticleScoreStore`; holds no DB transaction across the HTTP call.
- `InterestScoringListener` — reacts to `ArticlesIngestedEvent` to feed newly-ingested article ids into `ScoringQueue.submitIngested`.
- `InterestRescoreService` / `RescoreCount` — re-queues already-scored articles after the profile or a topic's weight changes.
- `ArticleFeedbackService` / `FeedbackResult` — records user feedback (votes) that feed the learned blend adjustment.
- `ScoreBreakdowns`, `TierThresholds`, `InterestStatus`, `InterestStatusService` — compute and serve the score breakdown ("why") and badge tier thresholds shown in the UI.
- `PriorityService` — serves the ranked Priority feed page (cursor-based, via `InterestScoreQueries`), including the "cursor's article no longer exists" 404 case.
- `InterestPreviewService` / `InterestQuestions` / `TopicPreviewResponse` — preview a candidate topic's Jev questions/scores before it is saved.
- `TopicSuggestionService` / `TopicSuggestion(s)` / `TopicLearned` / `LearnedLimit` — gap-discovery ("Suggested topics") logic, bounded by `myfeeder.interest.suggestions.near-miss`.

Full scoring/engagement/suggestion *behavior* (blend formula, tiers, feedback effects, cold start, suggestion gap discovery) lives in [Interest Ranking](../domain/interest-ranking.md) and [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) — this page only maps where the code lives.

## Configuration

`MyfeederProperties` (prefix `myfeeder`) binds configuration groups from `application.yaml`, and it also implements Spring's `Validator` — Boot's property binder uses a bound `Validator` as its own validator, so binding failures surface as startup failures with fixed, non-echoing error text:

- `myfeeder.polling.*` — `default-interval-minutes`, `max-interval-minutes`, `backoff-threshold` (drives [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md))
- `myfeeder.retention.*` — `full-content-days`, `cleanup-cron` (drives `RetentionService`)
- `myfeeder.raindrop.*` — `api-base-url`, `api-token` (env `MYFEEDER_RAINDROP_API_TOKEN`) — see [Raindrop Integration](../integrations/raindrop.md)
- `myfeeder.interest.*` — the interest-scoring subsystem's own group:
  - `concurrency`, `queue-capacity` — size the dedicated scoring executor (`InterestScoringConfig`) and `ScoringQueue`'s admission tracking
  - `sweep-delay`, `sweep-initial-delay`, `sweep-batch-size` — control `InterestScoringSweep`'s fixed-delay drain loop and how many article ids it enqueues per run
  - `window-days` — the eligibility window; `eligibilityCutoff()` derives the instant below which articles are no longer scored
  - `blend.*` — `profile-points`, `learn-rate`, `learned-cap`, `tiers.high`/`tiers.neutral` (badge thresholds served on `/api/interest/status`)
  - `blend.engagement.*` — `open-weight`, `save-weight`, `cap`: engagement-learning constants; `cap == 0` disables engagement learning entirely, otherwise validation requires `0 <= open-weight < save-weight < 1` and `0 < cap < learned-cap`
  - `suggestions.near-miss` — gap-discovery exclusion threshold; must be `> 0` and `<= 0.5`

`MyfeederProperties.validate(...)` rejects the whole context with one of two fixed-text messages when these invariants are violated — neither message ever echoes a bound value:
- `ENGAGEMENT_INVALID` — `"myfeeder.interest.blend.engagement must be cap 0 (disabled), or 0 <= open-weight < save-weight < 1 and 0 < cap < learned-cap"`
- `SUGGESTIONS_INVALID` — `"myfeeder.interest.suggestions.near-miss must be above 0 and at most 0.5"`

See [Interest Ranking](../domain/interest-ranking.md) for what these numbers mean behaviorally, and [Jev / TypeSafe Integration](../integrations/jev-typesafe.md) for the `spring.ai.typesafe.*` / `resilience4j.*` keys that configure the Jev client and its retry/circuit-breaker instance.

## Outbound HTTP: two separate RestClient stories

myfeeder makes outbound HTTP calls through two independent `RestClient` setups that must not be confused:

1. **The auto-configured `RestClient`**, built from Spring Boot's auto-configured `RestClient.Builder`. `RestClientConfig` adds a `RestClientCustomizer` that stamps every request with a `myfeeder/<version> (+https://github.com/bartram/myfeeder)` `User-Agent` header (version from `BuildProperties`). The project pins `io.projectreactor.netty:reactor-netty-http` as an explicit dependency so this builder's underlying transport is Reactor Netty. `FeedFetcher` (feed fetches, conditional GET with ETag/Last-Modified, byte-capped reads) and `RaindropApiClientImpl` (`RaindropService`'s HTTP calls) both inject and `build()` this shared `RestClient.Builder` directly — they get the User-Agent header and the Reactor Netty transport for free, and they are the two legitimate callers of it.
2. **The Jev-only `RestClient.Builder` clone**, built inside `TypeSafeConfig.typeSafeClient(...)`. It takes the *same* auto-configured `RestClient.Builder` (so it keeps the User-Agent customizer and Micrometer observations) but calls `.clone()` and replaces only its request factory with a Jev-specific `ReactorClientHttpRequestFactory` built from its own connect/read timeouts (`JEV_CONNECT_TIMEOUT` = 5s, plus `TypeSafeProperties.getTimeout()`). This cloned builder is handed to `TypeSafeClient.builder().restClientBuilder(...)` and never leaves `TypeSafeConfig`. `TypeSafeConfig` defines the `TypeSafeClient` bean itself (rather than letting the TypeSafe starter's auto-configuration create it) specifically so a blank `MYFEEDER_TYPESAFE_API_KEY` disables Jev calls instead of crashing the pod at startup — the starter's own bean would assert the key has text.

The practical rule: feed fetches and Raindrop calls never need their own timeouts and always go through the shared builder; anything calling into Jev (`JevApiClientImpl`, via `TypeSafeClient`) is isolated behind `TypeSafeConfig`/`TypeSafeClient` so a slow or misbehaving Jev endpoint can never affect feed-polling or Raindrop request timeouts. `JevEventLogging` separately subscribes to the `jev` Resilience4j retry/circuit-breaker registries (by name, same instances the `@CircuitBreaker`/`@Retry` annotations on `JevApiClientImpl.judge` use) purely to log fixed-text transition/retry lines — it never reconfigures either.

## HTTP layer conventions

- `GlobalExceptionHandler` (`@RestControllerAdvice`) maps domain exceptions to `ProblemDetail` responses. Current mapping table:

  | Exception | Status | Notes |
  |---|---|---|
  | `NotFoundException` | 404 | |
  | `IllegalArgumentException` | 400 | |
  | `OpmlParseException` | 400 | |
  | `IllegalStateException` | 409 | titled "Configuration error" |
  | `FeedParseException` | 422 | |
  | `FeedFetchException` | 422 | |
  | `RaindropNotConfiguredException` | 503 | |
  | `JevNotConfiguredException` | 503 | message is the app's own fixed text, never TypeSafe output |
  | `CallNotPermittedException` (Resilience4j, jev breaker open) | 503 | fixed text "Jev is temporarily unavailable" |
  | `TypeSafeBadRequestException`, `TypeSafeUnprocessableEntityException` | 422 | fixed text referencing only the HTTP status, never the SDK message/body |
  | `TypeSafeException` (catch-all: 429, 5xx, 401/403, timeouts, missing answers) | 503 | fixed text "The Jev request failed. Try again later." |

  Every Jev-related handler returns fixed text only and deliberately never forwards a TypeSafe exception's message or response body, because those can echo request content. Services should throw the specific exception type rather than have controllers catch/translate.
- Request bodies are typed Java records per endpoint (e.g. `FeedUpdateRequest`, `CreateBoardRequest`, `MarkReadRequest`, `TopicRequest`, `FeedbackRequest`, `RescoreRequest`) rather than raw `Map` bodies — this was a deliberate refactor (commit `5136a3e`) to get compile-time binding checks.
- List endpoints return `PaginatedResponse<T>` (`{items, nextCursor}`); see [Domain Concepts](../domain/concepts.md) for the cursor/sort rules that make this correct. The Priority feed uses its own cursor shape (`InterestScoreQueries.SortKey`) via `PriorityPage`/`PriorityService`.
- API surface: `/api/feeds`, `/api/articles`, `/api/integrations`, `/api/opml`, `/api/boards`, `/api/folders`, plus the interest-scoring surface: `/api/interest` (profile/topics, `InterestController`), `/api/interest/preview` (`InterestPreviewController`), `/api/interest/rescore` (`InterestRescoreController`), `/api/interest/status` (`InterestStatusController`), `/api/interest/suggestions` (`TopicSuggestionController`), and the Priority feed endpoint served by `PriorityPage`.

## Frontend

`src/main/frontend/` is a React 19 + TypeScript SPA built with Vite.

- **Layout**: three resizable panels — feed tree (`FeedPanel`), article list (`ArticleList`/`BoardArticleList`), reading pane (`ReadingPane`), composed in `App.tsx` under `AppShell`. A fourth list view, the **Priority view** (`PriorityList`, with `PriorityBanner`), is routed at `/priority` and renders a frozen, ranked feed of articles sourced from `usePriorityArticles` instead of the normal `useArticles` TanStack Query hook; see [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) for its ranking/paging semantics.
- **Interests dialog**: `InterestsDialog` is the profile/topic editor, composed from `TopicRow` (one topic's name/description/weight), `ScoreRow` and `WhyBreakdown` (per-article score explanation), `InterestBadge` (tier-colored score badge), and `FeedbackBar` (vote/feedback controls on an article). Behavior (blend formula, learned adjustments, feedback effects) is documented in [Interest Ranking](../domain/interest-ranking.md), not here.
- **Tier thresholds**: `TierContext` (in `src/utils/interest.ts`) is a React context seeded from `useInterestTiers` (`src/hooks/useInterest.ts`, backed by `/api/interest/status`) and provided once at the top of `MainLayout` in `App.tsx`; `InterestBadge` and other score-aware components read tier boundaries from it via `useContext(TierContext)` rather than each fetching status independently.
- **Data layer**: `src/api/*.ts` are thin fetch wrappers per domain (feeds, articles, folders, boards, integrations, opml, version); `src/hooks/*.ts` wrap them in TanStack Query hooks (`useArticles`, `useFeeds`, `useFolders`, `useBoards`, `useOpml`, `usePriorityArticles`, `useInterest`/`useInterestTiers`, `useFeedback`, `useEngagement`). `App.tsx` composes route components (`FeedArticles`, `FolderArticles`, `StarredArticles`, `AllArticles`, `BoardArticles`) that each derive TanStack Query filters from Zustand preferences (sort order, hide-read).
- **State**: Zustand stores in `src/stores/` — `uiStore` (selection/focus/panel state) and `preferencesStore` (localStorage-persisted settings: theme, font sizes, sort order, hide-read). `preferencesStore` uses Zustand's `persist`; adding a field with a default does **not** retroactively apply to existing users (see Testing/Gotchas) — needs a `merge` function or version migration.
- **Keyboard shortcuts**: `useKeyboardShortcuts` hook implements vim-style navigation (`j`/`k`/`n`/`p`/`m`/`s`/`o`/`b`/`v`/`r`) plus `g`-prefixed chords (`ga`, `gs`, `gb`) and `+`/`-` font-size adjustment on the focused panel, and is also wired to the Priority view's next-page and refresh actions. It resolves the "current article" via `useArticle(selectedArticleId)` (direct fetch by ID) so single-article actions work even on views (Starred/Folder) whose visible list is queried differently from the list this hook receives — a known partial fix (see backlog bug on `j`/`k` navigation).
- **Themes**: 6 themes (3 dark/3 light) in `src/themes.ts`, applied via `useTheme`, persisted in `preferencesStore`.
- **Build/embed**: `npm run build` outputs to `src/main/resources/static/`; the Gradle `npmBuild` task wires this into `./gradlew build` so the SPA ships inside the Spring Boot jar. `SpaForwardController` (in `config/`) forwards non-API routes to the SPA's `index.html` for client-side routing. See [Operations Runbook](../operations/runbook.md) for the full build/deploy sequence — the frontend must be rebuilt with `clean` before every image build or a stale bundle ships.

## Infrastructure dependencies

- **PostgreSQL**: primary datastore, Flyway-migrated (`src/main/resources/db/migration/`), external at `pg.bartram.org` in production (not deployed by the Helm chart — see [Operations Runbook](../operations/runbook.md)).
- **Redis**: backs `@Cacheable` (currently only `RaindropService.listCollections`) via Spring Cache abstraction.
- **Resilience4j**: backs two named instances — `raindrop` (`@CircuitBreaker`/`@Retry` on `RaindropApiClientImpl`) and `jev` (`@CircuitBreaker`/`@Retry` on `JevApiClientImpl.judge`, with its retry wait-interval customized by `TypeSafeConfig.jevRetryInterval` and its events logged by `JevEventLogging`). See [Jev / TypeSafe Integration](../integrations/jev-typesafe.md).
- **Docker**: required locally for both `./gradlew test` (Testcontainers-backed repository/integration tests) and `./gradlew bootRun` (Compose-managed Postgres/Redis). `./gradlew bootTestRun` runs the app itself against Testcontainers-managed services with no external Compose needed.
