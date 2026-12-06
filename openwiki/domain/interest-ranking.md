---
type: domain-model
title: Interest Ranking Domain Model (Jev Scoring, Learned Weights, Engagement)
description: The six interest-ranking tables (profile, topics, scores, feedback, engagement, suggestion dismissals), their lifecycle invariants, and the learned-weight blend formulas and tier thresholds that score/ranking changes must preserve.
tags: [interest-ranking, jev, scoring, learned-weights, engagement, domain-model, blend-formula]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
  - id: openwiki-source-334ffec54797a16aad652877
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleFeedbackStore.java
  - id: openwiki-source-386cfe9689ca6a4bcc1201ca
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java
  - id: openwiki-source-94dc2121850c84810cb8a419
    resource: repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java
  - id: openwiki-source-b73fb67f4958acd1b9891c47
    resource: repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java
  - id: openwiki-source-2a86193d3842f7c072ad71de
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java
  - id: openwiki-source-54ee9600bde3e6d1f8016bed
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestService.java
  - id: openwiki-source-d2243ead1741cd3b21373c6d
    resource: repo://src/main/java/org/bartram/myfeeder/service/LearnedLimit.java
  - id: openwiki-source-05d63adb5c2076447b1a2ab6
    resource: repo://src/main/java/org/bartram/myfeeder/service/TierThresholds.java
  - id: openwiki-source-8122e6795ddabaf3e36c6167
    resource: repo://src/main/resources/db/migration/V6__interest_scoring.sql
  - id: openwiki-source-1bf13317d5c3962a6e27f90d
    resource: repo://src/main/resources/db/migration/V7__engagement.sql
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

This page is the data-model and invariant reference for the interest-ranking subsystem introduced in
migrations `V6__interest_scoring.sql` (v0.2.1) and `V7__engagement.sql` (v0.3.0). It documents what each
table means, who is allowed to write it, how scores blend into the Priority sort and the "Why N?" badge,
and the learned-weight formulas that any scoring or ranking change must keep intact. The request/response
shapes, UI lifecycle, and ordering rules for engagement capture and gap-discovery suggestions live on
[Engagement and Suggestions Workflow](../workflows/engagement-and-suggestions.md); the scoring call path
(Jev dispatch, sweep, retries) lives on
[Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md). This page is the ground truth for
the schema and the math both of those workflows rely on.

## The six tables

```mermaid
erDiagram
    interest_profile ||--o{ article_score : "profile_version stamped at scoring time"
    interest_topic ||--o{ article_topic_score : "topic_version stamped at scoring time"
    article_score ||--o{ article_topic_score : "cascades on delete (re-score)"
    article_score ||--o| article_feedback : "one vote, narrowing optional"
    article_feedback ||--o{ article_feedback_topic : "narrowed picks"
    interest_topic ||--o{ article_feedback_topic : "picked topic"
    article_score ||--o{ article_engagement : "joined at query time, not FK"
    article_score ||--o| topic_suggestion_dismissal : "joined at query time, not FK"
```

*The interest-ranking schema: `interest_profile` and `interest_topic` are the rubric; `article_score`/`article_topic_score` are Jev's stored judgments; `article_feedback`/`article_feedback_topic` are thumbs votes; `article_engagement` and `topic_suggestion_dismissal` are read only by the learned CTE and the gap-discovery query, never by a foreign key from `article_score`.*

### `interest_profile` — singleton rubric text

