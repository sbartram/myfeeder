---
type: Architecture Overview
title: myfeeder Architecture Overview
description: Explains the runtime architecture of myfeeder — Spring Boot 4 backend package layout (including the Jev interest-scoring, engagement and article-extraction additions), Spring Data JDBC persistence, Jackson 3.x package split, React 19 SPA frontend build/embed process, and how backend and frontend fit together in one deployable jar.
resource: src/main/java/org/bartram/myfeeder
tags: [architecture, spring-boot, react, backend, frontend, jackson, jev]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-2a9daaac1604f238ef4c63fb
    resource: repo://build.gradle.kts
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-0386155cb694082a3e8ad543
    resource: repo://src/main/frontend/src/App.tsx
  - id: openwiki-source-d6d102291b1964678af254e9
    resource: repo://src/main/frontend/src/components/ReadingPane.tsx
  - id: openwiki-source-29e9fa5f6bc0b5fa74b710a7
    resource: repo://src/main/frontend/src/utils/interest.ts
  - id: openwiki-source-488238bd6a4828fc54072530
    resource: repo://src/main/java/org/bartram/myfeeder/config/InterestScoringConfig.java
  - id: openwiki-source-0a50732f461f501fbe68e757
    resource: repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-cdc24fc3ca0c47ee6972a535
    resource: repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java
  - id: openwiki-source-016143adecf7d2b7f9c2d654
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestController.java
  - id: openwiki-source-c4dd975523696711a0431829
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestPreviewController.java
  - id: openwiki-source-8981c71714735d00f2c6d6eb
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestRescoreController.java
  - id: openwiki-source-ae4c1267ffc866277d667caf
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestStatusController.java
  - id: openwiki-source-94de1fcf584b23e4d0d1fd83
    resource: repo://src/main/java/org/bartram/myfeeder/controller/PaginatedResponse.java
  - id: openwiki-source-9ff61ecb2e4e04e1866b4b69
    resource: repo://src/main/java/org/bartram/myfeeder/controller/TopicSuggestionController.java
  - id: openwiki-source-bd0619f1f070328d2f3d0efd
    resource: repo://src/main/java/org/bartram/myfeeder/model/ArticleFeedback.java
  - id: openwiki-source-c78033cc351517a9d26ceaae
    resource: repo://src/main/java/org/bartram/myfeeder/model/EngagementKind.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
  - id: openwiki-source-5af9bbadd4381dae61b11d89
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleExtractionService.java
  - id: openwiki-source-0ca4313738bd1faeedf7586c
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedUrlValidator.java
  - id: openwiki-source-54ee9600bde3e6d1f8016bed
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestService.java
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Architecture Overview

## Backend package structure

Base package: `org.bartram.myfeeder`. Entry point: `MyfeederApplication` (`@EnableScheduling`, `@ConfigurationPropertiesScan`).

```
config/       MyfeederProperties (myfeeder.* config), RestClientConfig (User-Agent customizer),
              SpaForwardController, TypeSafeConfig (owns the Jev TypeSafeClient bean),
              InterestScoringConfig (scoring executor bean), JevEventLogging (retry/breaker log lines)
model/        Feed, FeedType, Article, Folder, Board, BoardArticle, IntegrationConfig, IntegrationType,
              UnreadCount, ArticleFeedback, EngagementKind, InterestBreakdown, InterestProfile,
              InterestTopic, SuggestionDismissalReason
repository/   Spring Data JDBC repositories (one per model), @Query-based custom queries,
              plus InterestScoreQueries/ArticleScoreStore/ArticleFeedbackStore/TopicSuggestionStore
              and ArticleEngagementStore (records opens/saves, `ON CONFLICT DO NOTHING`)
parser/       FeedParser (ROME for RSS/Atom + Jackson for JSON Feed), ParsedFeed/ParsedArticle records, OpmlFeed/OpmlParseException
service/      FeedService, ArticleService, FeedPollingService, FeedFetcher, FolderService, BoardService,
              RetentionService, OpmlService, OpmlImportService, FeedUrlValidator (SSRF guard),
              ArticleExtractionService/ExtractedContent (reader-view extraction),
              interest-scoring: InterestService, ArticleScoringService, ScoringQueue,
              InterestRescoreService, TopicSuggestionService, ArticleFeedbackService (and
              supporting InterestStatusService, InterestPreviewService, InterestQuestions,
              ArticleStateBuilder, LearnedLimit, PriorityService)
integration/  RaindropService, RaindropApiClient(Impl), RaindropConfig — see integrations/raindrop.md
event/        FeedSavedEvent, FeedDeletedEvent — after-commit scheduling signals
controller/   REST controllers + typed request records + PaginatedResponse + GlobalExceptionHandler
scheduler/    FeedPollingScheduler — dynamic per-feed polling with backoff
```

