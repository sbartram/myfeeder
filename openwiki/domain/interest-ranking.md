---
type: domain-model
title: Interest Ranking Domain Model (Jev Scoring, Topics, Engagement, Feedback)
description: Schema, model classes, API contract and invariants for interest-based article scoring — InterestProfile/InterestTopic/InterestBreakdown, article_score/article_topic_score, article_feedback, article_engagement, topic_suggestion_dismissal — and the limits, cold-start and score-invalidation rules every reader of a score must respect.
tags: [interest-ranking, jev, scoring, interest-profile, interest-topic, article-score, article-feedback, article-engagement, cold-start, domain-model]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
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
  - id: openwiki-source-acd0561993eeb007bdce6a7c
    resource: repo://src/main/java/org/bartram/myfeeder/controller/RescoreRequest.java
  - id: openwiki-source-9ff61ecb2e4e04e1866b4b69
    resource: repo://src/main/java/org/bartram/myfeeder/controller/TopicSuggestionController.java
  - id: openwiki-source-695619f356e42ff9d2a2b193
    resource: repo://src/main/java/org/bartram/myfeeder/model/InterestBreakdown.java
  - id: openwiki-source-c0e9b327a918744fd964dccc
    resource: repo://src/main/java/org/bartram/myfeeder/model/InterestProfile.java
  - id: openwiki-source-7c671d47fafb12956068d856
    resource: repo://src/main/java/org/bartram/myfeeder/model/InterestTopic.java
  - id: openwiki-source-386cfe9689ca6a4bcc1201ca
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java
  - id: openwiki-source-2a86193d3842f7c072ad71de
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java
  - id: openwiki-source-19991d9a978d3abdb7dcfa61
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java
  - id: openwiki-source-54ee9600bde3e6d1f8016bed
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestService.java
  - id: openwiki-source-f66fb2adbe7eeba77418e0f5
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestStatus.java
  - id: openwiki-source-deb596a17c9668be4b3a78b3
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java
  - id: openwiki-source-05d63adb5c2076447b1a2ab6
    resource: repo://src/main/java/org/bartram/myfeeder/service/TierThresholds.java
  - id: openwiki-source-8122e6795ddabaf3e36c6167
    resource: repo://src/main/resources/db/migration/V6__interest_scoring.sql
  - id: openwiki-source-1bf13317d5c3962a6e27f90d
    resource: repo://src/main/resources/db/migration/V7__engagement.sql
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

## Scope

This page documents the **persistent schema and domain invariants** behind interest-based article
scoring: the rubric a user configures (`interest_profile`, `interest_topic`), the scores Jev produces
for each article (`article_score`, `article_topic_score`), the explicit and implicit feedback that
trains learned weights (`article_feedback`, `article_feedback_topic`, `article_engagement`), and the
bookkeeping table for dismissed topic suggestions (`topic_suggestion_dismissal`).

It deliberately stays out of:
- the runtime sweep/queue/dispatch pipeline and the Jev call sequence — see
  [workflows/interest-scoring.md](../workflows/interest-scoring.md);
- how `article_feedback`/`article_engagement` rows are blended into learned weights (the SQL/weight
  math) — see [workflows/engagement-learning.md](../workflows/engagement-learning.md);
- the TypeSafe/Jev client contract itself — see
  [integrations/jev-typesafe.md](../integrations/jev-typesafe.md).

## Schema overview

```mermaid
erDiagram
    interest_profile ||--o{ article_score : "profile_version stamped"
    interest_topic ||--o{ article_topic_score : "topic_version stamped"
    article_score ||--|{ article_topic_score : "child, cascades"
    interest_topic ||--o{ article_feedback_topic : "picked topics"
    article_feedback ||--o{ article_feedback_topic : "narrowing, D-03"
    article }o--|| article_score : "PK = article_id"
    article }o--o{ article_engagement : "sticky per kind"
    article }o--o| topic_suggestion_dismissal : "handled, D-14"
```

