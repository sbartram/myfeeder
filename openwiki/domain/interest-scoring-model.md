---
type: domain-model
title: Interest Scoring & Engagement Domain Model
description: The interest-ranking domain model - InterestProfile/InterestTopic rubric, raw Jev outputs, the 0-100 blend math, thumbs feedback, engagement capture/learning, gap-discovery topic suggestions, and the V6/V7 schema that backs them.
tags: [interest-scoring, engagement, jev, domain-model, schema, feedback]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-a71602e15d81cc6dfe06d6ec
    resource: repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java
  - id: openwiki-source-c78033cc351517a9d26ceaae
    resource: repo://src/main/java/org/bartram/myfeeder/model/EngagementKind.java
  - id: openwiki-source-695619f356e42ff9d2a2b193
    resource: repo://src/main/java/org/bartram/myfeeder/model/InterestBreakdown.java
  - id: openwiki-source-756b92be4ae2df3fb12665b4
    resource: repo://src/main/java/org/bartram/myfeeder/model/SuggestionDismissalReason.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
  - id: openwiki-source-386cfe9689ca6a4bcc1201ca
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java
  - id: openwiki-source-94dc2121850c84810cb8a419
    resource: repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java
  - id: openwiki-source-b73fb67f4958acd1b9891c47
    resource: repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java
  - id: openwiki-source-a2909b9983a6a7de4fc75414
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java
  - id: openwiki-source-54ee9600bde3e6d1f8016bed
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestService.java
  - id: openwiki-source-d2243ead1741cd3b21373c6d
    resource: repo://src/main/java/org/bartram/myfeeder/service/LearnedLimit.java
  - id: openwiki-source-22946ccab0653a9123a1669a
    resource: repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java
  - id: openwiki-source-ceace95a2ece4ef8bcc2b11d
    resource: repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
  - id: openwiki-source-8122e6795ddabaf3e36c6167
    resource: repo://src/main/resources/db/migration/V6__interest_scoring.sql
  - id: openwiki-source-1bf13317d5c3962a6e27f90d
    resource: repo://src/main/resources/db/migration/V7__engagement.sql
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

## Scope

This page documents the single-user "interest ranking" domain in Myfeeder: the rubric a user
writes ([`InterestProfile`](../../src/main/java/org/bartram/myfeeder/model/InterestProfile.java) and
[`InterestTopic`](../../src/main/java/org/bartram/myfeeder/model/InterestTopic.java)), the raw Jev
outputs stored per article (`article_score` / `article_topic_score`), the read-time blend that
turns those into a 0-100 badge, thumbs feedback, engagement capture and its learned adjustment,
and gap-discovery topic suggestions. The schema lives entirely in
[V6__interest_scoring.sql](../../src/main/resources/db/migration/V6__interest_scoring.sql) and
[V7__engagement.sql](../../src/main/resources/db/migration/V7__engagement.sql); V6 comment states later
phases add no further migrations, and V7 is the engagement/gap-discovery addendum. See
[Interest ranking architecture](../architecture/interest-ranking.md) for the scoring
pipeline and [Jev integration](../integrations/jev.md) for the judging client this domain's
raw outputs come from.

## Entity relationships

```mermaid
erDiagram
    INTEREST_PROFILE {
        int id PK "always 1"
        text profile_text
        int version
    }
    INTEREST_TOPIC {
        bigint id PK
        text name
        text description
        int weight "-50..+50"
        int version
    }
    ARTICLE_SCORE {
        bigint article_id PK_FK
        text status "SCORED FAILED SKIPPED"
        double profile_score
        int attempts
    }
    ARTICLE_TOPIC_SCORE {
        bigint article_id PK_FK
        bigint topic_id PK_FK
        double noul "0..1"
        int topic_version
    }
    ARTICLE_FEEDBACK {
        bigint article_id PK_FK
        smallint vote "-1 or 1"
        bool topics_narrowed
    }
    ARTICLE_FEEDBACK_TOPIC {
        bigint article_id PK_FK
        bigint topic_id PK_FK
    }
    ARTICLE_ENGAGEMENT {
        bigint article_id PK_FK
        text kind "OPEN_ORIGINAL STAR BOARD RAINDROP"
        timestamptz created_at
    }
    TOPIC_SUGGESTION_DISMISSAL {
        bigint article_id PK_FK
        text reason "DISMISSED TOPIC_CREATED"
    }
    ARTICLE ||--o| ARTICLE_SCORE : "scored"
    ARTICLE_SCORE ||--o{ ARTICLE_TOPIC_SCORE : "judged topics"
    INTEREST_TOPIC ||--o{ ARTICLE_TOPIC_SCORE : "judged against"
    ARTICLE ||--o| ARTICLE_FEEDBACK : "one vote"
    ARTICLE_FEEDBACK ||--o{ ARTICLE_FEEDBACK_TOPIC : "optional narrowing"
    INTEREST_TOPIC ||--o{ ARTICLE_FEEDBACK_TOPIC : "picked"
    ARTICLE ||--o{ ARTICLE_ENGAGEMENT : "sticky per kind"
    ARTICLE ||--o| TOPIC_SUGGESTION_DISMISSAL : "handled suggestion"
```

