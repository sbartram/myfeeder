---
type: workflow
title: Interest Ranking & Engagement Lifecycle
description: End-to-end walkthrough of interest ranking - ingest hand-off, Jev judging, raw-score storage, query-time blend into the Priority view, thumbs feedback, engagement capture, engagement-driven learning, and gap-discovery topic suggestions.
tags: [interest-scoring, jev, priority, engagement, feedback, gap-discovery, workflow]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-5a4b8a5a0a0ff7abed2ae511
    resource: repo://src/main/frontend/src/components/InterestsDialog.tsx
  - id: openwiki-source-b851d2e2d6e546d3a8b83692
    resource: repo://src/main/frontend/src/components/PriorityBanner.tsx
  - id: openwiki-source-d56d2d8714fc1dd717c3eb7d
    resource: repo://src/main/frontend/src/hooks/engagementReaction.ts
  - id: openwiki-source-a71f0f447f6fdcad4d39e4c1
    resource: repo://src/main/frontend/src/hooks/useEngagement.ts
  - id: openwiki-source-dff2d10e92f2b5124ace0f9e
    resource: repo://src/main/frontend/src/hooks/usePriorityArticles.ts
  - id: openwiki-source-1c0df796e245c3f4fbe3117c
    resource: repo://src/main/frontend/src/utils/feedback.ts
  - id: openwiki-source-8981c71714735d00f2c6d6eb
    resource: repo://src/main/java/org/bartram/myfeeder/controller/InterestRescoreController.java
  - id: openwiki-source-e8441d910270910ebcaa60e2
    resource: repo://src/main/java/org/bartram/myfeeder/controller/PriorityPage.java
  - id: openwiki-source-8d62a855cfcce2a529d94a39
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
  - id: openwiki-source-a2909b9983a6a7de4fc75414
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java
  - id: openwiki-source-2a86193d3842f7c072ad71de
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java
  - id: openwiki-source-6e89b5f8c328f7ec4453ba87
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleService.java
  - id: openwiki-source-56fcd3b783cc26c73155d1a6
    resource: repo://src/main/java/org/bartram/myfeeder/service/BoardService.java
  - id: openwiki-source-a6276b4192b605216ae373e2
    resource: repo://src/main/java/org/bartram/myfeeder/service/FeedbackResult.java
  - id: openwiki-source-19991d9a978d3abdb7dcfa61
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java
  - id: openwiki-source-de3e8d1e24d1b39e66e69043
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java
  - id: openwiki-source-deb596a17c9668be4b3a78b3
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java
  - id: openwiki-source-68fdb9ba0da0499e97357318
    resource: repo://src/main/java/org/bartram/myfeeder/service/PriorityService.java
  - id: openwiki-source-ceace95a2ece4ef8bcc2b11d
    resource: repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

## Scope

This page walks the full loop that a change to interest ranking must keep consistent, end to end:
an article is ingested, judged by Jev, its raw outputs are stored, the Priority view and article
badges blend those outputs at read time, the user reacts with a thumbs vote or an engagement
action, that reaction feeds back into the blend, and unmatched-but-engaged articles surface as
topic suggestions. It is a process view: the scoring math (hinge transform, learned-weight
formulas, caps, schema) is owned by
[Interest Scoring Model](../domain/interest-scoring-model.md), and the runtime/queue/resilience
detail (scoring executor, circuit breaker, sweep) is owned by
[Interest Ranking Architecture](../architecture/interest-ranking.md). This page cross-links
both rather than repeating them, and instead focuses on the ordering, triggers and contracts that
tie ingest, Priority, feedback and suggestions into one lifecycle. See
[Feed Lifecycle](feed-lifecycle.md) for how `ArticlesIngestedEvent` itself is
produced, and [Jev Integration](../integrations/jev.md) for the judging client.

## Stage 1: ingest hand-off to the scoring queue