A single row, `id = 1`, seeded by V6 (`CHECK (id = 1)` makes it always `UPDATE`-able). `profileText` is the
free-text profile judged by the Jev profile question; `version` is a plain integer column, not an
optimistic-locking field — `InterestService.updateProfile` bumps it by exactly 1 only when the trimmed text
actually changes, and an empty text clears the profile rather than deleting the row.
(repo://src/main/java/org/bartram/myfeeder/model/InterestProfile.java, repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L44-L60, repo://src/main/resources/db/migration/V6__interest_scoring.sql#L3-L9)

### `interest_topic` — the rubric's topic rows

Up to 25 rows (`InterestService.MAX_TOPICS`), each with a `name` (short display label, never sent to Jev),
a `description` (what the Noul question judges), and a `weight` in points constrained to -50..50 both by a
DB `CHECK` and by `InterestService.validate`. `version` is likewise a plain column, bumped by exactly 1 only
when the trimmed `description` changes — editing only `name` or `weight` never bumps it.
(repo://src/main/java/org/bartram/myfeeder/model/InterestTopic.java, repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L95-L113, repo://src/main/resources/db/migration/V6__interest_scoring.sql#L11-L19)

### `article_score` / `article_topic_score` — Jev's stored judgments

One `article_score` row per judged article, `status IN ('SCORED', 'FAILED', 'SKIPPED')`:

- **SCORED is write-once.** `ArticleScoreStore.writeScored` only updates a row `WHERE article_score.status = 'FAILED'` (or inserts fresh); it never overwrites an existing SCORED or SKIPPED row. `profile_version` and each child row's `topic_version` are stamped with the versions in force when the judged text was sent, so a later rubric edit cannot retroactively relabel a stored judgment.
- **FAILED counts attempts, capped at `ArticleScoreStore.MAX_ATTEMPTS` = 3.** `writeFailed` inserts attempts = 1 or increments `attempts` only while the row is still FAILED; transient failures (429, 5xx, connection errors, an open breaker, a missing key, 401/403) are classified by `ScoringFailure.isTransient` and write no row and use no attempt at all, so an outage can never burn through the 3-attempt budget.
- **SKIPPED is terminal.** Written once, for an article with no GUID or no judgeable text (`ArticleScoringService`); the insert is `ON CONFLICT DO NOTHING`, so the first writer wins and the article is never scored again.
- **Deleting an `article_score` row cascades to `article_topic_score`** (`ON DELETE CASCADE`), which is exactly what Re-score relies on: `ArticleScoreStore.deleteRescoreScope` deletes the parent row and the V6 cascade removes its topic nouls in the same statement, so a re-scored article always starts from zero judged topics.
- **Scores are discarded if the rubric changed mid-call.** `ArticleScoringService.score` snapshots the profile and topic versions *before* calling `judge()`, then re-reads them after the call returns; if either changed, it writes nothing and records no attempt, leaving the article for the sweep to re-pick against the current rubric. Renaming a topic or changing only its weight never triggers this (those edits don't bump `version`).

(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L21-L39, repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java, repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L85-L96)

### `article_feedback` / `article_feedback_topic` — thumbs votes

One vote per article (`article_feedback.article_id` is the primary key), `vote IN (-1, 1)`, with optional
narrowing: when `topics_narrowed` is true only the `article_feedback_topic` child picks count toward the
learned adjustment, and zero picks penalize nothing. `ArticleFeedbackStore.upsert` replaces any earlier vote
and its picks atomically (delete-then-reinsert the children under the parent's row lock), and `delete`
removes the vote; the V6 foreign key cascades the picks. This table is never written by the scoring or
ranking code — only `ArticleFeedbackService`/`ArticleFeedbackStore` write it, and `InterestScoreQueries`
only reads it to *derive* a learned adjustment (see below), so a topic's stored `weight` column is never
rewritten by a vote.
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L41-L55, repo://src/main/java/org/bartram/myfeeder/repository/ArticleFeedbackStore.java)

### `article_engagement` — sticky per-(article, kind) signal

One row per `(article_id, kind)` pair, `kind IN ('OPEN_ORIGINAL', 'STAR', 'BOARD', 'RAINDROP')`
(`EngagementKind`, whose declaration order is also the API/display order). `ArticleEngagementStore.record`
is `INSERT ... ON CONFLICT (article_id, kind) DO NOTHING`: the row is sticky — the first time a kind is
recorded for an article is final, and un-starring or removing from a board does not delete it (only
"Forget", `deleteAll`, removes every engagement row of an article). Each write autocommits independently
(no transaction span), so a failed engagement insert can never abort the save action that triggered it.
(repo://src/main/java/org/bartram/myfeeder/model/EngagementKind.java, repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java, repo://src/main/resources/db/migration/V7__engagement.sql#L3-L8)

### `topic_suggestion_dismissal` — one-way suggestion handling

One row per article, `reason IN ('DISMISSED', 'TOPIC_CREATED')`. `TopicSuggestionStore.handle` is
`INSERT ... ON CONFLICT (article_id) DO NOTHING`: it keeps the **first** reason forever — there is no
un-dismiss, and a later engagement on the same article never makes it eligible for suggestions again. The
table carries no reference to `interest_topic`, so deleting the topic that was created from a suggestion
never touches this row. This is the only table `TopicSuggestionStore` reads for its gap-discovery predicate;
the ranking SQL in `InterestScoreQueries` never reads it (guarded by
`V7EngagementMigrationTest.rankingSqlReadsEngagementButNotDismissals`).
(repo://src/main/resources/db/migration/V7__engagement.sql#L10-L16, repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java#L60-L71)

## Cold start

`InterestService.isColdStart()` is the single predicate for "the rubric has nothing to judge": true only
when the profile text is blank after trim **and** there are zero topic rows. It is read fresh from the
repositories (not cached), and both the scorer gate (`ArticleScoringService.score`) and the status endpoint
call this one method — neither reimplements the check.
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L119-L127, repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L46-L49)

## The blend: from stored nouls to a Priority score

`InterestScoreQueries` is the single source of truth for both the Priority sort order and the interest
badge — every query it exposes is built from the same `blendCte`/`LEARNED_CTE`, so the two can never
disagree. It only reads; it never writes a row and never calls Jev.

The raw blended score for a SCORED article is:

```
raw = ROUND(profilePoints * profile_score / profile_max_level
            + SUM(max(0, (noul - 0.5) * 2) * w), 6)
```

summed over the article's judged topics, where `hinge = max(0, (noul - 0.5) * 2)` zeroes out any topic whose
noul is at or below 0.5 (no match, no contribution) and scales a full match (noul = 1) to `w`. `w` is each
topic's **effective weight** under the learned model described next. The badge is
`LEAST(100, GREATEST(0, ROUND(raw)))`, clamped into 0..100 and `NULL` for an unscored article; the sort key
is the unclamped raw value as `float8`, with `-Infinity` for unscored rows so they always sort last.
(repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L54-L65, repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L231-L253)

### Learned-weight blend: thumbs, engagement, and the single clamp

Every topic's `weight` column is its **base weight** (-50..50, user-edited). Two signals nudge it
*at read time*, without ever rewriting the stored column:

1. **Thumbs votes** (`article_feedback`): for each topic, `learned_raw = learnRate * SUM(vote * hinge)` over
   votes on SCORED articles, honoring `topics_narrowed`/`article_feedback_topic` picks. This is capped to
   `w_thumbs = clamp(base + thumbs)`:
   `thumbs = LEAST(learnedCap, GREATEST(-learnedCap, learned_raw))`.
2. **Engagement** (`article_engagement`): `engaged` first collapses every article's engagement rows to one
   `MAX(strength)` (`OPEN_ORIGINAL` → `engagementOpenWeight`, default 0.25; `STAR`/`BOARD`/`RAINDROP` →
   `engagementSaveWeight`, default 0.5 — a save beats an open, each article counts once) and **drops any
   article that has a thumbs vote at all**, so a vote fully replaces that article's engagement contribution
   and removing the vote restores it exactly. Over SCORED articles only (no age or read window), per topic:
   `eng_raw = learnRate * SUM(strength * hinge)`, then
   `eng = GREATEST(0, LEAST(engagementCap, eng_raw))` — the zero floor means **engagement can never lower a
   weight**, and `eng_raw`/`eng` are forced to 0 whenever the topic's base weight is negative (negative-base
   topics never get an engagement boost).

The two signals are summed and clamped **once**, with a sign clamp that keeps a positive-base topic from
crossing below 0 and a negative-base topic from crossing above 0 (a zero-base topic may move either way),
all held inside -50..50:

```
w = sign_clamp(base + thumbs_raw_or_capped + eng, base)   -- applied once, to base+thumbs+engagement
```

`w_thumbs` (the thumbs-only effective weight, used for "Why N?" and the Interests dialog's
votes-only figure) is computed the same way but with `eng = 0`. Both `w` and `w_thumbs` are rounded to 6
decimals, and the breakdown fields always satisfy `baseWeight + thumbsWeight + engagementWeight = weight`,
where `thumbsWeight = w_thumbs - base` and `engagementWeight = w - w_thumbs` (both computed in SQL by
subtracting already-rounded 6-decimal values, not derived in Java).
(repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L96-L135, repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L136-L155)

```mermaid
flowchart TD
    V["article_feedback vote on SCORED article"] --> L["learned_raw = learnRate * SUM(vote * hinge)"]
    L --> LC["thumbs = clamp to +/- learnedCap"]
    E["article_engagement, dropped if article has a vote"] --> ER["eng_raw = learnRate * SUM(strength * hinge), 0 if base < 0"]
    ER --> EC["eng = GREATEST(0, LEAST(engagementCap, eng_raw))"]
    LC --> SUM["base + thumbs + eng"]
    EC --> SUM
    SUM --> CLAMP["sign clamp, then +/-50, applied once"]
    CLAMP --> W["w: the effective weight used by the blend"]
```

*Weight derivation: thumbs and engagement are each capped independently, summed with the base, then clamped exactly once into the final effective weight `w`.*

Engagement strengths and the engagement cap are configuration, validated at startup:
`myfeeder.interest.blend.engagement.{open-weight, save-weight, cap}` default to **0.25 / 0.5 / 8**.
`MyfeederProperties implements Validator` refuses to start with the fixed text `ENGAGEMENT_INVALID` unless
`cap == 0` (engagement fully disabled, whatever the weights) or `0 <= openWeight < saveWeight < 1 AND
0 < cap < learnedCap`. A cap of 0 disables engagement entirely — `eng` is always 0 regardless of the
weights — which both the blend CTE and `LearnedLimit` honor.
(repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L16-L18, repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L94-L110)

### `LearnedLimit.of` — why a weight didn't move as much as expected

`LearnedLimit` explains, for one topic's 6-decimal `TopicWeight`, which bound is currently binding. It
checks in this fixed precedence, returning the first match:

1. **`LEARNED_CAP`** — the uncapped thumbs points already reach the learned cap in either direction
   (`|learnedRaw| >= learnedCap`; exactly the cap counts as reaching it).
2. **`SIGN_CLAMP`** — `base + learned` (thumbs + engagement) would cross zero, so the effective weight is
   held at 0 (landing at exactly 0 is not itself a clamp).
3. **`WEIGHT_RANGE`** — `|base + learned|` exceeds `InterestService.MAX_WEIGHT` (50); exactly 50 does not
   count.
4. **`ENGAGEMENT_CAP`** — reported only when none of the above bind, **and** `engagementCap > 0` **and** the
   uncapped engagement points reach the engagement cap (`LearnedLimit.engagementAtCap`). A cap of 0 disables
   this check entirely, and a negative-base topic can never reach it because its `engagementRaw` is forced
   to 0 in SQL.
5. **`NONE`** — otherwise.

`engagementAtCap` is the single rule behind both this precedence step and the `engagementAtCap` flag the
learned-topics API reports, so that flag can be `true` even while a different, binding limit (e.g.
`SIGN_CLAMP`) is what `LearnedLimit.of` actually reports.
(repo://src/main/java/org/bartram/myfeeder/service/LearnedLimit.java)

## Tier thresholds

`TierThresholds(high, neutral)` classifies a 0..100 display score into three bands: at or above `high` is
high, at or above `neutral` (but below `high`) is neutral, otherwise low. The values come from
`myfeeder.interest.blend.tiers.high|neutral` (defaults 70/40) and are served on
`GET /api/interest/status` as `tiers`. The frontend reads them through a context that falls back to a
hard-coded `DEFAULT_TIERS` of 70/40 until that status call resolves, so the badge never renders with
undefined thresholds during the first load.
(repo://src/main/java/org/bartram/myfeeder/service/TierThresholds.java, repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L112-L118)

## Gap-discovery predicate (data reference)

`TopicSuggestionStore.CANDIDATES` is the SQL predicate behind the "Suggested topics" feature: an engaged
article (`article_engagement`) that is SCORED, has no vote (`article_feedback`), has no
`topic_suggestion_dismissal` row, whose latest engagement (`MAX(created_at)` across kinds, each kind keeping
its *first* occurrence) falls inside a rolling window (`TopicSuggestionService.WINDOW_DAYS` = 30), and whose
best noul over every judged topic (either weight sign, 0 when the article has no judged topics) is below the
near-miss threshold `myfeeder.interest.suggestions.near-miss` (default 0.35, validated to `0 < nearMiss <=
0.5` at startup with the fixed text `SUGGESTIONS_INVALID`). This predicate, its constant, and the schema it
reads are documented here as the data/invariant reference; the full lifecycle — ordering, caps, the
`PUT /suggestions/{articleId}/dismissal` and `POST /topics?sourceArticleId=` atomic-handling contract, and
the UI — belongs on [Engagement and Suggestions Workflow](../workflows/engagement-and-suggestions.md).
(repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java#L27-L40, repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L120-L136)

## Related pages

- [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) — the Jev dispatch, sweep, retry and eligibility-window mechanics that produce `article_score`/`article_topic_score` rows.
- [Engagement and Suggestions Workflow](../workflows/engagement-and-suggestions.md) — the capture lifecycle, post-engagement UI reaction, and the gap-discovery suggestion flow built on the tables documented here.
- [Jev / TypeSafe Integration](../integrations/jev-typesafe.md) — the Jev client, resilience configuration, and the Noul/profile question contract that produces the nouls stored in `article_topic_score`.
- [Domain Concepts](concepts.md) — the core `Article`/`Feed` model this subsystem's tables reference.
- [Architecture Overview](../architecture/overview.md) — where the interest-ranking classes sit in the overall layered architecture.