## Schema

### Rubric: `interest_profile` and `interest_topic`

`interest_profile` is a seeded singleton (`id = 1`, `CHECK (id = 1)`), always `UPDATE`-able; its
`version` column is bumped by [`InterestService.updateProfile`](../../src/main/java/org/bartram/myfeeder/service/InterestService.java#L44-L59)
only when the stored text actually changes, never on every save
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L1-L10,
repo://src/main/java/org/bartram/myfeeder/model/InterestProfile.java#L9-L20).

`interest_topic.weight` is an `INTEGER CHECK (weight BETWEEN -50 AND 50)`; `name` is a short
display label never sent to Jev, `description` is what the Noul question judges, and `version` is
bumped only when the trimmed `description` changes - editing `name` or `weight` alone leaves
`version` untouched
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L12-L19,
repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L100-L113). `InterestService`
enforces every rubric limit server-side, not only in the UI: profile text at most 2,000 UTF-16
code units, at most 25 topics (count-then-insert in one transaction, not serialized because this
is a single-user app), topic name at most 40 characters, description at most 500, weight an
integer in `-50..+50`, and every validation message is fixed text that never echoes the submitted
value
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L22-L30,
repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L62-L92,
repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L144-L157). Deleting a
topic cascades (via the V6 foreign keys) to its `article_topic_score` and
`article_feedback_topic` rows
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L121-L123,
repo://src/main/resources/db/migration/V6__interest_scoring.sql#L36-L41,
repo://src/main/resources/db/migration/V6__interest_scoring.sql#L53-L59).

Cold start is a single predicate used everywhere a gate needs it (the status endpoint and the
scorer gate): true only when the profile text is blank after trim **and** there are zero topics
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L130-L138).

### Raw Jev outputs: `article_score` and `article_topic_score`

`article_score` is one row per judged article with `status IN ('SCORED', 'FAILED', 'SKIPPED')`.
SCORED is write-once: it overwrites a FAILED row (keeping its `attempts`, clearing `last_error`)
but never another SCORED or SKIPPED row. FAILED accumulates `attempts` (capped by
`ArticleScoreStore.MAX_ATTEMPTS = 3`) and `last_error` (fixed text only - exception class, HTTP
status, request id, never the exception message or a response body). SKIPPED is terminal and the
first writer wins (no GUID, no text, or similar permanent reasons)
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L22-L34,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L31-L45,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L108-L176).

`article_topic_score` is a child of `article_score` (`ON DELETE CASCADE`), so deleting a score row
(the Re-score action) also removes its nouls; `noul CHECK (noul BETWEEN 0 AND 1)` is the raw Jev
judgment per topic, stamped with the `topic_version` it was judged against so a later description
edit does not retroactively relabel old judgments
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L36-L41,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L106-L137).