All six scoring/feedback tables were introduced in one migration,
[V6__interest_scoring.sql](../../src/main/resources/db/migration/V6__interest_scoring.sql), and the engagement
and suggestion-dismissal tables were added in
[V7__engagement.sql](../../src/main/resources/db/migration/V7__engagement.sql). The V6 migration comment
states it is "the complete interest-scoring schema" and that "later phases add no migrations"
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L1), so V7 only *adds* tables; it never
alters V6 columns.

### interest_profile — the singleton rubric free-text

```sql
CREATE TABLE interest_profile (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    profile_text TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1, -- bumped only when profile_text changes
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO interest_profile (id) VALUES (1);
```
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L4-L9)

There is exactly one row (`id = 1`, enforced by the `CHECK`), seeded at migration time so the app can
always `UPDATE` it rather than insert-or-update. The
[InterestProfile](../../src/main/java/org/bartram/myfeeder/model/InterestProfile.java) model mirrors this:
`version` is "a plain column, not an optimistic-locking field: the service bumps it only when the text
changes" (repo://src/main/java/org/bartram/myfeeder/model/InterestProfile.java#L10-L19).

### interest_topic — the weighted rubric entries

```sql
CREATE TABLE interest_topic (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL, -- short display label; never sent to Jev
    description TEXT NOT NULL, -- goes into the Noul instructions
    weight INTEGER NOT NULL DEFAULT 20 CHECK (weight BETWEEN -50 AND 50), -- points (R1, D-10)
    version INTEGER NOT NULL DEFAULT 1, -- bumped only when description changes
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L11-L18)

The `weight BETWEEN -50 AND 50` database check mirrors the
[InterestTopic](../../src/main/java/org/bartram/myfeeder/model/InterestTopic.java) model's doc comment,
which also records that `name` is "a short display label … that is never sent to Jev" while
`description` "is what the Noul question judges"
(repo://src/main/java/org/bartram/myfeeder/model/InterestTopic.java#L10-L18). Like the profile,
`version` is a plain column bumped only on a description change — not on a name or weight edit.

### article_score / article_topic_score — the write-once judgment

```sql
CREATE TABLE article_score (
    article_id BIGINT PRIMARY KEY REFERENCES article(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('SCORED', 'FAILED', 'SKIPPED')),
    profile_score DOUBLE PRECISION,
    profile_max_level INTEGER,
    profile_confidence DOUBLE PRECISION,
    profile_version INTEGER,
    model TEXT,
    request_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 1,
    last_error TEXT,
    scored_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE article_topic_score (
    article_id BIGINT NOT NULL REFERENCES article_score(article_id) ON DELETE CASCADE,
    topic_id BIGINT NOT NULL REFERENCES interest_topic(id) ON DELETE CASCADE,
    noul DOUBLE PRECISION NOT NULL CHECK (noul BETWEEN 0 AND 1),
    topic_version INTEGER NOT NULL,
    PRIMARY KEY (article_id, topic_id)
);
```
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L21-L39)

The comment above `article_score` is the authoritative state machine: "SCORED is write-once; FAILED
counts attempts; SKIPPED is terminal (R3)" (repo://src/main/resources/db/migration/V6__interest_scoring.sql#L21).
`article_topic_score` is a child of `article_score` ("deleting a score row … also removes its nouls"),
so a Re-score delete or a cascade from `article` removes both the parent judgment and its per-topic
nouls in one statement (repo://src/main/resources/db/migration/V6__interest_scoring.sql#L35-L40). Every
noul row is stamped with `topic_version`, and the profile columns carry `profile_version`, so a reader
of an old score row can tell which rubric version produced it — this is what makes rescoring decisions
possible without a full rescan.

### article_feedback / article_feedback_topic — explicit thumbs

```sql
CREATE TABLE article_feedback (
    article_id BIGINT PRIMARY KEY REFERENCES article(id) ON DELETE CASCADE,
    vote SMALLINT NOT NULL CHECK (vote IN (-1, 1)),
    topics_narrowed BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE article_feedback_topic (
    article_id BIGINT NOT NULL REFERENCES article_feedback(article_id) ON DELETE CASCADE,
    topic_id BIGINT NOT NULL REFERENCES interest_topic(id) ON DELETE CASCADE,
    PRIMARY KEY (article_id, topic_id)
);
```
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L44-L59)

One vote per article (`vote` is `PRIMARY KEY`-scoped to `article_id`), optionally narrowed to specific
topics. The migration comment spells out the semantics: "When `topics_narrowed` is true only the
`article_feedback_topic` child rows count, and zero child rows penalize nothing (D-02)"
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L44-L46), and there is deliberately "no
CHECK [that] ties picked topics to the vote direction" (repo://src/main/resources/db/migration/V6__interest_scoring.sql#L55).
How these rows are blended into learned weights is covered in
[workflows/engagement-learning.md](../workflows/engagement-learning.md).

### article_engagement / topic_suggestion_dismissal — V7 additions

```sql
CREATE TABLE article_engagement (
    article_id BIGINT NOT NULL REFERENCES article(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('OPEN_ORIGINAL', 'STAR', 'BOARD', 'RAINDROP')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (article_id, kind)
);

CREATE TABLE topic_suggestion_dismissal (
    article_id BIGINT PRIMARY KEY REFERENCES article(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('DISMISSED', 'TOPIC_CREATED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```
(repo://src/main/resources/db/migration/V7__engagement.sql#L4-L17)

`article_engagement` is "one sticky row per article and kind" ("Forget deletes the rows; an article or
feed delete cascades") (repo://src/main/resources/db/migration/V7__engagement.sql#L3-L4), capturing
implicit signals (opening the original link, starring, boarding, Raindrop-saving) that also feed the
learned-weight pipeline (see [workflows/engagement-learning.md](../workflows/engagement-learning.md)).
`topic_suggestion_dismissal` makes a handled suggestion stay handled regardless of topic edits: "There
is no topic column and no reference to `interest_topic`, so deleting a topic never touches this row"
(repo://src/main/resources/db/migration/V7__engagement.sql#L11-L13).

## Model classes

- **[InterestProfile](../../src/main/java/org/bartram/myfeeder/model/InterestProfile.java)** — the singleton
  row (`id = 1`), `profileText`, a plain `version` counter, `updatedAt`
  (repo://src/main/java/org/bartram/myfeeder/model/InterestProfile.java#L14-L20).
- **[InterestTopic](../../src/main/java/org/bartram/myfeeder/model/InterestTopic.java)** — `name` (display
  only), `description` (judged text), `weight` in points (-50..50), a plain `version` counter bumped
  only on description change (repo://src/main/java/org/bartram/myfeeder/model/InterestTopic.java#L17-L25).
- **[InterestBreakdown](../../src/main/java/org/bartram/myfeeder/model/InterestBreakdown.java)** — the
  "Why N?" response for a single article's score: `raw`/`total`/`display` plus `rows` ordered by
  absolute points, and `nonMatching` topics whose noul was at or below the hinge
  (repo://src/main/java/org/bartram/myfeeder/model/InterestBreakdown.java#L8-L16). Each `Row` is
  discriminated by `kind` (`PROFILE` or `TOPIC`); a `TOPIC` row's `weight` equals
  `baseWeight + learnedWeight`, and `learnedWeight` itself splits into `thumbsWeight` +
  `engagementWeight`, both already clamped (repo://src/main/java/org/bartram/myfeeder/model/InterestBreakdown.java#L18-L48).
  The arithmetic that produces these numbers (the SQL blend, the caps) belongs to
  [workflows/engagement-learning.md](../workflows/engagement-learning.md); this page only
  documents the shape of the contract.

## InterestService: limits and the single cold-start predicate

[InterestService](../../src/main/java/org/bartram/myfeeder/service/InterestService.java) is the sole owner
of every profile/topic limit, enforced server-side (not only in the UI), with "fixed text that never
echoes the submitted value" on every limit message
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L16-L18):

| Limit | Value | Source |
|---|---|---|
| `MAX_PROFILE_CHARS` | 2000 (UTF-16 code units, same unit as the browser `maxLength`) | repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L23-L48 |
| `MAX_TOPICS` | 25, enforced as a count-then-insert in one transaction | repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L24-L78 |
| `MIN_WEIGHT` / `MAX_WEIGHT` | -50 / +50 | repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L25-L26 |
| `DEFAULT_WEIGHT` | 20 (used when POST omits `weight`) | repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L27 |
| `MAX_NAME_CHARS` / `MAX_DESCRIPTION_CHARS` | 40 / 500 | repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L28-L29 |

Versioning rule: `updateProfile` bumps `version` by 1 only when the trimmed text actually differs from
the stored value, and an empty text clears the profile rather than being rejected
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L40-L56). `updateTopic` applies
the same rule to `description` only — editing `name` or `weight` alone never bumps `version`
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L99-L112). `createTopic`'s
25-topic cap is "a count-then-insert in one transaction; concurrent creates are not serialized
(single user)" (repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L70-L78), and a
non-null `sourceArticleId` marks the suggestion that produced the topic as handled
(`TOPIC_CREATED`) in the same transaction as the insert
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L73-L89). `deleteTopic` relies on
the V6 foreign keys to cascade the delete into `article_topic_score` and `article_feedback_topic`
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L114-L118).

### The single `isColdStart()` predicate

```java
public boolean isColdStart() {
    String text = profileRepository.findById(PROFILE_ID)
            .map(InterestProfile::getProfileText)
            .orElse("");
    return (text == null || text.isBlank()) && topicRepository.count() == 0;
}
```
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L126-L134)

Cold start is true **only** when the profile text is blank after trim **and** there are zero topics —
both conditions, not either. The doc comment is explicit that this is "the single cold-start predicate
… The status endpoint … and the Phase 4 SCOR-06 scorer gate call this method and must not reimplement
it" (repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L126-L129). Three call sites
confirm this ownership: [ArticleScoringService.score](../../src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L47)
skips scoring entirely when cold start is true
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L45-L48),
[InterestRescoreService.rescore](../../src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java#L39)
refuses with a 409 for the same reason
(repo://src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java#L36-L41), and
[InterestStatusService.status](../../src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L32)
reports it verbatim to the frontend
(repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L22-L33). The runtime
sweep that discovers cold start before even trying to dispatch is covered in
[workflows/interest-scoring.md](../workflows/interest-scoring.md).

## /api/interest route table

Five controllers share the `/api/interest` prefix; the split exists so each concern gets its own Spring
bean (e.g. `TopicSuggestionController`'s comment: "A separate controller, so the InterestController slice
needs no new bean", repo://src/main/java/org/bartram/myfeeder/controller/TopicSuggestionController.java#L13).

| Method & path | Controller | Behavior | Status-code contract |
|---|---|---|---|
| `GET /api/interest/profile` | InterestController | Returns the singleton profile | 200 |
| `PUT /api/interest/profile` | InterestController | Updates `profileText`; bumps version only on change | 400 on length or null text via `IllegalArgumentException` |
| `GET /api/interest/topics` | InterestController | Lists topics (ordered) | 200 |
| `GET /api/interest/topics/learned` | InterestController (delegates to `ArticleFeedbackService`) | Each topic's base/learned/effective weight (FDBK-07) | 200 |
| `POST /api/interest/topics` | InterestController | Creates a topic, 25-topic cap, optional `sourceArticleId` | 201; 400 on cap or validation failure |
| `PUT /api/interest/topics/{id}` | InterestController | Updates in place; weight required | 400 on validation; 404 unknown id |
| `DELETE /api/interest/topics/{id}` | InterestController | Deletes topic (cascades) | 204; 404 unknown id |
| `GET /api/interest/status` | InterestStatusController → InterestStatusService | Configured flag, breaker state, cold start, counts, tiers | 200 |
| `POST /api/interest/preview` | InterestPreviewController → InterestPreviewService | Previews a topic's noul for one article | 200; errors follow Jev/TypeSafe mapping |
| `GET /api/interest/suggestions` | TopicSuggestionController | Lists undismissed suggested topics | 200 |
| `PUT /api/interest/suggestions/{articleId}/dismissal` | TopicSuggestionController | Dismisses a suggestion permanently, idempotent | 204 |
| `GET /api/interest/rescore` | InterestRescoreController → InterestRescoreService | Counts rows Re-score would reset | 200 |
| `POST /api/interest/rescore` | InterestRescoreController → InterestRescoreService | Resets the Re-score scope | 200 on success; **409** cold start/unconfigured; **400** `confirm` not true; **415** non-JSON body |

Evidence for the status-code contract:

- **409 cold start / unconfigured** — `InterestRescoreService.rescore()` throws a fixed-text
  `IllegalStateException` when `!jevApiClient.isConfigured() || interestService.isColdStart()`, which
  `GlobalExceptionHandler` maps to `HttpStatus.CONFLICT`
  (repo://src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java#L29-L41,
  repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L50-L56).
- **400 validation** — any `IllegalArgumentException` (missing/invalid `name`, `description`, `weight`,
  profile text too long, or `confirm` not `true` on rescore) is mapped to `HttpStatus.BAD_REQUEST`
  (repo://src/main/java/org/bartram/myfeeder/controller/GlobalExceptionHandler.java#L45-L49,
  repo://src/main/java/org/bartram/myfeeder/controller/InterestRescoreController.java#L26-L28,
  repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L146-L159).
- **415/400 on rescore confirm body** — `POST /api/interest/rescore` is declared
  `consumes = MediaType.APPLICATION_JSON_VALUE`, so Spring rejects a non-JSON ("simple" cross-site) POST
  with 415 before the handler runs; the handler itself then rejects `confirm != true` with 400. The
  controller comment: "JSON-only, so a cross-site 'simple' POST (no body, form or text) is refused with
  415 before any reset" (repo://src/main/java/org/bartram/myfeeder/controller/InterestRescoreController.java#L19-L28).
  The `RescoreRequest` record's doc explains the same defense from the body side: requiring a JSON body
  forces a CORS preflight that "the server never approves"
  (repo://src/main/java/org/bartram/myfeeder/controller/RescoreRequest.java#L3-L6).

## InterestStatusService: single-query counts and served fields

[InterestStatusService](../../src/main/java/org/bartram/myfeeder/service/InterestStatusService.java) assembles
`InterestStatus` from four independent sources in one call
(repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L25-L33):

```java
public InterestStatus status() {
    ScoreCounts c = store.counts(properties.getInterest().eligibilityCutoff());
    ...
    return new InterestStatus(
            jevApiClient.isConfigured(),
            circuitBreakerRegistry.circuitBreaker("jev").getState().name(),
            interestService.isColdStart(),
            c.eligibleUnscored(),
            c.failed(),
            new TierThresholds(t.getHigh(), t.getNeutral()));
}
```

The [InterestStatus](../../src/main/java/org/bartram/myfeeder/service/InterestStatus.java) record documents
each field (repo://src/main/java/org/bartram/myfeeder/service/InterestStatus.java#L7-L17):

- `configured` — a TypeSafe key is set (`JevApiClient.isConfigured()`).
- `breakerState` — the `"jev"` circuit breaker's state name passed through verbatim (`CLOSED`, `OPEN`,
  `HALF_OPEN`, `FORCED_OPEN`, …); reading it "does not trip or reset the breaker"
  (repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L12-L13).
- `coldStart` — delegated to `InterestService.isColdStart()`, never reimplemented.
- `eligibleUnscored` — eligible (unread, in-window) articles with no score row, or a `FAILED` row still
  under `MAX_ATTEMPTS` (3) retries.
- `failed` — eligible articles whose `FAILED` row has reached `MAX_ATTEMPTS`.
- `tiers` — `TierThresholds(high, neutral)` from `myfeeder.interest.blend.tiers`, used to badge a
  display score as high/neutral/low (repo://src/main/java/org/bartram/myfeeder/service/TierThresholds.java#L4-L8).

Both counts are a single consistent snapshot because they come from one SQL statement using
`COUNT(*) FILTER (WHERE ...)` over one `FROM` clause:

```sql
SELECT COUNT(*) FILTER (WHERE (s.article_id IS NULL OR (s.status = 'FAILED' AND s.attempts < 3)))
         AS eligible_unscored,
       COUNT(*) FILTER (WHERE s.status = 'FAILED' AND s.attempts >= 3) AS failed
FROM article a LEFT JOIN article_score s ON s.article_id = a.id
WHERE a."read" = false AND COALESCE(a.published_at, a.fetched_at) > :cutoff
```
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L71-L82,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L234-L244)

`ArticleScoreStore` builds every scoring query — `findNeedingScoring`, `loadCandidate`, `filterNeedingScoring`,
`counts`, `countRescoreScope`/`deleteRescoreScope` — from the same `ELIGIBLE` and `NEEDS_SCORING` string
constants, which is "what makes the sweep, the dispatch recheck, the status counts and Re-score always
agree on which articles are in scope"
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L19-L23). This page documents
the invariant; the sweep/dispatch mechanics that consume it live in
[workflows/interest-scoring.md](../workflows/interest-scoring.md).

## Score invalidation: versions re-read after judge() returns

`ArticleScoringService.score(long articleId)` snapshots the profile and topics **before** calling Jev,
then re-reads both again immediately after `judge()` returns, discarding the result if either rubric
object's version changed in between:

```java
// Snapshot BEFORE the call, so the stored versions are the ones that were sent
InterestProfile profile = interestService.getProfile();
List<InterestTopic> topics = interestService.listTopics();
...
judgment = jevApiClient.judge(state, questions);
...
// The call can take ~90s with retries; if the rubric was saved meanwhile (e.g. just before a
// Re-score), a write-once SCORED row would pin the replaced rubric. Write nothing, use no
// attempt, and let the sweep re-pick the article against the current rubric.
if (!sameRubric(profile, topics, interestService.getProfile(), interestService.listTopics())) {
    log.debug("Rubric changed while scoring article {}; leaving it for the sweep", articleId);
    return;
}
```
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L65-L93)

`sameRubric` compares the profile's `version` plus a `Map<topicId, version>` built from the current topic
list; any difference — including a topic added, removed, or whose description changed — fails the
comparison (repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L140-L151). On a
mismatch the method returns **without** calling `writeScored` or `writeFailed`: "No row, no attempt"
(the same phrase used for transient Jev failures) means the article is left exactly as it was before the
call and the next sweep pass will re-pick it and re-judge it against the current rubric
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L73-L80). This is distinct
from an invalid-answer failure (which *does* write a `FAILED` attempt,
repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L95-L99) and from a
successful write, which stores `profile_version` and each topic's `topic_version` alongside the judgment
so a later reader can always tell which rubric produced a given score
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L160-L182,
repo://src/main/resources/db/migration/V6__interest_scoring.sql#L25-L39).

The method also documents why it holds no transaction across the call: "a DB connection must never be
held across the HTTP call and its retries. Only `ArticleScoreStore#writeScored` is transactional"
(repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L29-L31) — a single Jev call
can take roughly 90 seconds with retries, which is exactly the window the version re-check guards.

## Related pages

- [workflows/interest-scoring.md](../workflows/interest-scoring.md) — the sweep/queue/dispatch
  runtime pipeline that drives `ArticleScoringService.score` and consumes `ArticleScoreStore`'s shared
  eligibility predicates.
- [workflows/engagement-learning.md](../workflows/engagement-learning.md) — how `article_feedback`
  and `article_engagement` rows are blended into `TopicLearned`'s learned/effective weights and the SQL
  blend math behind `InterestBreakdown`'s `thumbsWeight`/`engagementWeight` split.
- [integrations/jev-typesafe.md](../integrations/jev-typesafe.md) — the Jev/TypeSafe client
  contract (`judge()`, `JevJudgment`, question building) that `ArticleScoringService` calls.
- [domain/concepts.md](concepts.md) — broader domain vocabulary.
- [testing/guide.md](../testing/guide.md) — testing conventions, including how scoring and
  rescore scenarios are exercised.
