---
type: workflow
title: Engagement Capture, Thumbs Feedback, and Learned Weight Blending
description: How open/star/board/Raindrop actions become article_engagement rows, how thumbs votes and engagement blend into each topic's learned weight at query time, and how engaged-but-uncovered articles surface as topic suggestions.
tags: [engagement, feedback, thumbs-vote, learned-weight, interest-ranking, topic-suggestions, gap-discovery, raindrop]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-ef7629065e06131773b2ed05
    resource: repo://.claude/skills/interest-calibration/SKILL.md
  - id: openwiki-source-d56d2d8714fc1dd717c3eb7d
    resource: repo://src/main/frontend/src/hooks/engagementReaction.ts
  - id: openwiki-source-a71f0f447f6fdcad4d39e4c1
    resource: repo://src/main/frontend/src/hooks/useEngagement.ts
  - id: openwiki-source-cdc24fc3ca0c47ee6972a535
    resource: repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java
  - id: openwiki-source-8d62a855cfcce2a529d94a39
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java
  - id: openwiki-source-756b92be4ae2df3fb12665b4
    resource: repo://src/main/java/org/bartram/myfeeder/model/SuggestionDismissalReason.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
  - id: openwiki-source-94dc2121850c84810cb8a419
    resource: repo://src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java
  - id: openwiki-source-b73fb67f4958acd1b9891c47
    resource: repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java
  - id: openwiki-source-a2909b9983a6a7de4fc75414
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java
  - id: openwiki-source-6e89b5f8c328f7ec4453ba87
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleService.java
  - id: openwiki-source-56fcd3b783cc26c73155d1a6
    resource: repo://src/main/java/org/bartram/myfeeder/service/BoardService.java
  - id: openwiki-source-a6276b4192b605216ae373e2
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedbackResult.java
  - id: openwiki-source-54ee9600bde3e6d1f8016bed
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestService.java
  - id: openwiki-source-d2243ead1741cd3b21373c6d
    resource: repo://src/main/java/org/bartram/myfeeder/service/LearnedLimit.java
  - id: openwiki-source-ceace95a2ece4ef8bcc2b11d
    resource: repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

## Overview

Myfeeder treats five user actions — opening an article's original link, starring it, adding it to a
board (including Read Later), and saving it to Raindrop.io — as **engagement**: a lightweight, implicit
signal that the article mattered, recorded independently of the explicit thumbs up/down vote. Both
signals ultimately feed the same place: the learned-weight CTEs in
[`InterestScoreQueries`](../../src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java), which
every Priority sort, badge, and "Why N?" breakdown reads. See
[Interest Ranking](../domain/interest-ranking.md) and
[Interest Scoring workflow](interest-scoring.md) for the surrounding blend and
scoring pipeline; this page documents the engagement/feedback half of that model plus the gap-discovery
lifecycle it feeds.

## Recording engagement

