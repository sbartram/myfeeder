---
type: Testing Guide
title: myfeeder Testing Guide
description: Summarizes the test patterns used across myfeeder's backend (JUnit/Mockito/Testcontainers/WebMvcTest) and frontend (Vitest/React Testing Library), where to find representative tests for each layer (including interest scoring/engagement), and gotchas that have caused false-positive or brittle tests in the past.
resource: src/test/java/org/bartram/myfeeder
tags: [testing, junit, vitest, testcontainers, interest-scoring, engagement]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-8102b8088e082f9e2e546d53
    resource: repo://src/main/frontend/src/components/TopicRow.test.tsx
  - id: openwiki-source-defad8a304525fdcd6f0dec2
    resource: repo://src/test/java/org/bartram/myfeeder/controller/EngagementApiIntegrationTest.java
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
  - id: openwiki-source-2395a3ea2c2c442fa12572f2
    resource: repo://src/test/java/org/bartram/myfeeder/repository/TopicSuggestionStoreTest.java
  - id: openwiki-source-68271ef0e1a2be5bfdfef669
    resource: repo://src/test/java/org/bartram/myfeeder/repository/V7EngagementMigrationTest.java
  - id: openwiki-source-9cd60d7e630b8c9834f0d6f3
    resource: repo://src/test/java/org/bartram/myfeeder/service/ScoringIsolationTest.java
  - id: openwiki-source-04f08f7bf5a515f66baf4a11
    resource: repo://src/test/java/org/bartram/myfeeder/service/TopicSuggestionServiceTest.java
  - id: openwiki-source-d877f90b5abc3c8fd9d14b9b
    resource: repo://src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java
  - id: openwiki-source-dd2d645abee0bc0755ca1501
    resource: repo://src/test/resources/application-dev.yaml
  - id: openwiki-source-f390f7f52c9adafdf38e7480
    resource: repo://src/test/resources/application.yaml
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

# Testing Guide

## Backend test patterns

