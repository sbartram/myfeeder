---
type: Testing Guide
title: myfeeder Testing Guide
description: Summarizes the test patterns used across myfeeder's backend (JUnit/Mockito/Testcontainers/WebMvcTest) and frontend (Vitest/React Testing Library), where to find representative tests for each layer — including interest scoring, engagement, and feedback — and gotchas that have caused false-positive or brittle tests in the past.
resource: src/test/java/org/bartram/myfeeder
tags: [testing, junit, vitest, testcontainers, interest-scoring, engagement]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-2c322ae808d4737e641de2c4
    resource: repo://src/main/frontend/src/components/FeedPanel.test.tsx
  - id: openwiki-source-c0a4ce08cb43a0cdabdd89d1
    resource: repo://src/main/frontend/src/components/InterestsDialog.test.tsx
  - id: openwiki-source-83ccd47a37846705bb2f1fd0
    resource: repo://src/main/frontend/src/components/ReadingPane.test.tsx
  - id: openwiki-source-3efe87f2261caaef11357f39
    resource: repo://src/main/frontend/src/components/SettingsDialog.test.tsx
  - id: openwiki-source-52aa8eb0a719bbaa1caec17a
    resource: repo://src/main/frontend/src/hooks/useKeyboardShortcuts.test.ts
  - id: openwiki-source-4af955d34928e59a6c8de611
    resource: repo://src/test/java/org/bartram/myfeeder/controller/FeedbackApiIntegrationTest.java
  - id: openwiki-source-85e307461f160ad90bda8ad6
    resource: repo://src/test/java/org/bartram/myfeeder/controller/PriorityApiIntegrationTest.java
  - id: openwiki-source-a57d7e53cd49fac081e44335
    resource: repo://src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java
  - id: openwiki-source-cd953d153d1f926895a54be9
    resource: repo://src/test/java/org/bartram/myfeeder/DevProfileConfigTest.java
  - id: openwiki-source-7d7e0e36e54df1da05559741
    resource: repo://src/test/java/org/bartram/myfeeder/repository/InterestLearnedGridTest.java
  - id: openwiki-source-25459288a64e872a7321bcf1
    resource: repo://src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesEngagementTest.java
  - id: openwiki-source-7c575fe7d35b5a47d1440e92
    resource: repo://src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesLatencyTest.java
  - id: openwiki-source-d2b8a99388f4e9c226c75976
    resource: repo://src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesZeroEngagementTest.java
  - id: openwiki-source-68271ef0e1a2be5bfdfef669
    resource: repo://src/test/java/org/bartram/myfeeder/repository/V7EngagementMigrationTest.java
  - id: openwiki-source-1ff5bdeec629441f7ddc8559
    resource: repo://src/test/java/org/bartram/myfeeder/service/ArticleExtractionServiceTest.java
  - id: openwiki-source-cb4db298ffe0a7952491421d
    resource: repo://src/test/java/org/bartram/myfeeder/service/ArticleFeedbackServiceTest.java
  - id: openwiki-source-e78a8dc8230ab22de3bc6dec
    resource: repo://src/test/java/org/bartram/myfeeder/service/ArticleScoringFlowTest.java
  - id: openwiki-source-e69b42d9af47850ecbba0e8b
    resource: repo://src/test/java/org/bartram/myfeeder/service/ArticleScoringServiceTest.java
  - id: openwiki-source-13380f46e0f48b93b264295a
    resource: repo://src/test/java/org/bartram/myfeeder/service/FeedUrlValidatorTest.java
  - id: openwiki-source-5477ea40c64761c726815a27
    resource: repo://src/test/java/org/bartram/myfeeder/service/InterestPreviewServiceTest.java
  - id: openwiki-source-162a400480560cbcc0e77e45
    resource: repo://src/test/java/org/bartram/myfeeder/service/InterestRescoreServiceTest.java
  - id: openwiki-source-a278fe454044af67eaf99074
    resource: repo://src/test/java/org/bartram/myfeeder/service/InterestServiceTest.java
  - id: openwiki-source-32ddad5e33e085c332b1d746
    resource: repo://src/test/java/org/bartram/myfeeder/service/InterestStatusServiceTest.java
  - id: openwiki-source-9cd60d7e630b8c9834f0d6f3
    resource: repo://src/test/java/org/bartram/myfeeder/service/ScoringIsolationTest.java
  - id: openwiki-source-04c57a18495e5e127d1fa0c1
    resource: repo://src/test/java/org/bartram/myfeeder/service/ScoringQueueTest.java
  - id: openwiki-source-04f08f7bf5a515f66baf4a11
    resource: repo://src/test/java/org/bartram/myfeeder/service/TopicSuggestionServiceTest.java
  - id: openwiki-source-d877f90b5abc3c8fd9d14b9b
    resource: repo://src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java
  - id: openwiki-source-dd2d645abee0bc0755ca1501
    resource: repo://src/test/resources/application-dev.yaml
  - id: openwiki-source-f390f7f52c9adafdf38e7480
    resource: repo://src/test/resources/application.yaml
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Testing Guide