This is a classic layered architecture (controller → service → repository), with cross-cutting mechanisms worth understanding before changing anything: the **event-driven scheduler** (see [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md)), the **single fetch path** through `FeedFetcher` (used by both subscribe, poll and reader-view extraction — never issue a raw `RestClient` call to fetch feed or page content), and the **Jev scoring pipeline** (see [Interest Scoring Workflow](../workflows/interest-scoring.md) and [Jev / TypeSafe Integration](../integrations/jev-typesafe.md)).

Persistence uses **Spring Data JDBC, not JPA**: entities use `@Table`/`@Id` from `org.springframework.data.annotation`, there is no lazy loading, and custom queries require `@Query` (no derived query methods). See [Domain Concepts](../domain/concepts.md) for the schema; see [Interest Ranking](../domain/interest-ranking.md) for the six interest-scoring tables (`interest_profile`, `interest_topic`, `article_score`, `article_topic_score`, `article_feedback`, `article_feedback_topic`, plus `article_engagement` and `topic_suggestion_dismissal`).

## Stack versions

From `build.gradle.kts` and `CLAUDE.md`:
- Spring Boot **4.0.8**, Java **25** toolchain.
- Spring AI BOM **2.0.1** (`springAiVersion`); the Anthropic starter is on the classpath but unused by application code.
- `org.springaicommunity:spring-ai-starter-typesafe` **0.1.0** (`typesafeVersion`) — explicit version, not covered by the Spring AI BOM; the app owns the `TypeSafeClient` bean itself (see below).
- Spring Cloud BOM **2025.1.3** (`springCloudVersion`), used for `spring-cloud-starter-circuitbreaker-resilience4j`.
- `com.rometools:rome`/`rome-modules` **2.1.0** (Media RSS/iTunes/GeoRSS namespaces live in the separate `rome-modules` artifact).
- `net.dankito.readability4j` **1.0.8** — backs reader-view extraction.

## Configuration

`MyfeederProperties` (prefix `myfeeder`) binds config groups from `application.yaml`:
- `myfeeder.polling.*` — `default-interval-minutes`, `max-interval-minutes`, `backoff-threshold` (drives [Feed Lifecycle Workflow](../workflows/feed-lifecycle.md))
- `myfeeder.retention.*` — `full-content-days`, `cleanup-cron` (drives `RetentionService`, which also ages out `article.extracted_content` alongside `content`)
- `myfeeder.raindrop.*` — `api-base-url`, `api-token` (env `MYFEEDER_RAINDROP_API_TOKEN`) — see [Raindrop Integration](../integrations/raindrop.md)
- `myfeeder.interest.*` — `concurrency`, `sweep-delay`/`sweep-initial-delay`/`sweep-batch-size`, `window-days`, `blend.tiers.high|neutral`, `blend.engagement.open-weight|save-weight|cap`, `suggestions.near-miss` — drives the Jev scoring pipeline and gap-discovery suggestions; see [Interest Scoring Workflow](../workflows/interest-scoring.md)
- `spring.ai.typesafe.*` (owned by the TypeSafe starter's `TypeSafeProperties`) — `api-key`, `base-url`, `model`, `timeout`, `retry.max-retries` (kept at 0 so Resilience4j's `jev` retry is the only retry layer)