| Layer | Pattern | Example |
|---|---|---|
| Service unit tests | Mockito, `@ExtendWith(MockitoExtension.class)`, `@Mock`/`@InjectMocks` | `FeedServiceTest`, `FeedPollingServiceTest`, `ArticleServiceTest`, `RaindropServiceTest`, `TopicSuggestionServiceTest` |
| Controller tests | `@WebMvcTest` + `MockMvc` + `@MockitoBean` for service deps | `ArticleControllerTest`, `FeedControllerTest`, `BoardControllerTest`, `InterestControllerTest` |
<!-- openwiki: broken internal link [../../src/test/java/org/bartram/myfeeder/repository] file "../../src/test/java/org/bartram/myfeeder/repository" does not exist. Fix the href or restore the target, then delete this comment. -->
| Repository tests | `@DataJdbcTest` + `@Import(TestcontainersConfiguration.class)` against real Postgres | under [src/test/java/org/bartram/myfeeder/repository](../../src/test/java/org/bartram/myfeeder/repository) |
| Parser tests | Plain unit tests against sample feed files | `FeedParserTest`, samples in `src/test/resources/feeds/` |
| Full integration | `@SpringBootTest` + `@Import(TestcontainersConfiguration.class)`, verifies all beans wire | `MyfeederApplicationTests`, `PriorityApiIntegrationTest`, `EngagementApiIntegrationTest`, `FeedbackApiIntegrationTest`, `TopicSuggestionApiIntegrationTest` |
| Migration tests | Insert a legacy-shape row via `JdbcTemplate`, re-run the migration SQL manually, assert post-migration shape (Flyway already ran at `@DataJdbcTest` startup, so a fresh DB can't "re-run" an old migration naturally) | `V4StripRaindropApiTokenMigrationTest`, `V6InterestScoringMigrationTest`, `V7EngagementMigrationTest` |

Run all backend tests: `./gradlew test` (requires Docker for Testcontainers). Run one class: `./gradlew test --tests "org.bartram.myfeeder.MyfeederApplicationTests"`.

`src/test/resources/application.yaml` must define `myfeeder.*` properties and a dummy `spring.ai.anthropic.api-key` for the context to load.

### Gotchas specific to backend tests

- **`@WebMvcTest` omits `BuildPropertiesAutoConfiguration`** — the `BuildProperties` bean (used by `VersionController`) is absent in controller-slice tests. Either `@Autowired(required = false)` and handle `null`, or `@Import` a test config exposing a `BuildProperties` bean from a `Properties` literal. The same caveat applies to other actuator/`info.*` auto-configured beans.
- Resilience4j-annotated methods (`RaindropApiClientImpl`) are AOP-proxy-based — testing fallback behavior means going through the proxy, not calling the private fallback method directly; see `RaindropApiClientImplTest` for the pattern.

### Gotcha: `bootTestRun` is offline by design, and the dev-profile overlay that un-does it

`./gradlew bootTestRun` and IDE launches run `TestMyfeederApplication`, which boots on the **test classpath** — `src/test/resources/application.yaml` shadows `src/main/resources/application.yaml` there, the same way it does for `./gradlew test` ([src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java#L1-L15](../../src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java#L1-L15)). The test `application.yaml` is intentionally offline: no `spring.ai.typesafe.api-key` placeholder is set at all, `spring.ai.typesafe.base-url` points at `http://127.0.0.1:9` (a loopback port that refuses immediately, so a stray Jev call can never reach the network), and `myfeeder.interest.sweep-initial-delay` is `PT1H` — long enough that a `@SpringBootTest` context never fires its first sweep during a test run ([src/test/resources/application.yaml#L1-L47](../../src/test/resources/application.yaml#L1-L47)).

`TestMyfeederApplication` activates the `dev` profile ([src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java#L7-L13](../../src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java#L7-L13)), whose `src/test/resources/application-dev.yaml` overlay restores main's live values on top of the offline test yaml: the real `spring.ai.typesafe.api-key`/`base-url`, `spring.http.clients` timeouts, `spring.application.name`, the real `myfeeder.raindrop.api-token`, a `PT1M` first sweep instead of `PT1H`, and main's calibrated `blend.tiers.neutral` ([src/test/resources/application-dev.yaml#L1-L28](../../src/test/resources/application-dev.yaml#L1-L28)).

`DevProfileConfigTest` is the guard on this whole arrangement, run without Docker against Spring Boot's real ConfigData pipeline:

- `devProfileRestoresLiveMainSettings` / `withoutTheProfileTheSuiteConfigStaysOffline` prove the two states directly (dev profile active vs. not) against the api-key, base-url, sweep delays and HTTP client timeouts.
- `devOverlayResolvesEveryMainKeyToMainsValue` loads all three YAML files as raw property sources and asserts every key in `src/main/resources/application.yaml` resolves, through the test yaml plus the dev overlay, to main's own (string-compared, never-resolved) value — the one permitted exception is `spring.ai.typesafe.base-url`, which the dev overlay sets to the starter's documented default rather than copying it literally.
- `noTestActivatesTheDevProfile` scans every `*.java` file under `src/test/java` (except itself and `TestMyfeederApplication.java`) for any of the ways a profile can be *activated* (`withAdditionalProfiles`, `@ActiveProfiles`, `SPRING_PROFILES`, etc.) and fails if any test file contains one, with `TestMyfeederApplication.java` kept as the one positive control.

([src/test/java/org/bartram/myfeeder/DevProfileConfigTest.java#L29-L149](../../src/test/java/org/bartram/myfeeder/DevProfileConfigTest.java#L29-L149))

**Never export `SPRING_AI_TYPESAFE_*` or `SPRING_PROFILES_ACTIVE=dev` in a shell before running `./gradlew test`.** Spring Boot's relaxed binding means an exported environment variable overrides the test YAML, which would hand the suite a real, billed Jev API key and a live `base-url` — exactly the scenario `DevProfileConfigTest` exists to keep impossible by default.

## Frontend test patterns

Vitest + React Testing Library. Run: `cd src/main/frontend && npm test`.

Representative tests live next to their source. General UI/state: `ArticleList.test.tsx`, `AppShell.test.tsx`, `MarkOlderReadDialog.test.tsx`, `SettingsDialog.test.tsx`, `useKeyboardShortcuts.test.ts`, `useFolders.test.ts`, `useOpml.test.ts`, `useTheme.test.ts`, `useVersion.test.ts`, `api/client.test.ts`.

Interest scoring / priority / engagement surfaces:

| Test | What it covers |
|---|---|
| `InterestsDialog.test.tsx` | The profile/topic management dialog end to end: profile save, topic create/update/delete, weight validation, negation warnings — largest frontend test file in the repo, routed through a fake `fetch` per test rather than mocked hooks |
| `useInterest.test.tsx` | `useInterestTiers`, topic CRUD mutations, rescore — `vi.mock`'s `../api/interest` with `importOriginal` spread so unrelated exports (like `TierContext`) stay real |
| `engagementReaction.test.ts` | `afterEngagement`: how an engagement event (open/save/star) patches the already-cached Priority pages and triggers a background refetch of the affected article's score |
| `engagementRefresh.test.ts` | The query-invalidation/refetch side effects that follow writing an engagement (board add/remove, read-later), including `invalidateQueries`/`resetQueries`/`refetchQueries` call verification |
| `useEngagement.test.ts` | `useOpenOriginal` — PUT retry/backoff behavior and the GET-refresh of the article after the engagement write |
| `usePriorityArticles.test.ts` | The Priority infinite-query hook and `patchPriorityArticle`, including cache-shape assertions across pages |
| `PriorityList.test.tsx` / `PriorityBanner.test.tsx` | `PriorityList` renders the infinite list end to end against a routed fake `fetch`; `PriorityBanner` is tested as a pure function of `useInterestStatus()` (mocked via `importOriginal`) covering the not-configured/cold-start/breaker-open precedence rules |
| `WhyBreakdown.test.tsx` | Renders the per-topic score breakdown (`PROFILE`/`TOPIC` rows, base/learned/thumbs/engagement weight parts) from a `BreakdownRow`/`InterestBreakdown` fixture, independent of any network call |
| `FeedbackBar.test.tsx` / `TopicRow.test.tsx` | `FeedbackBar` drives the thumbs up/down + narrowing UI against a routed fake `fetch`; `TopicRow` additionally exercises slow, timer-driven typing (see gotcha below) for live weight/negation validation |

### Gotcha: `vi.mock` of `preferencesStore` is full-replacement

`SettingsDialog.test.tsx` (and similar tests) `vi.mock` the entire `preferencesStore` module. Adding a new export to `preferencesStore` requires updating **every** mock that consumes it, or tests fail with `No "X" export is defined on the mock`. Prefer:

```ts
vi.mock('../stores/preferencesStore', async (importOriginal) => ({
  ...await importOriginal(),
  usePreferences: /* override */,
}))
```

for new tests touching `preferencesStore`, rather than a full manual replacement object. The same `importOriginal`-spread pattern is used by the newer interest/engagement tests (`useInterest.test.tsx` mocking `../api/interest`, `PriorityBanner.test.tsx` mocking `../hooks/useInterest`) to avoid the same full-replacement trap.

### Gotcha: fake timers vs. Testing Library's async helpers in `TopicRow.test.tsx`

`TopicRow.test.tsx` types text one character at a time, 100 ms apart, with fake timers running, and deliberately avoids `userEvent` for that interaction because Testing Library's async wrapper waits on a timer that the fake clock freezes — using `userEvent.type` there would hang. Reach for the same manual, timer-driven keystroke helper (rather than `userEvent`) whenever a test needs fake timers and simulated typing together.

### Type-checking

Use `npx tsc -b` from `src/main/frontend/` — plain `tsc --noEmit` returns success even with real type errors, because the root `tsconfig.json` has `files: []` and relies on project references.

## Interest-scoring and engagement test patterns

The learned-weight and engagement model is tested in layers, from pure-SQL grid proofs up through full HTTP integration:

- **`InterestLearnedGridTest`** ([src/test/java/org/bartram/myfeeder/repository/InterestLearnedGridTest.java#L25-L50](../../src/test/java/org/bartram/myfeeder/repository/InterestLearnedGridTest.java#L25-L50)) is a grid proof of the thumbs/engagement split: it runs 14 bases x 13 thumbs values x 8 engagement values (1,456 cells) against real Postgres, picking `noul` values so every clamp boundary (the ±20 learned cap, the ±8 engagement cap, and the overall ±50 sign clamp) lands exactly in float8, so a `BigDecimal` oracle can be compared with `compareTo == 0` rather than an epsilon.
- **`InterestScoreQueriesEngagementTest`**, **`InterestScoreQueriesZeroEngagementTest`**, and **`InterestScoreQueriesLatencyTest`** each isolate one property of the engagement-aware ranking SQL: the engagement contribution's open/save weights and cap ([src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesEngagementTest.java#L24-L29](../../src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesEngagementTest.java#L24-L29)); that zero or absent engagement leaves every raw/badge/effective-weight value unchanged ([src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesZeroEngagementTest.java#L28-L30](../../src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesZeroEngagementTest.java#L28-L30)); and that the ranking query's latency with ~20,000 engagement rows over a 30,000-article/10-topic fixture stays within `10 x baseline + 250 ms` of its own no-engagement baseline, as a regression guard against a catastrophic query plan rather than an absolute latency bound ([src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesLatencyTest.java#L18-L29](../../src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesLatencyTest.java#L18-L29)).
- **`V7EngagementMigrationTest`** proves the `article_engagement`/`topic_suggestion_dismissal` schema shape and constraints (one row per article/kind, cascading deletes) against real Postgres, and includes `rankingSqlReadsEngagementButNotDismissals`, a static guard that greps the ranking SQL to ensure it reads the `article_engagement` table for scoring but never the `topic_suggestion_dismissal` table — dismissals must affect only topic-suggestion visibility, never the interest ranking itself ([src/test/java/org/bartram/myfeeder/repository/V7EngagementMigrationTest.java#L22-L55](../../src/test/java/org/bartram/myfeeder/repository/V7EngagementMigrationTest.java#L22-L55), [#L210](../../src/test/java/org/bartram/myfeeder/repository/V7EngagementMigrationTest.java#L205-L215)).
- **`TopicSuggestionStoreTest`** (repository layer, `@DataJdbcTest`) proves the gap-discovery candidate predicate against real Postgres: SCORED only, unvoted, undismissed, with every topic's best `noul` strictly below the near-miss threshold, within the engagement recency window ([src/test/java/org/bartram/myfeeder/repository/TopicSuggestionStoreTest.java#L21-L31](../../src/test/java/org/bartram/myfeeder/repository/TopicSuggestionStoreTest.java#L21-L31)). **`TopicSuggestionServiceTest`** mocks that store plus `InterestScoreQueries` and proves the ordering (badge ascending, then latest engagement, then higher id first), the suggestion cap/total, and the badge-tier rendering, independent of the database ([src/test/java/org/bartram/myfeeder/service/TopicSuggestionServiceTest.java#L30-L58](../../src/test/java/org/bartram/myfeeder/service/TopicSuggestionServiceTest.java#L30-L58)). **`TopicSuggestionApiIntegrationTest`** drives the full stack over MockMvc/Testcontainers and, besides covering list/dismiss/create-from-suggestion behavior, asserts `@MockitoBean private JevApiClient jevApiClient` is **never called** (`neverCallsJev`) and that `aFailedDismissalInsertRollsBackTheTopic` — proving topic creation from a suggestion and the dismissal write it should trigger are atomic: if the dismissal insert fails, the topic creation rolls back too ([src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java#L46-L82](../../src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java#L46-L82), [#L284](../../src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java#L284-L298)).
- **`PriorityApiIntegrationTest`** runs MockMvc → `ArticleController` → `PriorityService` → `InterestScoreQueries` → Testcontainers Postgres end to end. `engagedArticleAgreesEverywhereAfterRefresh` (with its helper `assertEverySourceAgrees`) is the post-refresh agreement check: after an engagement is recorded, the article's score must agree across the priority list, the cursor-walk ranking, and the single-article-by-id endpoint, so no code path can drift from another ([src/test/java/org/bartram/myfeeder/controller/PriorityApiIntegrationTest.java#L246-L278](../../src/test/java/org/bartram/myfeeder/controller/PriorityApiIntegrationTest.java#L246-L278)).
- **`ScoringIsolationTest`** proves ingest never fails because of Jev: it runs the real `ThreadPoolTaskExecutor`, `ScoringQueue` and `InterestScoringListener`, mocking only the scorer, the score store and the Jev client, and shows that scoring happens on a dedicated `jev-score-*` thread; that a poll finishes (`pollFinishesWhileScoringIsBlocked`) even while a mocked Jev-backed scorer call is blocked for up to 30 s; that a scorer exception never reaches the feed's error state (`scorerFailureNeverReachesTheFeed`); that a failure enqueueing work never fails the poll (`enqueueFailureNeverFailsThePoll`); and that an unconfigured Jev client enqueues nothing at all (`unconfiguredJevEnqueuesNothing`) ([src/test/java/org/bartram/myfeeder/service/ScoringIsolationTest.java#L50-L68](../../src/test/java/org/bartram/myfeeder/service/ScoringIsolationTest.java#L50-L68), [#L113-L167](../../src/test/java/org/bartram/myfeeder/service/ScoringIsolationTest.java#L113-L167)).
- Controller-level engagement/feedback integration tests (`EngagementApiIntegrationTest`, `FeedbackApiIntegrationTest`) follow the same "Jev is mocked and must never be called" shape as `TopicSuggestionApiIntegrationTest`, with their own `neverCallsJev` test, because engagement and feedback are pure read/write-your-own-Postgres paths that must never trigger a Jev scoring call ([src/test/java/org/bartram/myfeeder/controller/EngagementApiIntegrationTest.java#L39-L63](../../src/test/java/org/bartram/myfeeder/controller/EngagementApiIntegrationTest.java#L39-L63)).

See also [Interest Ranking Architecture](../architecture/interest-ranking.md), [Interest Scoring Model](../domain/interest-scoring-model.md), and [Interest Ranking Lifecycle](../workflows/interest-ranking-lifecycle.md) for the domain concepts these tests pin down.

## What to check when changing each major area

- **Feed lifecycle changes** ([Feed Lifecycle Workflow](../workflows/feed-lifecycle.md)): `FeedPollingSchedulerTest`, `FeedPollingServiceTest`, `FeedServiceTest`, `OpmlImportServiceTest` — the backoff/self-adjusting-interval logic in particular has a history of subtle bugs (`933950e`, `c95abec`) worth re-reading before touching `computeEffectiveInterval` or `pollAndAdjust`.
- **Domain/API changes** ([Domain Concepts](../domain/interest-scoring-model.md)): the relevant `*ControllerTest` plus `PaginatedResponseTest` if pagination/cursor logic is touched; `ArticleServiceTest` for sort-order/cursor comparison logic.
- **Raindrop changes** ([Raindrop Integration](../integrations/raindrop.md)): `RaindropServiceTest` (business rules) and `RaindropApiClientImplTest` (resilience/fallback behavior) — both must stay green if you touch the ignore-exceptions config in `application.yaml`.
- **Interest ranking / engagement changes** ([Interest Ranking Architecture](../architecture/interest-ranking.md), [Interest Ranking Lifecycle](../workflows/interest-ranking-lifecycle.md), [Jev Integration](../integrations/jev.md)): the repository-level `InterestLearnedGridTest`/`InterestScoreQueriesEngagementTest`/`InterestScoreQueriesZeroEngagementTest`/`InterestScoreQueriesLatencyTest`/`V7EngagementMigrationTest` for the ranking SQL and schema; `TopicSuggestionStoreTest`/`TopicSuggestionServiceTest`/`TopicSuggestionApiIntegrationTest` for gap discovery; `PriorityApiIntegrationTest` and `ScoringIsolationTest` for end-to-end ranking agreement and ingest isolation from Jev; on the frontend, `useInterest.test.tsx`, `usePriorityArticles.test.ts`, `useEngagement.test.ts`, `engagementReaction.test.ts`/`engagementRefresh.test.ts`, `PriorityList.test.tsx`/`PriorityBanner.test.tsx`, and `WhyBreakdown.test.tsx`.
- **Frontend keyboard/state changes**: `useKeyboardShortcuts.test.ts` is the most complex frontend test file by behavior surface — covers chord handling and the current-article resolution fallback.