When a poll commits new articles it publishes `ArticlesIngestedEvent`. `InterestScoringListener`
is a `@TransactionalEventListener` bound to `AFTER_COMMIT` with `fallbackExecution = true`, so it
also runs when the publishing code has no transaction of its own
([repo://src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java#L26-L35](../../src/main/java/org/bartram/myfeeder/service/InterestScoringListener.java#L26-L35)).
It runs inline on the single polling thread, so it does only one thing - check that Jev is
configured and hand the ids to `ScoringQueue.submitIngested` - and it never lets an exception
escape, because that would corrupt the poll's own error bookkeeping. The actual Jev call always
happens later, asynchronously, on the dedicated scoring executor described in the architecture
page.

## Stage 2: `ArticleScoringService.score` - one Jev judgment per article

`ArticleScoringService.score(articleId)` is the single place an article gets judged, whether it
was enqueued by the ingest listener or picked up by the periodic backfill sweep
([repo://src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L44-L106](../../src/main/java/org/bartram/myfeeder/service/ArticleScoringService.java#L44-L106)).
Its gate and write rules:

- **Eligibility gate.** It returns immediately, with no row written, when Jev isn't configured,
  interest is cold-start, the article isn't an eligible unscored candidate inside the window, has
  no GUID (`SKIPPED: no guid`), or has no judgeable text (`SKIPPED: no text`).
- **Snapshot before the call.** The profile and topic list are read once, *before* `jev.judge(...)`
  is invoked, and the resulting `Question` map is what gets sent and what gets stored against.
- **Jev call, no retry of its own.** Only the client's own retry/circuit-breaker behavior applies;
  a transient failure leaves no row (so the next sweep pass retries), a non-transient failure
  writes a `FAILED` row with a description.
- **Mid-call rubric-change discard.** Because a judgment can take on the order of 90 seconds with
  retries, the service re-reads the profile version and every topic's version *after* the call
  returns and compares them to the pre-call snapshot (`sameRubric`). If the profile or any judged
  topic's version changed while the call was in flight - most notably because a user triggered
  Re-score or edited a topic's judged description - the result is **discarded**: no row is written,
  and the sweep re-picks the article against the *current* rubric on its next pass. This exists
  specifically so a write-once `SCORED` row can never pin a judgment made against a rubric the user
  has since replaced.
- **Schema validation as a failed attempt.** An answer the schema would reject (`isValid` fails -
  out-of-range Noul, non-finite confidence, etc.) is recorded as `FAILED: invalid answer`, not
  silently retried forever, because the call was already billed.
- **Write-once storage.** A valid judgment is written once via `ArticleScoreStore#writeScored`,
  profile columns left `NULL` when no profile question was sent for this rubric.

## Stage 3: raw storage and the query-time blend

`writeScored` persists the profile `Score` into `article_score` and one `Noul` per topic into
`article_topic_score`, exactly as Jev returned them (never clamped or rounded). Nothing about topic
weight, thumbs votes or engagement is baked into those rows at write time. Every read that needs a
rank or a badge - the Priority list, an article's badge, the "Why N?" breakdown, and a topic
suggestion's badge - goes through the same `InterestScoreQueries` blend over those raw rows plus
the *current* topic weights, `article_feedback` votes and `article_engagement` rows. That means
editing a topic's weight, casting or retracting a thumbs vote, or engaging with an article all
change the served rank and badge immediately, with no re-scoring. The blend formulas themselves
(hinge transform, `learned`/`eng_learned`/`eff`/`eff2`, the 0-100 badge) are detailed in
<!-- openwiki: broken internal link [../domain/interest-scoring-model.md#the-blend-cte-chain] heading anchor "the-blend-cte-chain" does not exist in "../domain/interest-scoring-model.md". Fix the href or restore the target, then delete this comment. -->
[Interest Scoring Model](../domain/interest-scoring-model.md#the-blend-cte-chain); this page
only establishes where the blend sits in the lifecycle.

### Ingest-to-Priority sequence

```mermaid
sequenceDiagram
    participant Poll as Feed poll (AFTER_COMMIT)
    participant Listener as InterestScoringListener
    participant Queue as ScoringQueue / executor
    participant Scorer as ArticleScoringService
    participant Jev as Jev (TypeSafeClient)
    participant Store as article_score / article_topic_score
    participant Blend as InterestScoreQueries blend
    participant UI as Priority view / badges

    Poll->>Listener: ArticlesIngestedEvent
    Listener->>Queue: submitIngested(ids)
    Queue->>Scorer: score(articleId)
    Scorer->>Scorer: snapshot profile + topics
    Scorer->>Jev: judge(state, questions)
    Jev-->>Scorer: JevJudgment
    alt rubric changed mid-call
        Scorer->>Scorer: discard, leave for next sweep
    else valid judgment
        Scorer->>Store: writeScored (write-once)
    end
    UI->>Blend: read (sort / badge / breakdown)
    Store-->>Blend: raw Score + Noul rows
    Blend-->>UI: blended rank + 0-100 badge
```

## The Priority view contract

`GET /api/articles/priority` is consumed by `usePriorityArticles` behind the `/priority` route. Its
contract has several parts that must stay consistent together:

- **Unread, ranked by blend then date.** The endpoint returns unread articles ranked by the
  blended interest score, then unscored articles by date
  ([repo://src/main/java/org/bartram/myfeeder/controller/ArticleController.java#L51-L57](../../src/main/java/org/bartram/myfeeder/controller/ArticleController.java#L51-L57)).
- **Keyset pagination over an opaque served cursor.** `PriorityService.page` serves the first page
  via `priorityFirstPage` or, given a cursor, `priorityPageAfter`
  ([repo://src/main/java/org/bartram/myfeeder/service/PriorityService.java#L19-L33](../../src/main/java/org/bartram/myfeeder/service/PriorityService.java#L19-L33)).
  The cursor is not the next article's id; it is `PriorityPage`'s base64url encoding of the *last
  served row's* sort tuple `(sort_score, sort_date, id)` as `<score>|<epochMicros>|<id>`
  ([repo://src/main/java/org/bartram/myfeeder/controller/PriorityPage.java#L17-L46](../../src/main/java/org/bartram/myfeeder/controller/PriorityPage.java#L17-L46)).
  Continuing a page therefore compares against the *values the client already saw*, not the cursor
  article's live (possibly since-changed) score. A cursor that cannot be decoded, or whose article
  no longer exists, is a 404 (not 400): the client treats that as "restart from page 1" rather than
  a generic bad request
  ([repo://src/main/java/org/bartram/myfeeder/service/PriorityService.java#L21-L31](../../src/main/java/org/bartram/myfeeder/service/PriorityService.java#L21-L31),
  [repo://src/main/java/org/bartram/myfeeder/controller/PriorityPage.java#L48-L60](../../src/main/java/org/bartram/myfeeder/controller/PriorityPage.java#L48-L60)).
- **Frozen order while triaging.** `usePriorityArticles` uses `staleTime: Infinity` and disables
  focus/reconnect refetch, and its query key `['priority']` sits outside the `['articles']` prefix
  specifically so that no engagement reaction, vote, or mark-read invalidation ever touches it
  ([repo://src/main/frontend/src/hooks/usePriorityArticles.ts#L9-L45](../../src/main/frontend/src/hooks/usePriorityArticles.ts#L9-L45)).
  A loaded page is only ever *patched* in place (`patchPriorityArticle`, keeping each row's index
  and only overwriting the fields in the patch), never invalidated or reset, because any refetch of
  an infinite query would reload every loaded page and re-rank the list out from under the user
  mid-triage. The only thing that re-sorts the list is the explicit `refreshPriority`, which resets
  the query to page 1, scrolls to top, and clears the "Ranking changed" hint
  ([repo://src/main/frontend/src/hooks/usePriorityArticles.ts#L70-L112](../../src/main/frontend/src/hooks/usePriorityArticles.ts#L70-L112)).
- **Status banner.** `PriorityBanner` reads `InterestStatusService`'s status (configured, breaker
  state, cold start, count of eligible-unscored articles) and shows at most one line, first match
  wins: not configured, cold start (with a "Set up interests" action), scoring paused (breaker
  open/half-open), or "N waiting to be scored"; it shows nothing once none of those apply
  ([repo://src/main/frontend/src/components/PriorityBanner.tsx#L13-L60](../../src/main/frontend/src/components/PriorityBanner.tsx#L13-L60),
  [repo://src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L16-L31](../../src/main/java/org/bartram/myfeeder/service/InterestStatusService.java#L16-L31)).
- **"Ranking changed" hint.** Because the loaded list is frozen, a row's *displayed* score can
  drift from its *current* blended score after a vote or engagement elsewhere. `afterEngagement`
  (see below) refetches the article by id and, only on `/priority`, compares the refetched score to
  the loaded row's; a difference patches that one row in place and sets the "Ranking changed" flag
  that the UI surfaces as a hint to refresh
  ([repo://src/main/frontend/src/hooks/engagementReaction.ts#L39-L79](../../src/main/frontend/src/hooks/engagementReaction.ts#L39-L79)).

## Manual Re-score

`POST /api/interest/rescore` with `{"confirm": true}` deletes every score row in the **Re-score
scope** - in-window unread articles with a `SCORED` or `FAILED` row, including exhausted `FAILED`
rows, but never `SKIPPED` rows - and returns how many rows it reset
([repo://src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java#L27-L41](../../src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java#L27-L41)).
`GET /api/interest/rescore` returns the same scope's count without deleting anything, so the UI can
show a confirmation ("this will reset N articles") before the user commits
([repo://src/main/java/org/bartram/myfeeder/controller/InterestRescoreController.java#L19-L30](../../src/main/java/org/bartram/myfeeder/controller/InterestRescoreController.java#L19-L30)).
The POST is JSON-only (`consumes = APPLICATION_JSON_VALUE`), so a cross-site "simple" request (no
body, form, or text content type) is refused with 415 before anything is reset, and a body with
`confirm: false` (or missing) is rejected with a 400 before the scope is even queried. When nothing
could re-score the deleted rows - no TypeSafe key configured, or the interest rubric is still
cold-start (no profile text and no topics) - the service refuses with a fixed-text
`IllegalStateException`, surfaced as **409** by the global exception handler
([repo://src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java#L33-L40](../../src/main/java/org/bartram/myfeeder/service/InterestRescoreService.java#L33-L40)).
Re-score itself does not force an immediate re-judge: deleting the row only removes it from the
Re-score scope and the eligibility gate's "already scored" check, so the ordinary backfill sweep
picks the article back up and scores it against the current rubric.

## Thumbs feedback end to end

`PUT /api/articles/{id}/feedback` (store/replace a vote) and `DELETE /api/articles/{id}/feedback`
(clear a vote) both route through `ArticleFeedbackService`, which validates before any write with
fixed-text 400s that never echo the input: `vote` must be `1` or `-1`; `topicIds` null means "not
narrowed" (and clears any earlier narrowing), a non-null list must be non-empty, at most
`InterestService.MAX_TOPICS` entries, and name only topics the article actually matched
([repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L44-L62](../../src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L44-L62)).

`applyAndReport` reads each matched topic's weight **before** the write, runs the write, reads the
same topics' weights **after**, all inside one `@Transactional` boundary, and builds one
`FeedbackResult.TopicEffect` per matched topic
([repo://src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L102-L125](../../src/main/java/org/bartram/myfeeder/service/ArticleFeedbackService.java#L102-L125)).
Each effect carries `before`/`after` effective weight, the topic's `limit`
(`NONE`/`LEARNED_CAP`/`SIGN_CLAMP`/`WEIGHT_RANGE`/`ENGAGEMENT_CAP`), and `engagementReplaced` - true
only when the write changed *both* the topic's capped engagement part and its uncapped thumbs part,
i.e. this vote displaced (or, on removal, restored) the article's own engagement contribution to
that topic
([repo://src/main/java/org/bartram/myfeeder/service/FeedbackResult.java#L14-L34](../../src/main/java/org/bartram/myfeeder/service/FeedbackResult.java#L14-L34)).

The client (`useVoteFeedback`, `formatVoteToast`/`effectNote` in
`src/main/frontend/src/utils/feedback.ts`) never recomputes a weight; it only formats the server's
numbers, and the **toast wording rule** is a strict precedence:

1. If the topic hit a **binding limit** (`LEARNED_CAP`, `SIGN_CLAMP`, `WEIGHT_RANGE`), that limit's
   note wins and is shown (e.g. `(learned at max +12.0)`, `(can't cross 0)`,
   `(weight at max +50)`), regardless of whether engagement was also replaced.
2. Otherwise, if `engagementReplaced` is true, the note is `(replaces engagement)` for a vote or
   `(engagement restored)` for a removal. `ENGAGEMENT_CAP` alone is never worded and never makes a
   topic listed on its own.
3. Otherwise, a disliked topic (negative base weight) gets a `(now …)` note so a softening 👍 still
   reads as "buried"
   ([repo://src/main/frontend/src/utils/feedback.ts#L67-L95](../../src/main/frontend/src/utils/feedback.ts#L67-L95)).

A topic is listed in the toast at all only if its rounded change is non-zero, it hit a binding
limit, or its engagement share was replaced/restored; the engagement cap alone never earns a
listing. Up to three topics are listed, largest `|after - before|` first, then `+N more`; an
unscored article's vote reads "counts once this article is scored", and a scored article matching
no topic reads "No topics matched"
([repo://src/main/frontend/src/utils/feedback.ts#L109-L133](../../src/main/frontend/src/utils/feedback.ts#L109-L133)).

A vote's success handler then calls `invalidateAfterLearnedChange` - see the next section - and, on
`/priority`, patches only the voted row's `interestScore` and sets "Ranking changed", never
invalidating `['priority']`
([repo://src/main/frontend/src/hooks/useFeedback.ts#L59-L70](../../src/main/frontend/src/hooks/useFeedback.ts#L59-L70)).

## Engagement capture end to end

Four user actions record a sticky, idempotent engagement row through the single
`ArticleEngagementStore.recordQuietly` method, one row per `(article_id, kind)`, best-effort with no
transaction boundary of its own - a failed insert never fails the user's action, and is logged only
at WARN with the kind, article id, and the exception's simple class name (never its message)
([repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L26-L42](../../src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L26-L42)):

| Action | Call site | Kind |
|---|---|---|
| Open Original (both ReadingPane buttons and the `o` shortcut) | `useOpenOriginal` → `articlesApi.recordOpen` | `OPEN_ORIGINAL` |
| Star (unstarred → starred only; unstarring deletes nothing) | `ArticleService.updateState` | `STAR` |
| Board add (any board, Read Later, the `b` key) | `BoardService.addArticle` | `BOARD` |
| Raindrop save | `RaindropService` | `RAINDROP` |

([repo://src/main/frontend/src/hooks/useEngagement.ts#L20-L33](../../src/main/frontend/src/hooks/useEngagement.ts#L20-L33),
repo://src/main/java/org/bartram/myfeeder/service/ArticleService.java#L87-L94,
repo://src/main/java/org/bartram/myfeeder/service/BoardService.java#L67-L77,
repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java#L50-L53)

**Forget** (`useForgetEngagement` → `DELETE` on the engagement endpoint) removes every engagement
row for the article at once via `ArticleEngagementStore.deleteAll`, with no confirm dialog, no
undo, and no success toast; a failure falls through to the global error toast and runs no reaction
([repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L55-L63](../../src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java#L55-L63),
[repo://src/main/frontend/src/hooks/useEngagement.ts#L36-L57](../../src/main/frontend/src/hooks/useEngagement.ts#L36-L57)).

Every successful engagement action, and `useForgetEngagement`, calls `afterEngagement(qc, id,
onPriority)` exactly once, from a `void`-ed call inside the success handler (never returned from
`onSuccess`, which would otherwise keep the mutation pending until the following GET resolves):

```mermaid
stateDiagram-v2
    [*] --> ActionSucceeded: open / star / board-add / Raindrop-save / Forget
    ActionSucceeded --> Invalidate: invalidateAfterLearnedChange(qc, id, onPriority)
    Invalidate --> ByIdRefetch: refetch ['article', id] (staleTime 0, retry false)
    ByIdRefetch --> CompareOnPriority: onPriority?
    CompareOnPriority --> PatchRow: score differs from loaded Priority row
    CompareOnPriority --> NoOp: score unchanged, or vote pending on same id
    PatchRow --> [*]: patchPriorityArticle + setRankingChanged(true)
    NoOp --> [*]
```

`afterEngagement`'s reaction is:

1. **`invalidateAfterLearnedChange(qc, id, onPriority)`** invalidates `['interest', 'learned']`
   (the learned-weight table), `['interest', 'suggestions']` (gap-discovery), and `['articles']`
   (list views); when the action happened off `/priority`, it also invalidates every other open
   by-id `['article', n]` query so their badges stay current. `['priority']` is never touched by
   this function
   ([repo://src/main/frontend/src/hooks/engagementReaction.ts#L17-L25](../../src/main/frontend/src/hooks/engagementReaction.ts#L17-L25)).
2. **By-id refetch.** It then runs its own `qc.query` for `['article', id]` with `staleTime: 0` and
   `retry: false` - one GET - because the 30s client default would otherwise hand back the
   pre-engagement article; this refetch is what updates the reading pane's badge and "Why N?"
   breakdown.
3. **Priority patch, not re-sort.** Only when `onPriority` is true, and only when no vote on the
   same article is still pending (a pending vote's own response is the newer source of truth), it
   compares the refetched `interestScore` to the currently loaded Priority row's score. A
   difference patches that one row in place via `patchPriorityArticle` and sets "Ranking changed"
   (`usePriorityStore.setRankingChanged(true)`). `['priority']` itself is never invalidated, reset,
   or refetched by this path, so the list being triaged never re-sorts underneath the user
   ([repo://src/main/frontend/src/hooks/engagementReaction.ts#L60-L86](../../src/main/frontend/src/hooks/engagementReaction.ts#L60-L86)).
4. **Silent failure.** A failed refetch never surfaces an error: the user's engagement action
   already succeeded, so a background refresh failing stays invisible.

## Engagement-driven learning

Since the V7 engagement schema, `InterestScoreQueries`' learned CTE chain treats engagement as a
capped, thumbs-overridable up-vote on the topics an engaged, SCORED article matched: an article's
engagement strength (a save outranking an open) feeds `eng_learned` per topic, scaled and capped by
`engagementCap` separately from the uncapped thumbs contribution, and excluded entirely once that
article also carries a thumbs vote (the vote replaces the engagement signal for that article). The
exact formulas are owned by
[Interest Scoring Model](../domain/interest-scoring-model.md); the operational fact this page
establishes is that engagement capture (above) and thumbs feedback (above) both write into the
*same* learned model that the Priority blend and badges read, through the shared invalidation set
`invalidateAfterLearnedChange`.

## Gap-discovery topic suggestions

`GET /api/interest/suggestions` lists **engaged, scored articles that no current topic covers**:
`TopicSuggestionService.list` takes `TopicSuggestionStore`'s candidates (engaged within
`WINDOW_DAYS` = 30 days, below the configured near-miss noul threshold) and attaches each one's
display badge from the unchanged blend; because every candidate's best noul is below 0.5, that
badge is the profile part only. Results are ordered badge ascending ("surprise" first), then latest
engagement newest-first, then id descending; at most `MAX_SUGGESTIONS` = 10 are returned as `items`,
with `total` counting every qualifying article
([repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L26-L55](../../src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L26-L55)).

In the Interests dialog, the **"Suggested topics"** section renders below Topics and above the
Re-score footer, and renders nothing at all - not even its heading - while the list is empty,
loading, or failed; its heading shows the capped-vs-total count only when the server actually
capped the list (e.g. "Suggested topics (10 of 23)")
([repo://src/main/frontend/src/components/InterestsDialog.tsx#L604-L643](../../src/main/frontend/src/components/InterestsDialog.tsx#L604-L643)).
Each row shows the badge, the title, and the feed name only - never the engagement kind or date -
and offers two actions:

- **Create topic from suggestion** adds a prefilled, *unsaved* topic draft (`weight: 20`,
  `description` = the suggestion's title, `sourceArticleId` = the suggestion's article id) as the
  last row of the already-open Topics list; it saves nothing by itself. While the draft is unsaved
  the suggestion row shows "Draft added" with no actions, so the same suggestion can't be drafted
  twice; saving the draft hides the row immediately (before the next suggestions refetch lands),
  and discarding the unsaved draft makes the suggestion active again. At 25 topics (the maximum)
  "Create topic" is disabled with an at-max tooltip, but Dismiss keeps working
  ([repo://src/main/frontend/src/components/InterestsDialog.tsx#L592-L598](../../src/main/frontend/src/components/InterestsDialog.tsx#L592-L598),
  [repo://src/main/frontend/src/components/InterestsDialog.tsx#L648-L693](../../src/main/frontend/src/components/InterestsDialog.tsx#L648-L693)).
- **Dismiss** is one click, with no confirmation and no undo, and is **permanent**:
  `TopicSuggestionService.dismiss` records a `TOPIC_SUGGESTION_DISMISSAL` row with reason
  `DISMISSED`; a repeated dismiss of the same article is a no-op that keeps the first reason, and
  there is no un-dismiss endpoint
  ([repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L57-L66](../../src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java#L57-L66)).
  Saving a draft created from a suggestion marks that suggestion's article handled server-side too
  (a `TOPIC_CREATED`-style dismissal), so it does not reappear after the dialog refetches.

Both the suggestions query and every by-id article query are part of the shared engagement/vote
invalidation set (`invalidateAfterLearnedChange`), so an article engaged with, or voted on, after
the dialog last opened is reflected the next time suggestions refetch: a vote can remove an article
from the list (it's no longer uncovered), and a first engagement of a new kind can add one (a
repeat engagement of an already-recorded kind keeps its original timestamp and does not re-qualify
the article).

## Summary of invalidation / consistency rules

- `['priority']` is **only ever patched**, never invalidated, reset, or refetched by a vote or an
  engagement reaction; only the explicit Priority refresh re-sorts it.
- Every vote and every engagement reaction shares one refresh set
  (`invalidateAfterLearnedChange`): learned weights, suggestions, and list views, plus (off
  Priority) every other open by-id article.
- The article the user just acted on is always refreshed by its own caller - a fresh by-id GET for
  engagement, the mutation's own response for a vote - never by the shared invalidation alone.
- A Jev judgment is only ever written against the rubric that was in effect when the call was
  *sent*; a rubric change observed after the call returns discards the result rather than writing
  it, so Re-score and topic/profile edits can never race a write.