## Outbound HTTP transport

Spring Boot 4 auto-configures a `RestClient.Builder` whose transport is Reactor Netty (`ReactorClientHttpRequestFactory`); this is pinned by an explicit `io.projectreactor.netty:reactor-netty-http` dependency in `build.gradle.kts` because Spring AI no longer pulls it in transitively — without it, Boot silently falls back to the JDK HTTP client. `RestClientConfig` registers a `RestClientCustomizer` (now in `org.springframework.boot.restclient`, moved out of `org.springframework.boot.web.client` in Boot 4) that sets a `myfeeder/<version>` User-Agent on every outbound `RestClient.Builder`, because some CDNs (e.g. Vercel) rate-limit the default library User-Agent by returning HTTP 200 with a decoy body. Feed fetches and Raindrop calls share this builder and its global timeouts (`spring.http.clients.connect-timeout`/`read-timeout`/`redirects`, currently 5s/30s).

`config/TypeSafeConfig` owns the `TypeSafeClient` bean instead of the TypeSafe starter's auto-configuration, so a blank `MYFEEDER_TYPESAFE_API_KEY` only disables Jev calls (fixed log line `TypeSafe Jev not configured; interest scoring disabled`) instead of crashing startup. Its transport is a **Jev-only Reactor Netty request factory** built on a `clone()` of the auto-configured `RestClient.Builder` — cloning keeps the User-Agent customizer and observation instrumentation while giving Jev **distinct timeouts** from the feed/Raindrop clients: connect 5s (`TypeSafeConfig.JEV_CONNECT_TIMEOUT`) and read = `spring.ai.typesafe.timeout` (30s). `baseUrl` is set explicitly so the SDK never falls back to its own `TYPESAFE_*` env vars. There is exactly one `TypeSafeClient` bean; its transport must never be reused for feed or Raindrop fetches, and feed/page fetches must never bypass `FeedFetcher`'s SSRF guard by going through this client either.

## Jev scoring and resilience (summary)

Full detail lives in [Jev / TypeSafe Integration](../integrations/jev-typesafe.md) and [Interest Scoring Workflow](../workflows/interest-scoring.md); architecturally relevant points:
- Resilience4j's `jev` retry (3 attempts, Resilience4j is the *only* retry layer since SDK retries are disabled) and `jev` circuit breaker (COUNT_BASED, 20-window, 50% failure/slow-call thresholds, 60s OPEN) wrap `TypeSafeClient` calls; `config/JevEventLogging` logs retry/breaker transitions at INFO/WARN with class names and numbers only, never keys or bodies.
- `config/InterestScoringConfig` defines the `interestScoringExecutor` bean (qualifier `InterestScoringConfig.EXECUTOR`) used by `ScoringQueue`/`ArticleScoringService` instead of `@Async`, so Boot's own `applicationTaskExecutor` stays untouched.
- `service/FeedUrlValidator` is a shared SSRF guard (http/https only, rejects loopback/link-local/RFC1918/any-local/multicast) used by both feed fetching and reader-view extraction, since both go through `FeedFetcher`.

## HTTP layer conventions