**Eligibility and retry.** A single `ELIGIBLE` predicate - unread and published (or fetched, when
undated) after the window cutoff (`myfeeder.interest.window-days`, default 14) - backs every
query that needs to agree on scope: the sweep, the dispatch recheck, the status counts, and
Re-score. An article needs scoring when it has no `article_score` row, or a FAILED row with fewer
than 3 attempts
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleScoreStore.java#L17-L45,
repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L62-L75). `ScoringFailure`
classifies failures: transient ones (429, 5xx, connection failures/timeouts, an open circuit
breaker, a missing API key, 401/403) write no row and consume no attempt, pausing the sweep
instead - the outage is not the article's fault; every other failure, including unknown ones, is
permanent and bounded at 3 billed attempts
(repo://src/main/java/org/bartram/myfeeder/service/ScoringFailure.java#L13-L36).

### Thumbs feedback: `article_feedback` and `article_feedback_topic`

`article_feedback` is one row per article (`PRIMARY KEY (article_id)`), `vote CHECK (vote IN (-1,
1))`, reversible by upsert or delete. `topics_narrowed` opts into a child-row-only reading: when
true, only the `article_feedback_topic` picks count, and zero child rows penalize nothing
(repo://src/main/resources/db/migration/V6__interest_scoring.sql#L44-L59). There is deliberately no
CHECK tying a picked topic to the vote's direction. `ArticleFeedbackService.vote` validates before
any write with fixed-text 400s: vote must be 1 or -1; a null `topicIds` means "not narrowed" (and
clears an earlier narrowing); a non-null list must be non-empty, at most `MAX_TOPICS` (25) entries,
and name only topics the article actually matched (duplicates are stored once)
(repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L43-L60,
repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L92-L99).

Crucially, a vote **never writes `interest_topic.weight`**. The "learned" adjustment it produces
<!-- openwiki: broken internal link [#blend-math] heading anchor "blend-math" does not exist in /openwiki/domain/interest-scoring-model.md. Fix the href or restore the target, then delete this comment. -->
is derived at query time from the stored votes (see [Blend math](#blend-math) below) and discarded
whenever Re-score deletes the article's `article_score`/`article_topic_score` rows, because the
derivation is `JOIN`ed through `article_score.status = 'SCORED'`
(repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L109-L117).
`ArticleFeedbackService` itself "reads stored scores only and never judges an article, and it
never writes a topic's weight"
(repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L17-L24).

### Engagement: `article_engagement`

`article_engagement` is one sticky row per `(article_id, kind)`, `kind CHECK (kind IN
('OPEN_ORIGINAL', 'STAR', 'BOARD', 'RAINDROP'))`, inserted with `ON CONFLICT DO NOTHING` so the
first occurrence of each kind is kept ("sticky"); `created_at` is retained so a future decay model
stays possible. A feed or article delete cascades; "Forget" explicitly deletes every engagement row
of an article
(repo://src/main/resources/db/migration/V7__engagement.sql#L1-L9,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L21-L31,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L55-L61).
`ArticleEngagementStore.recordQuietly` is the capture path used from save flows: it never throws
and opens no transaction of its own (each statement autocommits), so a failed engagement insert can
never abort the user action that triggered it
(repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L13-L17,
repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L34-L41).

### Gap discovery: `topic_suggestion_dismissal`

`topic_suggestion_dismissal` has one row per article, `reason CHECK (reason IN ('DISMISSED',
'TOPIC_CREATED'))`. It carries no topic column and no reference to `interest_topic`, so deleting a
topic never touches it. A handled suggestion stays handled permanently - there is no un-dismiss
(repo://src/main/resources/db/migration/V7__engagement.sql#L11-L16,
repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L59-L66).

## Blend math: raw Jev outputs to the 0-100 badge

`InterestScoreQueries` is the single source of truth for both the Priority sort and the interest
badge - every query is built from the same `blendCte`, so the two can never disagree, and the
class only reads (never writes, never calls Jev)
(repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L22-L37).

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
    AF[article_feedback + article_topic_score] --> L[learned: SUM(vote x hinge) per topic]
    AE[article_engagement, MAX strength per article\ndropped if article has a vote] --> EG[engaged]
    EG --> ATS2[article_topic_score, SCORED only] --> EL["eng_learned: SUM(strength x hinge) per topic"]
    L --> EFF["eff: learned_raw/learned (capped +-learnedCap)\neng_raw/eng (capped 0..engagementCap, 0 if base<0)"]
    EL --> EFF
    EFF --> EFF2["eff2: sign clamp + +-50 range\nw_thumbs = base+learned\nw = base+learned+eng"]
    EFF2 --> CONTRIB["contrib: hinge(noul) x w per article/topic"]
    CONTRIB --> BLENDED["blended: raw = ROUND(profilePoints x profile_score/max_level + SUM(points), 6)"]
    BLENDED --> BADGE["badge = LEAST(100, GREATEST(0, ROUND(raw)))"]
```

Reading the CTE chain
(repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L104-L146,
repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L231-L247):

1. **`learned`** sums `vote x GREATEST(0, (noul - 0.5) x 2)` per topic over votes on **SCORED**
   articles only, honoring `topics_narrowed` (a narrowed vote counts only its picked topics; an
   unnarrowed vote counts every judged topic).
2. **`engaged`** collapses `article_engagement` to one `MAX` strength per article *before* any
   topic join - a save beats an open for the same article, and every article counts at most once -
   and drops any article that has a thumbs vote on it (the vote replaces engagement entirely;
   removing the vote restores it). Strength is `:engagementOpenWeight` (default 0.25) for
   `OPEN_ORIGINAL`, `:engagementSaveWeight` (default 0.5) for every other kind.
3. **`eng_learned`** sums `strength x hinge(noul)` per topic over SCORED articles only, with no age
   or read-state window.
4. **`eff`** scales `learned`'s vote sum by `:learnRate` (`learned_raw`) and clamps it to
   `+/- :learnedCap` (`learned`, default cap 20); it scales the engagement sum the same way
   (`eng_raw`) and clamps it to `[0, :engagementCap]` (`eng`, default cap 8) - **both are forced to
   0 when the topic's base weight is negative**, and an engagement cap of 0 disables engagement
   learning regardless of the weights.
5. **`eff2`** applies one sign clamp inside `-50..+50`: a positive base weight never drops below 0,
   a negative base weight never rises above 0, a zero base can move either way. `w_thumbs` is
   `base + learned` (thumbs-only effective weight, exposed for the feedback UI); `w` is
   `base + learned + eng` (the weight actually used for ranking).
6. **`contrib`**/**`blended`**: `raw = ROUND(profilePoints x profile_score/profile_max_level + SUM(hinge(noul) x w), 6)`
   over SCORED rows only; the badge is `LEAST(100, GREATEST(0, ROUND(raw)))`, `NULL` for an unscored
   article (the `CASE` guard, not `GREATEST`/`LEAST`, is what keeps it `NULL` instead of 0).

`profilePoints` (default 100) scales the profile question's own contribution
(`profile_score / profile_max_level`), independent of any topic. The constants used throughout -
`learnRate`, `learnedCap`, `engagement.openWeight/saveWeight/cap`, `profilePoints`, tier thresholds
- are bound as named SQL parameters from `MyfeederProperties.Interest.Blend`
(repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L248-L262,
repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L82-L97).

### LearnedLimit precedence

`LearnedLimit` explains, for a given topic, why its effective weight change is smaller than the
nominal nudge, in this exact precedence
(repo://src/main/java/org/bartram/myfeeder/service/LearnedLimit.java#L8-L46):

1. **`LEARNED_CAP`** - the uncapped thumbs points already reach `learnedCap` in either direction
   (`|learnedRaw| >= learnedCap`; exactly the cap counts).
2. **`SIGN_CLAMP`** - `base + learned` would cross zero, so the effective weight is held at 0 (a
   sum of exactly 0 is not itself a clamp).
3. **`WEIGHT_RANGE`** - `|base + learned|` would exceed `+/-50` (exactly 50 does not count).
4. **`ENGAGEMENT_CAP`** - reported only when none of the above binds, and the uncapped engagement
   points reach `engagementCap`. A cap of 0 disables engagement and this check; a negative-base
   topic never reaches it because its `eng_raw` is forced to 0 in SQL.
5. **`NONE`** - otherwise.

This order superseded an earlier Phase-9 order and is exercised by
[`InterestLearnedGridTest`](../../src/test/java/org/bartram/myfeeder/repository/InterestLearnedGridTest.java),
which is the guarding test for the whole blend/limit interaction grid.

### Configuration validation (D-14)

All blend and engagement constants live in committed YAML
(repo://src/main/resources/application.yaml#L36-L55) and are tunable only there - there is no
runtime admin surface for them. `MyfeederProperties` is itself a Spring `Validator` bound at
startup: `Engagement.isValid` requires either `cap == 0` (engagement learning fully disabled) or
`0 <= openWeight < saveWeight < 1 and 0 < cap < learnedCap`; violating this refuses to start with
the fixed text `ENGAGEMENT_INVALID`, which never echoes a bound value. `Suggestions.isValid`
similarly requires `0 < nearMiss <= 0.5`, refusing to start with `SUGGESTIONS_INVALID` otherwise
(repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L16-L40,
repo://src/main/java/org/bartram/myfeeder/config/MyfeederProperties.java#L124-L138).

## Thumbs feedback details

A vote is a single reversible `article_feedback` row (`ArticleFeedbackService.vote`/`clear`).
Reading the "Why N?" breakdown
([`InterestBreakdown`](../../src/main/java/org/bartram/myfeeder/model/InterestBreakdown.java)), each
TOPIC row carries `baseWeight` (the topic's own stored weight), `learnedWeight` (`weight -
baseWeight`, the full applied learned part after cap/clamp/range), and that in turn splits into
`thumbsWeight` (`thumbsEffective - base`) and `engagementWeight` (`weight - thumbsEffective`), so
`baseWeight + thumbsWeight + engagementWeight == weight` exactly, holding because both parts are
computed in SQL from the same 6-decimal rounded values
(repo://src/main/java/org/bartram/myfeeder/model/InterestBreakdown.java#L18-L26,
repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L79-L95). The
learned adjustment the UI shows a user after voting is always capped at `+/-learnedCap` (default
20 points), sign-clamped at the topic's base sign, and kept within the topic's own `+/-50` weight
range - but the underlying `interest_topic.weight` column itself is never touched by a vote.

`ArticleFeedbackService.vote`/`clear` read the matched topics' weights before and after the write
in the same transaction, so the response can report each matched topic's effective-weight delta
consistently (`SIX_DECIMAL_TOLERANCE` absorbs float8 last-digit noise across the two reads)
(repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L29-L33,
repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L108-L132).

Re-scoring an article deletes its `article_score` row (cascading to `article_topic_score`); since
the learned CTEs join through `article_score.status = 'SCORED'`, any outstanding vote's
contribution to that article's topics disappears immediately, even though the `article_feedback`
row itself is untouched.

## Engagement capture and learning

Four kinds are captured: `OPEN_ORIGINAL` (opening the original link) and three "save" kinds -
`STAR`, `BOARD`, `RAINDROP` - that all carry the same, higher, strength
(repo://src/main/java/org/bartram/myfeeder/model/EngagementKind.java#L1-L6). Capture is
best-effort and quiet: `ArticleEngagementStore.recordQuietly` swallows `DataAccessException` and
logs only the kind, article id, and exception class name at WARN, never blocking the save action
that triggered it. Recording is idempotent per `(article_id, kind)` - re-opening or re-saving an
already-engaged article writes nothing new.

In the blend, engagement is deliberately weaker and more conservative than an explicit vote:

- **Collapsed to one signal per article.** `engaged` takes the `MAX` strength across all of an
  article's kinds before any topic join, so an article that is both opened and starred contributes
  once, at the save strength, not twice.
- **Overridden by any vote.** If the article has *any* `article_feedback` row (thumbs up or down),
  engagement for it is excluded entirely from `engaged` - the explicit vote always wins over the
  implicit signal, and removing the vote restores the engagement contribution on the next read
  (derived at query time, nothing is pre-computed).
- **`eng_learned` counts SCORED articles only.** An engaged article that failed scoring or was
  skipped contributes nothing, because the join requires `article_score.status = 'SCORED'`.
- **Bounded contribution.** `eng = GREATEST(0, LEAST(:engagementCap, :learnRate * SUM(strength *
  hinge(noul))))` per topic - floored at 0 (engagement can only push a topic up, never down,
  unlike a vote) and capped at `engagementCap` (default 8 points, well under the 20-point
  `learnedCap`), and forced to 0 outright for a topic with a negative base weight.

`InterestScoreQueriesEngagementTest` and `InterestScoreQueriesZeroEngagementTest` guard this
behavior end-to-end, including the `cap = 0` disable path and the vote-overrides-engagement rule;
`V7EngagementMigrationTest` guards the schema (cascades, the `CHECK` constraints, and that gap
discovery's `topic_suggestion_dismissal` is never read by the ranking SQL).

## Gap discovery: topic suggestions

`TopicSuggestionStore.CANDIDATES` is the one predicate defining a suggestion candidate
(repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java#L29-L41):

- the article has at least one `article_engagement` row, and its **latest** engagement
  (`MAX(g.created_at)`, i.e. the most recent *first*-recording-per-kind, since each kind keeps only
  its first timestamp) falls strictly after the cutoff - `WINDOW_DAYS = 30` days before "now"
  (repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L28-L30);
- the article has a **SCORED** `article_score` row;
- the article has **no** `article_feedback` row (no vote yet);
- the article has **no** `topic_suggestion_dismissal` row (not already handled);
- its best noul across every judged topic, of either weight sign, is **below** the near-miss
  threshold `:nearMiss` (default 0.35) - an article that already came close to matching an
  existing topic is not suggested as a gap.

Re-opening an already-engaged article does not refresh its window position (each kind keeps only
its *first* `created_at`), but a brand-new engagement kind on the same article (e.g. a star after
an earlier open) does bring a later timestamp into `MAX`, keeping it in the window longer.

`TopicSuggestionService.list()` orders qualifying candidates by badge ascending ("surprise" order -
lowest-scoring first), then latest engagement newest-first, then article id descending, caps the
returned list at `MAX_SUGGESTIONS = 10`, and reports the full qualifying count separately from the
truncated list; a candidate whose SCORED row vanished before the badge lookup is dropped silently,
not counted
(repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L26-L56). Because
every suggestion's best noul is below 0.5, its badge reflects the profile contribution only.
Suggestions reuse `InterestScoreQueries.displayScores` for badges and never call Jev - the entire
feature is a read over already-stored scores and engagement.

**Lifecycle.** `dismiss(articleId)` is immediate and permanent: it 404s for a missing article,
otherwise writes a `DISMISSED` row via `TopicSuggestionStore.handle`, which is idempotent
(`ON CONFLICT DO NOTHING`, first reason wins) and opens no transaction of its own
(repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L59-L66,
repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java#L60-L71). Creating a
topic from a suggestion (`InterestService.createTopic` with a non-null `sourceArticleId`) writes
the `TOPIC_CREATED` row **in the same transaction** as the new `interest_topic` row - so a 400 from
the 25-topic cap or validation prevents both writes, and a stale `sourceArticleId` inserts nothing
but never blocks the topic save. Deleting that topic later does not reopen the suggestion; the
dismissal row persists (D-14 in `SuggestionDismissalReason`: a handled suggestion stays handled)
(repo://src/main/java/org/bartram/myfeeder/service/InterestService.java#L66-L84,
repo://src/main/java/org/bartram/myfeeder/model/SuggestionDismissalReason.java#L1-L9).

`TopicSuggestionStoreTest`, `TopicSuggestionServiceTest`, and `TopicSuggestionApiIntegrationTest`
guard the candidate predicate, ordering/cap/count behavior, and the dismiss/create-topic lifecycle
respectively.

## Guarding tests at a glance

| Rule area | Guarding test |
| --- | --- |
| Blend CTE math and `LearnedLimit` precedence | [`InterestLearnedGridTest`](../../src/test/java/org/bartram/myfeeder/repository/InterestLearnedGridTest.java) |
| Engagement collapse/override/cap behavior | [`InterestScoreQueriesEngagementTest`](../../src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesEngagementTest.java) |
| Engagement cap = 0 disables learning | [`InterestScoreQueriesZeroEngagementTest`](../../src/test/java/org/bartram/myfeeder/repository/InterestScoreQueriesZeroEngagementTest.java) |
| Gap-discovery candidate predicate | [`TopicSuggestionStoreTest`](../../src/test/java/org/bartram/myfeeder/repository/TopicSuggestionStoreTest.java) |
| Suggestion ordering, cap, count, dismiss/create lifecycle | [`TopicSuggestionServiceTest`](../../src/test/java/org/bartram/myfeeder/service/TopicSuggestionServiceTest.java), [`TopicSuggestionApiIntegrationTest`](../../src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java) |
| V7 schema: cascades, CHECKs, suggestion table isolation from ranking SQL | [`V7EngagementMigrationTest`](../../src/test/java/org/bartram/myfeeder/repository/V7EngagementMigrationTest.java) |

Anyone changing a write path into `article_score`, `article_feedback`, `article_engagement`, or
`topic_suggestion_dismissal`, or changing `InterestScoreQueries`' CTE chain, should re-run the
corresponding test(s) above before merging - they are what keeps the Priority sort, the badge, the
"Why N?" breakdown, and the feedback/suggestions UIs mutually consistent.
