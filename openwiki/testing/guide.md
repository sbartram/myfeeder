---
type: Testing Guide
title: myfeeder Testing Guide
description: Summarizes the test patterns used across myfeeder's backend (JUnit/Mockito/Testcontainers/WebMvcTest) and frontend (Vitest/React Testing Library), the offline-by-design test configuration that keeps the suite from ever calling the billed Jev API, and where to find the interest-ranking/engagement subsystem's heavier proof tests (grid, latency, zero-engagement-equivalence, API integration).
resource: src/test/java/org/bartram/myfeeder
tags: [testing, junit, vitest, testcontainers, interest-ranking, jev, engagement]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-ef7629065e06131773b2ed05
    resource: repo://.claude/skills/interest-calibration/SKILL.md
  - id: openwiki-source-4af955d34928e59a6c8de611
    resource: repo://src/test/java/org/bartram/myfeeder/controller/FeedbackApiIntegrationTest.java
  - id: openwiki-source-85e307461f160ad90bda8ad6
    resource: repo://src/test/java/org/bartram/myfeeder/controller/PriorityApiIntegrationTest.java
  - id: openwiki-source-a57d7e53cd49fac081e44335
    resource: repo://src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java
  - id: openwiki-source-977230c48ae93277ebd24afd
    resource: repo://src/test/java/org/bartram/myfeeder/controller/VersionControllerTest.java
  - id: openwiki-source-cd953d153d1f926895a54be9
    resource: repo://src/test/java/org/bartram/myfeeder/DevProfileConfigTest.java
  - id: openwiki-source-a34a102c8263b8d6cfb872c2
    resource: repo://src/test/java/org/bartram/myfeeder/integration/JevLiveSmokeTest.java
  - id: openwiki-source-08c14869052137507158792f
    resource: repo://src/test/java/org/bartram/myfeeder/integration/JevResilienceTest.java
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
  - id: openwiki-source-d877f90b5abc3c8fd9d14b9b
    resource: repo://src/test/java/org/bartram/myfeeder/TestMyfeederApplication.java
  - id: openwiki-source-dd2d645abee0bc0755ca1501
    resource: repo://src/test/resources/application-dev.yaml
  - id: openwiki-source-f390f7f52c9adafdf38e7480
    resource: repo://src/test/resources/application.yaml
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Testing Guide

## Backend test patterns