- `GlobalExceptionHandler` (`@RestControllerAdvice`) maps domain exceptions to `ProblemDetail` responses: `NotFoundException`→404, `IllegalArgumentException`→400, `OpmlParseException`→400, `IllegalStateException`→409, `FeedParseException`/`FeedFetchException`→422, `RaindropNotConfiguredException`→503, `JevNotConfiguredException`→503, `CallNotPermittedException`→503 (Jev breaker open), `TypeSafeBadRequestException`/`TypeSafeUnprocessableEntityException`→422, any other `TypeSafeException`→503. Services throw the specific exception type rather than have controllers catch/translate; Jev error text is fixed and never echoes a TypeSafe message or body.
- Request bodies are typed Java records per endpoint (e.g. `FeedUpdateRequest`, `CreateBoardRequest`, `MarkReadRequest`, `TopicRequest`, `FeedbackRequest`, `RescoreRequest`) rather than raw `Map` bodies — a deliberate refactor to get compile-time binding checks.
- List endpoints return `PaginatedResponse<T>` — the record is `PaginatedResponse(List<T> items, Long nextCursor)`; the field is **`items`, not `articles`**. `PaginatedResponse.of(...)` does the limit+1 trimming, so controllers fetch `limit + 1` and delegate.
- API surface: `/api/feeds`, `/api/articles`, `/api/integrations`, `/api/opml`, `/api/boards`, `/api/folders`, and `/api/interest`. Under `/api/articles`: `GET /priority` (ranked unread feed), `GET/PATCH/{id}`, `POST /mark-read`, `GET /{id}/extracted-content` (reader-view extraction, served by `ArticleExtractionService`), `PUT/DELETE /{id}/feedback` (thumbs vote), and engagement routes (`PUT /{id}/engagement/open`, `DELETE /{id}/engagement`). Under `/api/interest`: `GET|PUT /profile`, `GET|POST /topics`, `GET /topics/learned`, `PUT|DELETE /topics/{id}`, `GET /status`, `POST /preview`, `GET /suggestions`, `PUT /suggestions/{articleId}/dismissal`, `GET|POST /rescore`.

## Jackson 3.x package split (Spring Boot 4)

- Jackson 3.x **databind** moved to `tools.jackson.databind.*` (`ObjectMapper`, `JsonNode`, `JsonMapper`); Spring Boot auto-configures a `tools.jackson.databind.ObjectMapper` bean. `FeedParser` uses this for JSON Feed parsing.
- Jackson 3.x **annotations did not move** — `@JsonProperty`, `@JsonIgnoreProperties`, `@JsonIgnore`, `@JsonCreator` etc. stay in `com.fasterxml.jackson.annotation.*` (jackson-annotations 2.x is a transitive dependency of jackson-databind 3.x); there is no `tools.jackson.annotation` package. Code that imports `com.fasterxml.jackson.databind.*` instead of `tools.jackson.databind.*` will not compile against this stack.
- Spring Boot's test-autoconfigure annotations moved packages: `@WebMvcTest`, `@DataJdbcTest`, `@SpringBootTest` now live under `org.springframework.boot.*.test.autoconfigure` (e.g. `org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest`), and the matching test-starter dependencies follow the `spring-boot-starter-<module>-test` naming (e.g. `spring-boot-starter-webmvc-test`, `spring-boot-starter-data-jdbc-test`, `spring-boot-starter-restclient-test`) rather than the old combined `spring-boot-starter-test`.

## Frontend

`src/main/frontend/` is a React 19 + TypeScript SPA built with Vite.