## Backend test patterns

| Layer | Pattern | Example |
|---|---|---|
| Service unit tests | Mockito, `@ExtendWith(MockitoExtension.class)`, `@Mock`/`@InjectMocks` | `FeedServiceTest`, `FeedPollingServiceTest`, `ArticleServiceTest`, `RaindropServiceTest` |
| Controller tests | `@WebMvcTest` + `MockMvc` + `@MockitoBean` for service deps | `ArticleControllerTest`, `FeedControllerTest`, `BoardControllerTest`, `InterestControllerTest`, `InterestPreviewControllerTest`, `InterestRescoreControllerTest` |
<!-- openwiki: broken internal link [../../src/test/java/org/bartram/myfeeder/repository] file "../../src/test/java/org/bartram/myfeeder/repository" does not exist. Fix the href or restore the target, then delete this comment. -->
| Repository tests | `@DataJdbcTest` + `@Import(TestcontainersConfiguration.class)` against real Postgres | under [`src/test/java/org/bartram/myfeeder/repository`](../../src/test/java/org/bartram/myfeeder/repository) |
| Parser tests | Plain unit tests against sample feed files | `FeedParserTest`, samples in `src/test/resources/feeds/` |
| Full integration | `@SpringBootTest` + `@Import(TestcontainersConfiguration.class)`, verifies all beans wire | `MyfeederApplicationTests` |
| Migration tests | Insert a legacy-shape row via `JdbcTemplate`, re-run the migration SQL manually, assert post-migration shape (Flyway already ran at `@DataJdbcTest` startup, so a fresh DB can't "re-run" an old migration naturally) | `V4StripRaindropApiTokenMigrationTest`, `V6InterestScoringMigrationTest`, `V7EngagementMigrationTest` |
| End-to-end API integration | `@SpringBootTest(webEnvironment = RANDOM_PORT)` or MockMvc over the full context, exercising a whole feature's HTTP surface against Testcontainers Postgres | `PriorityApiIntegrationTest`, `TopicSuggestionApiIntegrationTest`, `FeedbackApiIntegrationTest`, `InterestApiIntegrationTest`, `InterestRescoreApiIntegrationTest`, `EngagementApiIntegrationTest` |

Run all backend tests: `./gradlew test` (requires Docker for Testcontainers). Run one class: `./gradlew test --tests "org.bartram.myfeeder.MyfeederApplicationTests"`.

`src/test/resources/application.yaml` must define `myfeeder.*` properties and a dummy `spring.ai.anthropic.api-key` for the context to load.

### Gotchas specific to backend tests

- **`@WebMvcTest` omits `BuildPropertiesAutoConfiguration`** — the `BuildProperties` bean (used by `VersionController`) is absent in controller-slice tests. Either `@Autowired(required = false)` and handle `null`, or `@Import` a test config exposing a `BuildProperties` bean from a `Properties` literal. The same caveat applies to other actuator/`info.*` auto-configured beans.
- Resilience4j-annotated methods (`RaindropApiClientImpl`, and Jev's `jev` instances) are AOP-proxy-based — testing fallback or retry/breaker behavior means going through the proxy, not calling the private fallback method directly; see `RaindropApiClientImplTest` and `JevResilienceTest` for the pattern.

## Interest scoring and engagement test coverage

The interest-scoring and engagement-learning pipelines ([Interest Scoring Workflow](../workflows/interest-scoring.md), [Engagement Learning Workflow](../workflows/engagement-learning.md), [Interest Ranking domain](../domain/interest-ranking.md)) have their own layered test suite, mirroring the backend pattern table above:

| Concern | Test(s) | What it proves |
|---|---|---|
| Blend/profile scoring service | `ArticleScoringServiceTest`, `ArticleScoringFlowTest` | Jev request/response mapping, score persistence, and the end-to-end scoring flow for a single article |
| Scoring concurrency/isolation | `ScoringQueueTest`, `ScoringIsolationTest` | The single-threaded `interestScoringExecutor` queue behavior, `TaskRejectedException` handling, and that scoring one article's failure doesn't corrupt another's state |
| Interest CRUD / rubric | `InterestServiceTest` | Interest and topic persistence, validation, defaults |
| Status/badge endpoint | `InterestStatusServiceTest` | `/api/interest/status` eligibility counts and tier thresholds |
| Preview (dry-run scoring) | `InterestPreviewServiceTest`, `InterestPreviewControllerTest` | Scoring a sample article against draft rubric without persisting |
| Re-score workflow | `InterestRescoreServiceTest`, `InterestRescoreControllerTest`, `InterestRescoreApiIntegrationTest` | Resetting score rows so unread articles are re-queued |
| Feedback (thumbs) | `ArticleFeedbackServiceTest`, `FeedbackApiIntegrationTest` | Vote persistence, learned-score recomputation inputs |
| Gap-discovery suggestions | `TopicSuggestionServiceTest`, `TopicSuggestionApiIntegrationTest`, `TopicSuggestionStoreTest` | Near-miss detection and topic draft suggestion lifecycle |
| Article extraction | `ArticleExtractionServiceTest` | Full-content extraction feeding the scorer |
| Feed URL validation | `FeedUrlValidatorTest` | Input validation ahead of polling/scoring |
| Learned-score SQL | `InterestLearnedGridTest`, `InterestScoreQueriesTest`, `InterestScoreQueriesEngagementTest`, `InterestScoreQueriesZeroEngagementTest`, `InterestScoreQueriesLatencyTest` | The blend/learned-score query grid across engagement states, zero-engagement edge cases, and query latency |
| Priority view | `PriorityApiIntegrationTest`, `PriorityServiceTest`, `PriorityPageTest` | The combined priority feed (score + engagement + recency) end-to-end |
| Engagement migration | `V7EngagementMigrationTest` | The schema migration adding engagement columns, verified with the insert-legacy-row-then-replay-SQL pattern |
| Engagement capture API | `EngagementApiIntegrationTest`, `ArticleEngagementStoreTest` | Open/save engagement event recording feeding the learned-score blend |
| Config/profile integrity | `DevProfileConfigTest` | The test-vs-dev-vs-main `application.yaml` split described below |

Calibration-only artifacts (`InterestCalibrationSpikeTest`, `InterestCalibrationReplayRunTest`, `InterestCalibrationReplaySqlTest`, `CalibrationStatsTest`) live under `src/test/java/org/bartram/myfeeder/integration` and `.../repository`; they replay historical scoring data against calibration SQL rather than exercising request/response wiring, and are a separate concern from the functional suites above.

## The test-vs-main `application.yaml` split (Jev)

`src/test/resources/application.yaml` is **offline by design**: it defines `spring.ai.typesafe.*` with no API key placeholder at all, a loopback `base-url: http://127.0.0.1:9` (a port nothing listens on, so a stray call fails immediately instead of reaching the network), and `sweep-initial-delay: PT1H` so `@SpringBootTest` contexts never kick off a sweep during the regular suite run (`src/test/resources/application.yaml#L1-L9`, `src/test/resources/application.yaml#L39`).

`TestMyfeederApplication` — the entry point for `./gradlew bootTestRun` and IDE launches, not for `./gradlew test` — activates the `dev` Spring profile, which loads `src/test/resources/application-dev.yaml` as an overlay restoring main's live values: the real `${MYFEEDER_TYPESAFE_API_KEY}` placeholder, the real Jev `base-url: https://api.typesafe.ai`, a `PT1M` first sweep, and the real 5s/30s HTTP client timeouts (`src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java#L7-L13`, `src/test/resources/application-dev.yaml#L1-L28`).

`DevProfileConfigTest` enforces this split with four checks: that the `dev` profile actually restores main's values; that *without* the profile the environment stays offline (loopback base-url, `PT1H` delay, no key) even if `MYFEEDER_TYPESAFE_API_KEY` is exported; that the test yaml plus the dev overlay resolve **every** key in `src/main/resources/application.yaml` to main's actual value (the only exception is the Jev `base-url`, which the overlay reads from `TypeSafeProperties`'s own default rather than hardcoding); and that no other test source file anywhere under `src/test/java` contains a profile-activation token (`withAdditionalProfiles`, `@ActiveProfiles`, `SPRING_PROFILES`, etc.) (`src/test/java/org/bartram/myfeeder/DevProfileConfigTest.java#L48-L149`).

**Never export `SPRING_AI_TYPESAFE_*` or `SPRING_PROFILES_ACTIVE=dev` in the shell that runs `./gradlew test`.** Either would let the suite reach the real, billed Jev API instead of the loopback stub — this is called out explicitly in the repository's `CLAUDE.md` Gotchas section (`/CLAUDE.md#L171`).

## Frontend test patterns

Vitest + React Testing Library. Run: `cd src/main/frontend && npm test`.

Representative tests live next to their source. Beyond the original core (`ArticleList.test.tsx`, `AppShell.test.tsx`, `MarkOlderReadDialog.test.tsx`, `SettingsDialog.test.tsx`, `useKeyboardShortcuts.test.ts`, `useFolders.test.ts`, `useOpml.test.ts`, `useTheme.test.ts`, `useVersion.test.ts`, `api/client.test.ts`), the interest/engagement/feedback UI has its own dense layer: `InterestsDialog.test.tsx` (by far the largest frontend test file), `TopicRow.test.tsx`, `WhyBreakdown.test.tsx`, `ScoreRow.test.tsx`, `InterestBadge.test.tsx`, `PriorityList.test.tsx`, `PriorityBanner.test.tsx`, `FeedbackBar.test.tsx`, `FeedbackNotice.test.tsx`, `useInterest.test.tsx`, `usePriorityArticles.test.ts`, `useFeedback.test.ts`, `useEngagement.test.ts`, `engagementReaction.test.ts`, and `engagementRefresh.test.ts`.

### Gotcha: `vi.mock` of `preferencesStore` is full-replacement

`SettingsDialog.test.tsx`, `FeedPanel.test.tsx`, and `ReadingPane.test.tsx` each `vi.mock` the entire `preferencesStore` module with a literal object (`src/main/frontend/src/components/SettingsDialog.test.tsx#L17-L32`). Adding a new export to `preferencesStore` requires updating **every** mock that consumes it, or tests fail with `No "X" export is defined on the mock`. Prefer:

```ts
vi.mock('../stores/preferencesStore', async (importOriginal) => ({
  ...await importOriginal(),
  usePreferences: /* override */,
}))
```

for new tests touching `preferencesStore`, rather than a full manual replacement object.

### Type-checking

Use `npx tsc -b` from `src/main/frontend/` — plain `tsc --noEmit` returns success even with real type errors, because the root `tsconfig.json` has `files: []` and relies on project references.

## What to check when changing each major area

- **Feed lifecycle changes** ([Feed Lifecycle Workflow](../workflows/feed-lifecycle.md)): `FeedPollingSchedulerTest`, `FeedPollingServiceTest`, `FeedServiceTest`, `OpmlImportServiceTest` — the backoff/self-adjusting-interval logic in particular has a history of subtle bugs worth re-reading before touching `computeEffectiveInterval` or `pollAndAdjust`.
- **Interest scoring / blend changes** ([Interest Scoring Workflow](../workflows/interest-scoring.md)): `InterestServiceTest`, `ArticleScoringServiceTest`, `ArticleScoringFlowTest`, `ScoringQueueTest`, `ScoringIsolationTest`, `InterestStatusServiceTest`, `InterestPreviewServiceTest`, `InterestRescoreServiceTest`, `InterestLearnedGridTest`, and `InterestScoreQueriesTest` (plus its `*Engagement`/`*ZeroEngagement`/`*Latency` siblings) — these cover the scoring queue, eligibility window, and the full blend SQL grid; `PriorityApiIntegrationTest` is the top-level proof that scoring, engagement, and the priority view compose correctly end to end.
- **Engagement-learning changes** ([Engagement Learning Workflow](../workflows/engagement-learning.md)): `ArticleFeedbackServiceTest`, `FeedbackApiIntegrationTest`, `EngagementApiIntegrationTest`, `ArticleEngagementStoreTest`, and `V7EngagementMigrationTest` for the schema; `InterestScoreQueriesEngagementTest`/`InterestScoreQueriesZeroEngagementTest` for the blend's engagement term.
- **Gap-discovery / topic suggestion changes**: `TopicSuggestionServiceTest`, `TopicSuggestionStoreTest`, `TopicSuggestionApiIntegrationTest` — the near-miss threshold (`myfeeder.interest.suggestions.near-miss`) is validated at startup and exercised here.
- **Article extraction / feed URL validation changes**: `ArticleExtractionServiceTest`, `FeedUrlValidatorTest`.
- **Config/profile changes touching `application.yaml`**: `DevProfileConfigTest` — any new key added to `src/main/resources/application.yaml` must also resolve through the test yaml plus `application-dev.yaml` overlay, or `devOverlayResolvesEveryMainKeyToMainsValue` fails.
- **Domain/API changes** ([Interest Ranking domain](../domain/interest-ranking.md)): the relevant `*ControllerTest` plus `PaginatedResponseTest` if pagination/cursor logic is touched; `ArticleServiceTest` for sort-order/cursor comparison logic.
- **Raindrop changes** ([Raindrop Integration](../integrations/raindrop.md)): `RaindropServiceTest` (business rules) and `RaindropApiClientImplTest` (resilience/fallback behavior) — both must stay green if you touch the ignore-exceptions config in `application.yaml`.
- **Jev/TypeSafe client changes** ([Jev / TypeSafe Integration](../integrations/jev-typesafe.md)): `JevApiClientImplTest`, `JevResilienceTest` (retry/breaker AOP behavior), and `JevLiveSmokeTest` (opt-in, hits the real API) — see the application.yaml split above before changing anything Jev-related in the test config.
- **Frontend keyboard/state changes**: `useKeyboardShortcuts.test.ts` covers chord handling and current-article resolution fallback; `InterestsDialog.test.tsx` is now the largest and most complex frontend test file, covering the interests rubric editor, topic suggestions, and re-score flows together.