`article_engagement` holds one sticky row per `(article_id, kind)`, written through
[`ArticleEngagementStore`](../../src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java).
`EngagementKind` is `OPEN_ORIGINAL`, `STAR`, `BOARD`, `RAINDROP` (declaration order is the API/display
order) — see [`EngagementKind`](../../src/main/java/org/bartram/myfeeder/model/EngagementKind.java#L1-L6).

Three call sites write engagement opportunistically, all through `recordQuietly`:

- **Star**: [`ArticleService.updateState`](../../src/main/java/org/bartram/myfeeder/service/ArticleService.java#L77-L94) records `STAR` only on an unstarred→starred transition (`newlyStarred`); unstarring deletes nothing.
- **Board add**: [`BoardService.addArticle`](../../src/main/java/org/bartram/myfeeder/service/BoardService.java#L64-L77) records `BOARD` *after* the save-or-already-present branch, so a re-add to a board the article is already on still credits the engagement.
- **Raindrop save**: [`RaindropService.saveToRaindrop`](../../src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L28-L53) records `RAINDROP` only once `raindropApiClient.createBookmark` has returned successfully, outside the circuit-breaker-wrapped client call — a blocked or failed save (breaker open, validation error) records nothing, and the capture step itself can't turn a successful save into a reported error.

Each of these calls [`ArticleEngagementStore.recordQuietly`](../../src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L34-L44), which wraps the insert in a try/catch: `INSERT ... ON CONFLICT (article_id, kind) DO NOTHING` autocommits as its own statement (no method in the store opens a transaction), and any `DataAccessException` is logged at WARN with only the kind, article id, and exception class name — never the message or cause. Because the insert is never inside the caller's transaction boundary, a failed engagement write can never roll back or fail the star, board-add, or Raindrop save that triggered it.

A fourth, dedicated path exists for opens: `PUT /api/articles/{id}/engagement/open` (bodyless,
idempotent) calls [`ArticleService.recordOpen`](../../src/main/java/org/bartram/myfeeder/controller/ArticleController.java#L102-L109), which goes through the strict (non-quiet) `record` method since open-tracking is the primary path, not a side effect of another save. Every "open original" entry point in the frontend (both ReadingPane buttons and the `o` keyboard shortcut) funnels through `useOpenOriginal`, which opens the tab synchronously (to preserve user-activation for the popup) and only then fires the PUT, swallowing any error with no toast — see [`useEngagement.ts`](../../src/main/frontend/src/hooks/useEngagement.ts#L20-L35). In-body article links and Copy Link never record an open.

**Forget** (`DELETE /api/articles/{id}/engagement`) calls
[`ArticleEngagementStore.deleteAll`](../../src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L55-L60), removing every engagement row for the article at once. There is no tombstone, no confirm dialog, and no undo: once forgotten, the article's engagement contribution to the learned weights disappears on the next read, and (if it is otherwise eligible) it can re-enter the gap-discovery window on a later, new-kind engagement.

```mermaid
flowchart TD
    Star["ArticleService.updateState (unstarred to starred)"] --> RQ["ArticleEngagementStore.recordQuietly"]
    Board["BoardService.addArticle (after save-or-present)"] --> RQ
    Raindrop["RaindropService.saveToRaindrop (after createBookmark)"] --> RQ
    Open["PUT .../engagement/open (useOpenOriginal)"] --> Rec["ArticleEngagementStore.record"]
    RQ --> Table["article_engagement (ON CONFLICT DO NOTHING, autocommit, WARN-only failure)"]
    Rec --> Table
    Forget["DELETE .../engagement (Forget)"] --> Del["ArticleEngagementStore.deleteAll"]
    Del --> Table
```
Caption: the three save-path call sites and the dedicated open path both funnel into `article_engagement`; Forget deletes every row for the article with no tombstone.

## Thumbs feedback

`PUT /api/articles/{id}/feedback` and `DELETE /api/articles/{id}/feedback` store or remove one
`article_feedback` row per article, handled by
[`ArticleFeedbackService`](../../src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L45-L70). A vote is `1` or `-1`; an optional `topicIds` list narrows the vote to a subset of the article's matched topics (null clears any earlier narrowing), validated before any write with fixed-text 400s that never echo the input.

The response, `FeedbackResult`, carries `{article, scored, effects[]}`
([`FeedbackResult.java`](../../src/main/java/org/bartram/myfeeder/service/FeedbackResult.java#L14-L34)):

- `article` — the article re-read with its fresh badge and breakdown after the write.
- `scored` — whether the article is SCORED; when false, the vote is stored but has no ranking effect yet.
- `effects[]` — one `TopicEffect` per matched topic, each with `before`/`after` **effective weight**, `baseWeight`, the post-write `learned` value (thumbs + engagement, capped), the split `thumbsLearned`/`engagementLearned`, the binding `LearnedLimit`, and `engagementReplaced` (true when the vote changed both the topic's capped engagement part and its uncapped thumbs part — i.e. the vote displaced that article's own engagement share on the topic, or removing the vote restored it).

Both `before` and `after` are read inside the same transaction as the write
([`applyAndReport`](../../src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L102-L127)), via `InterestScoreQueries.topicWeights`, with a `5e-7` tolerance for comparing rounded (6-decimal) `float8` sums across the two reads. **A vote never writes a topic's stored `weight` (base weight)** — the learned adjustment is derived from `article_feedback` rows on every read, never persisted — and `ArticleFeedbackService` "reads stored scores only and never judges an article": it never calls the Jev judging client.

## Learned-weight blend at query time

`InterestScoreQueries.LEARNED_CTE`
([L113-L147](../../src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L113-L147)) derives every topic's learned adjustment fresh on each read, from two independent inputs:

1. **`learned` (thumbs)** — `SUM(vote * GREATEST(0, (noul - 0.5) * 2))` per topic, over `article_feedback` rows joined to SCORED articles and the topic's `noul` match, honoring `topics_narrowed`/`article_feedback_topic` picks.
2. **`eng_learned` (engagement)** — the `engaged` CTE first collapses `article_engagement` to **one `MAX(strength)` per article**, where `strength` is `:engagementOpenWeight` for `OPEN_ORIGINAL` and `:engagementSaveWeight` for every other kind (star/board/Raindrop all count as a "save"), and **excludes any article that has a thumbs vote** — a vote fully replaces that article's engagement contribution; removing the vote restores it. `eng_learned` then sums `strength * GREATEST(0, (noul - 0.5) * 2)` per topic over SCORED articles only, with no age or read-state window.

The `eff` CTE turns both sums into points:

- `learned_raw = :learnRate * vote_sum`, clamped to `±:learnedCap` → `learned` (the thumbs term).
- `eng_raw = :learnRate * eng_sum` (zero when the topic's base weight is negative — engagement never helps a negative-weight topic), floored at 0 and capped at `:engagementCap` → `eng` (the engagement term). A cap of 0 disables engagement entirely, whatever the weights.

`eff2` applies the **sign clamp and the ±50 weight range once**, to the whole sum: `w_thumbs` clamps `base + learned` (the thumbs-only effective weight, used for before/after comparisons), and `w` clamps `base + learned + eng` (the actual served effective weight) — a positive base never crosses below 0, a negative base never crosses above 0, and a zero base free-floats within ±50. Critically, the engagement term is additive and zero-floored on top of an already-clamped thumbs term: **engagement can only raise a topic's learned contribution, never lower it below what thumbs alone would produce.**

`TopicWeight` ([L160-L166](../../src/main/java/org/bartram/myfeeder/repository/InterestScoreQueries.java#L160-L166)) exposes `base`, `learnedRaw` (uncapped thumbs), `learned` (capped thumbs + capped engagement, pre-clamp), `effective` (`w`, post-clamp), `thumbsLearned`, `engagementRaw` (uncapped engagement, 0 for a negative base), `engagementLearned` (capped), and `thumbsEffective` (`w_thumbs`).

### `LearnedLimit` precedence

[`LearnedLimit.of`](../../src/main/java/org/bartram/myfeeder/service/LearnedLimit.java#L23-L38) names *why* a topic's change is smaller than the nominal nudge, checked in this fixed order:

1. **`LEARNED_CAP`** — `|learnedRaw| >= learnedCap` (the uncapped thumbs points alone already reach the cap).
2. **`SIGN_CLAMP`** — `base + learned` crosses zero (held at 0; exactly 0 does not count as a clamp).
3. **`WEIGHT_RANGE`** — `|base + learned|` exceeds ±50 (exactly 50 does not count).
4. **`ENGAGEMENT_CAP`** — reported only when none of the above binds, and the uncapped engagement points reach `engagementCap` (via [`engagementAtCap`](../../src/main/java/org/bartram/myfeeder/service/LearnedLimit.java#L41-L46), the single rule both `of` and the learned-topics API response use); a cap of 0 disables this check, and a negative-base topic can never reach it since the SQL zeroes its `engagementRaw`.
5. **`NONE`** — otherwise.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart TD
    A["thumbs votes (article_feedback)"] --> L["learned_raw = learnRate * vote_sum"]
    L --> LC["learned: clamp to +/- learnedCap"]
    B["engagement (article_engagement, MAX strength per article, votes excluded)"] --> E["eng_raw = learnRate * eng_sum (0 if base < 0)"]
    E --> EC["eng: floor 0, cap at engagementCap"]
    LC --> Sum["base + learned (+ eng for w)"]
    EC --> Sum
    Sum --> Clamp["sign clamp, then +/-50 range, applied once"]
    Clamp --> W["effective weight w (served) and w_thumbs (thumbs-only)"]
```
Caption: thumbs and engagement are summed as separate capped terms before one sign-clamp/+-50 pass produces the served effective weight.

## Gap discovery and topic suggestions

[`TopicSuggestionStore.CANDIDATES`](../../src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java#L27-L39) finds engaged-but-uncovered articles: rows from `article_engagement` joined to a SCORED `article_score`, where

- the article has **no** `article_feedback` row (unvoted),
- the article has **no** `topic_suggestion_dismissal` row (undismissed),
- its **best** matched topic's `noul` (max over every topic row, 0 when it matched none) is **below** `near-miss` (0.35), and
- its **latest** engagement (`MAX(created_at)`, grouped) falls strictly after the cutoff — `Instant.now().minus(WINDOW_DAYS)`, `WINDOW_DAYS = 30` ([`TopicSuggestionService`](../../src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L29-L31)).

Because each engagement kind keeps only its **first** `created_at` (`ON CONFLICT DO NOTHING` in `ArticleEngagementStore.record`), re-opening an already-engaged article does not refresh its window, but adding a *new* kind (e.g. starring an article you'd already opened) does.

[`TopicSuggestionService.list()`](../../src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L39-L50) orders candidates by badge ascending ("surprise" order — the least-matched articles first), then latest engagement newest-first, then id descending, returning at most `MAX_SUGGESTIONS = 10` items alongside the full qualifying count. Badges come from `InterestScoreQueries.displayScores` on the same blend as everywhere else; a candidate whose SCORED row vanished before the badge lookup is dropped rather than shown badge-less. The service never calls Jev — it only reads stored scores.

**Lifecycle**, both writes going through `TopicSuggestionStore`, the only class that reads or writes `topic_suggestion_dismissal` (the ranking SQL never reads this table):

- **Dismiss** (`dismiss(articleId)`, 404 on a missing article) writes `SuggestionDismissalReason.DISMISSED` via `store.handle`.
- **Create topic from suggestion**: `InterestService.createTopic` with a non-null `sourceArticleId` writes `TOPIC_CREATED` via `store.handle` **inside the same `@Transactional` method as the topic insert** ([L68-L93](../../src/main/java/org/bartram/myfeeder/service/InterestService.java#L68-L93)), so the topic save and the dismissal commit or roll back together; a 400 from the 25-topic cap or validation happens before either write.
- `handle` is `INSERT ... SELECT ... ON CONFLICT (article_id) DO NOTHING`, idempotent and keeping the **first** reason; a stale/missing article id inserts nothing and never blocks the topic save.
- **There is no un-dismiss**: once handled (either reason), the suggestion never returns — not even if the topic later created from it is deleted (the dismissal row has no `topic_id` column and no FK to `interest_topic`).

```mermaid
stateDiagram-v2
    [*] --> Candidate: engaged, SCORED, best noul < 0.35, within 30d window
    Candidate --> Dismissed: Dismiss -> DISMISSED
    Candidate --> TopicCreated: Create topic (sourceArticleId) -> TOPIC_CREATED, same transaction as topic insert
    Dismissed --> [*]: no un-dismiss
    TopicCreated --> [*]: stays hidden even if the topic is later deleted
```
Caption: a gap-discovery candidate exits the list permanently through exactly one of two writes to `topic_suggestion_dismissal`.

## Post-engagement UI reaction

[`afterEngagement`](../../src/main/frontend/src/hooks/engagementReaction.ts#L52-L82) runs after every successful engagement action — open, star, board add, Read Later, Raindrop save, and Forget — and after a thumbs vote (`invalidateAfterLearnedChange` is shared with `useVoteFeedback`). It:

1. Invalidates `['interest','learned']`, `['interest','suggestions']`, and `['articles']`, and (unless the article is open on Priority) every other open `['article', id]` query — refreshing learned weights, list badges, and the Interests dialog's suggestions (so engaging with or voting on a near-miss article since the dialog last opened refetches it out of the list).
2. Refetches `['article', id]` itself with `staleTime: 0` (the client's 30s default would otherwise serve the pre-engagement article), updating the reading pane's badge and "Why N?" breakdown.
3. On the Priority route only, compares the refetched `interestScore` against the currently loaded row's score and, if they differ, patches that one row in place via `patchPriorityArticle` and sets `rankingChanged` (lighting the "Ranking changed" hint) — unless a vote on the same article is already pending, in which case the compare is skipped so the vote's own (newer) response wins.
4. Never rejects: because the triggering action already succeeded, a failed background refetch is swallowed silently.

Crucially, **`['priority']` itself is never invalidated, reset, or refetched** by this reaction. The Priority list the user is triaging never re-sorts mid-session; only the single patched row's badge changes, with the "Ranking changed" hint flagging that a full refresh would reorder things.

## Calibration constants

The engagement weights and the near-miss threshold are query-time configuration, not hinge data requiring a re-score:

- `myfeeder.interest.blend.engagement.open-weight` = `0.25`, `.save-weight` = `0.5`, `.cap` = `8` ([`application.yaml#L47-L52`](../../src/main/resources/application.yaml#L47-L52)) — these are `:engagementOpenWeight`, `:engagementSaveWeight`, and `:engagementCap` in `LEARNED_CTE`.
- `myfeeder.interest.suggestions.near-miss` = `0.35` ([`application.yaml#L56-L58`](../../src/main/resources/application.yaml#L56-L58)) — the gap-discovery threshold used by `TopicSuggestionStore.CANDIDATES`.

Both are read by `MyfeederProperties` and applied at query time by the SQL above, so changing either needs no re-scoring pass — only a fresh read picks up the new weighting. **These values must never be tuned via Helm `--set` or environment overrides (D-14): tuning happens only through committed YAML** (main `application.yaml`, mirrored into `src/test/resources/application-dev.yaml` where the calibrated value differs from the test fixtures). For the tuning procedure itself (the read-only replay script, the drift guard, and where approved values get committed), see the `interest-calibration` skill (`.claude/skills/interest-calibration/SKILL.md`) rather than duplicating it here.

## Related pages

- [Interest Ranking](../domain/interest-ranking.md) — the full blend model and schema this page's CTEs belong to.
- [Interest Scoring workflow](interest-scoring.md) — how articles get SCORED in the first place.
- [Raindrop integration](../integrations/raindrop.md) — the bookmark API this page's engagement capture sits on top of.
- [Architecture overview](../architecture/overview.md) — where these services and stores sit in the package layout.
- [Testing guide](../testing/guide.md) — test conventions, including the calibration replay's drift guard.