- **Layout**: three resizable panels — feed tree (`FeedPanel`), article list (`ArticleList`/`BoardArticleList`/`PriorityList`), reading pane (`ReadingPane`), composed in `App.tsx` under `AppShell`/`MainLayout`.
- **Routing**: `App.tsx` wraps `BrowserRouter`/`Routes` around `MainLayout`, which routes the article-list panel: `/feed/:feedId`, `/folder/:folderId`, `/starred`, `/boards`, `/board/:boardId`, `/priority` (rendered by `PriorityList`, driven by `usePriorityArticles`/`PriorityService`-backed `/api/articles/priority`), and a catch-all to `AllArticles`.
- **Data layer**: `src/api/*.ts` are thin fetch wrappers per domain (feeds, articles, folders, boards, integrations, opml, version, interest); `src/hooks/*.ts` wrap them in TanStack Query hooks (`useArticles`, `useFeeds`, `useFolders`, `useBoards`, `useOpml`, `useInterest`/`usePriorityArticles`, `useEngagement`). Route components derive TanStack Query filters from Zustand preferences (sort order, hide-read).
- **Interest UI**: `TierContext` (`utils/interest.ts`), provided in `MainLayout` from `useInterestTiers()` (backed by `/api/interest/status`'s `tiers`, falling back to `DEFAULT_TIERS` 70/40 until loaded), feeds `InterestBadge` so every score badge in `ArticleList`, `BoardArticleList`, `PriorityList` and `ScoreRow` colors consistently. `InterestsDialog` manages the profile/topics/suggestions and the Re-score action; `useInterestStatus`/`useInterestTiers` live in `hooks/useInterest.ts`.
- **Reader view**: `ReadingPane` renders either the feed-supplied body (`article.content`/`article.summary`) or, when reader view is toggled (button reads "📖 Reader View"/"📖 Feed View", and auto-enables when a feed item has neither content nor summary), the extracted content from `GET /api/articles/{id}/extracted-content`. Both paths are sanitized with DOMPurify before rendering; reader-view HTML additionally passes `FORBID_TAGS: ['style']` / `FORBID_ATTR: ['style']` so publisher inline styling (e.g. dark page themes) is stripped and the app theme applies.
- **State**: Zustand stores in `src/stores/` — `uiStore` (selection/focus/panel state), `preferencesStore` (localStorage-persisted settings: theme, font sizes, sort order, hide-read), and `priorityStore` (Priority view state). `preferencesStore` uses Zustand's `persist`; adding a field with a default does **not** retroactively apply to existing users — needs a `merge` function or version migration.
- **Keyboard shortcuts**: `useKeyboardShortcuts` hook implements vim-style navigation (`j`/`k`/`n`/`p`/`m`/`s`/`o`/`b`/`v`/`r`) plus `g`-prefixed chords and `+`/`-` font-size adjustment on the focused panel; it is also wired to Priority-specific actions (`onPriorityNextPage`, `onPriorityRefresh`) when `/priority` is active.
- **Engagement capture**: `hooks/useEngagement.ts`'s `useOpenOriginal` fires `window.open` then a fire-and-forget `PUT /api/articles/{id}/engagement/open`; star/board/Raindrop saves and the reading pane's `Forget` action (`useForgetEngagement`, `DELETE /api/articles/{id}/engagement`) each trigger `afterEngagement` from `hooks/engagementReaction.ts`, which refetches the article and invalidates learned/suggestion query keys without ever invalidating `['priority']` (so a Priority list being triaged does not re-sort mid-session).
- **Themes**: 6 themes (3 dark/3 light) in `src/themes.ts`, applied via `useTheme`, persisted in `preferencesStore`.
- **Build/embed**: `npm run build` outputs to `src/main/resources/static/`; the Gradle `npmBuild` task (depends on `npmInstall`) wires into `./gradlew build`'s `processResources` so the SPA ships inside the Spring Boot jar. `SpaForwardController` (in `config/`) forwards non-API routes to the SPA's `index.html` for client-side routing. See [Operations Runbook](../operations/runbook.md) for the full build/deploy sequence — the frontend must be rebuilt with `clean` before every image build or a stale bundle ships.

## Infrastructure dependencies

- **PostgreSQL**: primary datastore, Flyway-migrated (`src/main/resources/db/migration/`), external at `pg.bartram.org` in production (not deployed by the Helm chart — see [Operations Runbook](../operations/runbook.md)).
- **Redis**: backs `@Cacheable` (currently only `RaindropService.listCollections`) via Spring Cache abstraction.
- **Docker**: required locally for both `./gradlew test` (Testcontainers-backed repository/integration tests) and `./gradlew bootRun` (Compose-managed Postgres/Redis). `./gradlew bootTestRun` runs the app itself against Testcontainers-managed services with no external Compose needed.