| Layer | Pattern | Example |
|---|---|---|
| Service unit tests | Mockito, `@ExtendWith(MockitoExtension.class)`, `@Mock`/`@InjectMocks` | `FeedServiceTest`, `FeedPollingServiceTest`, `ArticleServiceTest`, `RaindropServiceTest` (in `integration/`), `TopicSuggestionServiceTest` |
| Controller tests | `@WebMvcTest` + `MockMvc` + `@MockitoBean` for service deps | `ArticleControllerTest`, `FeedControllerTest`, `BoardControllerTest`, `InterestControllerTest`, `TopicSuggestionApiIntegrationTest` is `@SpringBootTest`, not `@WebMvcTest` — see below |
| Repository tests | `@DataJdbcTest` + `@Import(TestcontainersConfiguration.class)` against real Postgres | under [`src/test/java/.../repository/`](repo://src/test/java/org/bartram/myfeeder/repository) |
| Parser tests | Plain unit tests against sample feed files | `FeedParserTest`, samples in `src/test/resources/feeds/` |
| Full integration | `@SpringBootTest` + `@Import(TestcontainersConfiguration.class)`, verifies all beans wire | `MyfeederApplicationTests` |
| Migration tests | Insert a legacy-shape row via `JdbcTemplate`, re-run the migration SQL manually, assert post-migration shape (Flyway already ran at `@DataJdbcTest` startup, so a fresh DB can't "re-run" an old migration naturally) | `V4StripRaindropApiTokenMigrationTest`, `V6InterestScoringMigrationTest`, `V7EngagementMigrationTest` |
| API integration tests | `@SpringBootTest` + `MockMvc` built from the real `WebApplicationContext`, real Postgres via Testcontainers, Jev mocked with `@MockitoBean` — proves the full controller→service→repository stack, not a slice | `PriorityApiIntegrationTest`, `FeedbackApiIntegrationTest`, `EngagementApiIntegrationTest`, `TopicSuggestionApiIntegrationTest`, `InterestApiIntegrationTest`, `InterestRescoreApiIntegrationTest` |

Run all backend tests: `./gradlew test` (requires Docker for Testcontainers). Run one class: `./gradlew test --tests "org.bartram.myfeeder.MyfeederApplicationTests"`.

`src/test/resources/application.yaml` must define `myfeeder.*` properties and a dummy `spring.ai.anthropic.api-key` for the context to load.

### Gotchas specific to backend tests

- **`@WebMvcTest` omits `BuildPropertiesAutoConfiguration`** — the `BuildProperties` bean (used by `VersionController`) is absent in controller-slice tests. `VersionControllerTest` works around this with its own `@TestConfiguration` that constructs a `BuildProperties` bean from a `Properties` literal. The same caveat applies to other actuator/`info.*` auto-configured beans.
- **Resilience4j-annotated methods are AOP-proxy-based** — testing circuit-breaker/retry fallback behavior means going through the Spring AOP proxy, not calling the private fallback or the target method directly. `JevResilienceTest` is the canonical example: it builds a real `ApplicationContextRunner` with `CircuitBreakerAutoConfiguration`/`RetryAutoConfiguration` and asserts via `AopUtils` that the resolved bean actually is a proxy before exercising breaker/retry transitions against an embedded `HttpServer`.

## Offline-by-design test configuration

myfeeder's test suite is deliberately wired so that `./gradlew test` can never place a real, billed call to Jev (TypeSafe), even if a developer's shell has a live API key exported. The mechanism spans three files:

- **`src/test/resources/application.yaml`** is the test classpath's `application.yaml`. Spring Boot only loads the *first* `classpath:/application.yaml` it finds, and the test classpath puts this file ahead of `src/main/resources/application.yaml`, so every `@SpringBootTest`/`@DataJdbcTest` context — and `./gradlew bootTestRun` — loads this file instead of main's. It has no `spring.ai.typesafe.api-key` placeholder at all (so the key resolves empty unless a profile fills it in), a dead `spring.ai.typesafe.base-url: http://127.0.0.1:9` (port 9 refuses immediately, so a stray call can never reach the network), and a `PT1H` `myfeeder.interest.sweep-initial-delay` (long enough that no `@SpringBootTest` context sweeps during a test run). It also pins the pre-calibration blend/tier/engagement constants that several repository tests assume (see "Interest-calibration skill" below).
- **`TestMyfeederApplication`** is the `bootTestRun` entry point used for local/IDE runs against the test classpath. It activates the `dev` Spring profile (`TestMyfeederApplication.DEV_PROFILE`), which loads **`src/test/resources/application-dev.yaml`** as an overlay. That overlay restores main's real, live values — the real Jev `base-url`, an `api-key` sourced from `${MYFEEDER_TYPESAFE_API_KEY:}`, `sweep-initial-delay: PT1M`, and main's calibrated blend tier — so a developer running `bootTestRun` gets working Jev/raindrop connectivity instead of the offline suite defaults. No automated test ever activates this profile.
- **`DevProfileConfigTest`** is the guard that enforces all of the above against Spring Boot's real `ConfigData` pipeline (no Docker needed):
  - `devProfileRestoresLiveMainSettings` proves that activating `dev` makes the environment resolve the real base-url, a supplied key, and main's `PT1M`/`PT2M` sweep timings.
  - `withoutTheProfileTheSuiteConfigStaysOffline` proves that without `dev`, the key stays blank, the base-url stays loopback, and the sweep delay stays `PT1H`.
  - `devOverlayResolvesEveryMainKeyToMainsValue` loads all three yaml files with `YamlPropertySourceLoader` and asserts, key by key, that `test.yaml` plus the `dev` overlay equals `main`'s `application.yaml` for every key main defines — so the test/dev split can never silently drift from a main property addition. The only key the overlay defines beyond main's set is `spring.ai.typesafe.base-url`, since main leans on the TypeSafe starter's own default.
  - `noTestActivatesTheDevProfile` scans every `.java` file under `src/test/java` (except itself and `TestMyfeederApplication`) for a list of profile-activation tokens (`withAdditionalProfiles`, `@ActiveProfiles`, `SPRING_PROFILES`, etc.) and fails if any test file contains one; it also asserts neither yaml file sets `spring.profiles.*`.

**Operational rule**: never export `SPRING_AI_TYPESAFE_*` or `SPRING_PROFILES_ACTIVE=dev` in the shell that runs `./gradlew test`. Doing so does not change which `application.yaml` loads (no automated test activates `dev`), but a stray real key combined with a future code or config change that accidentally re-enables a live base-url is the exact failure mode this configuration exists to prevent — keep the shell clean. The one intentionally live exception is `JevLiveSmokeTest`, an opt-in smoke test gated on `JEV_LIVE_SMOKE=true` (not on the key alone) that runs the production wiring and makes one real, billed Jev call; run it explicitly with `./gradlew cleanTest test --tests 'org.bartram.myfeeder.integration.JevLiveSmokeTest'`, never as part of a normal `./gradlew test`.

### Interest-calibration skill: keep test-yaml constants in sync with main

The test yaml's blend constants (`profile-points: 100`, `learn-rate: 2`, `learned-cap: 20`, `tiers.high: 70`/`tiers.neutral: 40`, `engagement.open-weight: 0.25`/`save-weight: 0.5`/`cap: 8`) are frozen pre-calibration (D-01) defaults, not copies of main's tuned values — main's `application.yaml` and `application-dev.yaml` carry whatever production has calibrated since (D-14). `InterestScoreQueriesTest`, `InterestScoreQueriesEngagementTest`, `InterestScoreQueriesZeroEngagementTest`, `InterestLearnedGridTest`, `FeedbackApiIntegrationTest` and `PriorityApiIntegrationTest` all bind these exact D-01 numbers in their fixtures and oracles. **Any change to a test-yaml blend/tier/engagement constant, or to main's calibrated value that the test yaml must stay compatible with, must go through the `interest-calibration` skill/process** (`scripts/interest-calibration-replay.sh`, drift-guarded by `InterestCalibrationReplaySqlTest` and `InterestCalibrationReplayRunTest`) rather than a hand edit — it is the only process that both re-derives a calibrated value correctly and keeps `DevProfileConfigTest`'s "every main key resolves" invariant intact.

## Interest-ranking and engagement proof tests

The interest-ranking/engagement subsystem ([Interest Ranking domain](../domain/interest-ranking.md), [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md), [Engagement and Suggestions](../workflows/engagement-and-suggestions.md)) carries the heaviest test suites in the repository, because its blend math, caps, and SQL predicates must be proved exactly rather than spot-checked. These all run as `@DataJdbcTest`/`@SpringBootTest` against real Postgres via `TestcontainersConfiguration`:

| Test | What it guards |
|---|---|
| `InterestLearnedGridTest` ([repo](repo://src/test/java/org/bartram/myfeeder/repository/InterestLearnedGridTest.java)) | Proves the thumbs/engagement split of the learned model exactly across a grid of 14 bases × 13 thumbs values × 8 engagement values, with its own bound constants (learn-rate 32, learned-cap 20, engagement open/save/cap 0.25/0.5/8) chosen so every clamp boundary is reachable without floating-point rounding noise; a `BigDecimal` oracle is compared with `compareTo == 0`. |
| `InterestScoreQueriesEngagementTest` ([repo](repo://src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesEngagementTest.java)) | Proves the engagement part of the learned model (open/save weights, the hinge, the cap) against the D-01 constants bound in the test itself, asserting effective weights, badges and whole-map equality — never the split learned components. |
| `InterestScoreQueriesZeroEngagementTest` ([repo](repo://src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesZeroEngagementTest.java)) | Proves D-05/LRN-05: with engagement at zero or absent, every raw score, badge, effective weight and the Priority order match the frozen pre-engagement `v0.2.1` unread-blend SQL (`interest/v021-unread-blend.sql`) exactly — a cap-0 equivalence oracle that does not depend on the current code's own text. |
| `InterestScoreQueriesLatencyTest` ([repo](repo://src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesLatencyTest.java)) | Seeds ~30,000 articles and ~20,000 `article_engagement` rows and times each query (`priorityFirstPage`, `breakdownInputs`, `allTopicWeights`) as the median of 5 warm runs after 3 warm-ups, both with and without engagement rows; each query with engagement must stay within `10 × baseline + 250 ms` (D-17). The guard only catches catastrophic query plans — printed `LATENCY`/`EXPLAIN` lines are the record for manual verification. |
| `V7EngagementMigrationTest` ([repo](repo://src/test/java/org/bartram/myfeeder/repository/V7EngagementMigrationTest.java)) | Proves the V7 schema shape, constraints and cascades, plus a static guard that the ranking SQL reads `article_engagement` but never `topic_suggestion_dismissal` (the dismissal table is read only by the gap-discovery query, never by the Priority/score blend). |
| `TopicSuggestionStoreTest` ([repo](repo://src/test/java/org/bartram/myfeeder/repository/TopicSuggestionStoreTest.java)) | Proves the D-08 gap-discovery predicate against real Postgres: SCORED only, no vote, no dismissal, best noul strictly below the near-miss threshold over every topic/sign, and a strict window on the latest engagement. |
| `TopicSuggestionServiceTest` ([repo](repo://src/test/java/org/bartram/myfeeder/service/TopicSuggestionServiceTest.java)) | Mockito unit test over a mocked store and blend; proves the D-05 ordering (badge ascending, then latest engagement), the D-07 cap and total, and a badge-drop edge case. |
| `TopicSuggestionApiIntegrationTest` ([repo](repo://src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java)) | End-to-end MockMvc → `TopicSuggestionController` → `TopicSuggestionService` → `TopicSuggestionStore`/`InterestScoreQueries` → Testcontainers Postgres. Asserts the list is still served when Jev is unconfigured (D-03) and `verify(jevApiClient, never()).judge(...)`; the two writes (dismiss, and topic-create from a suggestion) are proven permanent, idempotent, and — for topic-create — atomic with the topic insert (a failure rolls back with zero rows persisted). |
| `PriorityApiIntegrationTest` ([repo](repo://src/test/java/org/bartram/myfeeder/controller/PriorityApiIntegrationTest.java)) | End-to-end Priority/article API proof. `engagedArticleAgreesEverywhereAfterRefresh` (Phase 10 SC-3/LRN-06) asserts that after an engagement, and again after a Forget, one engaged article's score agrees across the Priority walk, `GET` by id, its breakdown, and the feed list, and that its Priority position follows the score change. |
| `FeedbackApiIntegrationTest` ([repo](repo://src/test/java/org/bartram/myfeeder/controller/FeedbackApiIntegrationTest.java)) | End-to-end MockMvc → `ArticleController` → `ArticleFeedbackService` → `ArticleFeedbackStore`/`InterestScoreQueries` → Testcontainers Postgres; `JevApiClient` is `@MockitoBean`'d and `verify(jevApiClient, never()).judge(...)` is asserted after every vote path, since thumbs feedback must never itself trigger a Jev call. |

Related, narrower tests worth knowing about in the same area: `InterestCalibrationReplaySqlTest`/`InterestCalibrationReplayRunTest` (drift-guard the calibration replay SQL against the live `InterestScoreQueries` blend text), `EngagementApiIntegrationTest` and `InterestApiIntegrationTest`/`InterestRescoreApiIntegrationTest` (further API-integration proofs over engagement capture, profile/topic CRUD, and rescoring), and `JevResilienceTest`/`JevApiClientImplTest` (the Jev client's resilience and request/response mapping, covered on the [Jev/TypeSafe integration page](../integrations/jev-typesafe.md)).

## Frontend test patterns

Vitest + React Testing Library. Run: `cd src/main/frontend && npm test`.

Representative tests live next to their source: `ArticleList.test.tsx`, `AppShell.test.tsx`, `MarkOlderReadDialog.test.tsx`, `SettingsDialog.test.tsx`, `useKeyboardShortcuts.test.ts`, `useFolders.test.ts`, `useOpml.test.ts`, `useTheme.test.ts`, `useVersion.test.ts`, `api/client.test.ts`. The interest-ranking/engagement UI has its own, larger set: `InterestsDialog.test.tsx` (profile/topic editing, rescore, suggestions — the largest frontend test file in the repo), `useInterest.test.tsx` (the `useQuery`/`useMutation` hooks backing that dialog, badge tier context), `TopicRow.test.tsx`, `NarrowPicker.test.tsx`, `FeedbackBar.test.tsx`, `InterestBadge.test.tsx`, `WhyBreakdown.test.tsx`, `PriorityList.test.tsx`/`PriorityBanner.test.tsx`, `ScoreRow.test.tsx`, and the engagement hooks `useEngagement.test.ts`, `engagementReaction.test.ts`, `engagementRefresh.test.ts`, `useFeedback.test.ts`, `usePriorityArticles.test.ts`.

### Gotcha: `vi.mock` of `preferencesStore` is full-replacement

`SettingsDialog.test.tsx` (and similar tests such as `FeedPanel.test.tsx`/`ReadingPane.test.tsx`) `vi.mock` the entire `preferencesStore` module. Adding a new export to `preferencesStore` requires updating **every** mock that consumes it, or tests fail with `No "X" export is defined on the mock`. Prefer:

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

- **Feed lifecycle changes** ([Feed Lifecycle Workflow](../workflows/feed-lifecycle.md)): `FeedPollingSchedulerTest`, `FeedPollingServiceTest`, `FeedServiceTest`, `OpmlImportServiceTest` — the backoff/self-adjusting-interval logic in particular has a history of subtle bugs (`933950e`, `c95abec`) worth re-reading before touching `computeEffectiveInterval` or `pollAndAdjust`.
- **Domain/API changes** ([Domain Concepts](../domain/concepts.md)): the relevant `*ControllerTest` plus `PaginatedResponseTest` if pagination/cursor logic is touched; `ArticleServiceTest` for sort-order/cursor comparison logic.
- **Raindrop changes** ([Raindrop Integration](../integrations/raindrop.md)): `RaindropServiceTest` (business rules, in `integration/`) and `RaindropApiClientImplTest` (resilience/fallback behavior) — both must stay green if you touch the ignore-exceptions config in `application.yaml`.
- **Interest-ranking / blend / badge changes** ([Interest Ranking domain](../domain/interest-ranking.md)): `InterestScoreQueriesTest`, `InterestScoreQueriesEngagementTest`, `InterestScoreQueriesZeroEngagementTest`, `InterestLearnedGridTest`, and `InterestScoreQueriesLatencyTest` for performance — re-run all five together, since a correctness fix that changes the blend's shape can silently blow the latency budget on the 30k-row fixture. Run the interest-calibration skill (above) before touching any blend/tier/engagement constant shared between main and the test yaml.
- **Engagement capture / gap-discovery (suggestions) changes** ([Engagement and Suggestions Workflow](../workflows/engagement-and-suggestions.md)): `V7EngagementMigrationTest`, `TopicSuggestionStoreTest`, `TopicSuggestionServiceTest`, `TopicSuggestionApiIntegrationTest`, `EngagementApiIntegrationTest`, `FeedbackApiIntegrationTest`, `PriorityApiIntegrationTest` — check that no new code path lets a feedback/engagement write reach `JevApiClient.judge`, since every one of these tests asserts `never()` on that call.
- **Jev/TypeSafe integration changes** ([Jev (TypeSafe) Integration](../integrations/jev-typesafe.md)): `JevApiClientImplTest`, `JevResilienceTest` (circuit breaker/retry through the real AOP proxy), `TypeSafeConfigTest`, and — only when deliberately testing live connectivity — the opt-in `JevLiveSmokeTest` gated by `JEV_LIVE_SMOKE=true`. Re-run `DevProfileConfigTest` after any change to `application.yaml`'s `spring.ai.typesafe.*` keys, since it enforces that the test/dev yaml split still resolves every main key.
- **Frontend keyboard/state changes** ([Architecture Overview](../architecture/overview.md)): `useKeyboardShortcuts.test.ts` is the most complex frontend test file outside the interest-ranking UI — covers chord handling and the current-article resolution fallback.
