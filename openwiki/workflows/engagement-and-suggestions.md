---
type: workflow
title: Engagement Capture and Topic Suggestion Workflow
description: How opens, stars, board adds and Raindrop saves are captured as sticky engagement signals outside any transaction boundary, how the frontend reacts after each one, and the full gap-discovery lifecycle of topic suggestions from candidacy through dismissal or topic creation.
tags: [engagement, gap-discovery, topic-suggestions, interest-ranking, raindrop, frontend-reaction, transactions]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-5a4b8a5a0a0ff7abed2ae511
    resource: repo://src/main/frontend/src/components/InterestsDialog.tsx
  - id: openwiki-source-36fc97f388235c853a708a4f
    resource: repo://src/main/frontend/src/components/ScoreRow.tsx
  - id: openwiki-source-d56d2d8714fc1dd717c3eb7d
    resource: repo://src/main/frontend/src/hooks/engagementReaction.ts
  - id: openwiki-source-a71f0f447f6fdcad4d39e4c1
    resource: repo://src/main/frontend/src/hooks/useEngagement.ts
  - id: openwiki-source-2b59042c287fbfa60bd5ed68
    resource: repo://src/main/frontend/src/hooks/useInterest.ts
  - id: openwiki-source-8d62a855cfcce2a529d94a39
    resource: repo://src/main/java/org/bartram/myfeeder/integration/RaindropService.java
  - id: openwiki-source-8c225e8495f0b2dcc9d139b4
    resource: repo://src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java
  - id: openwiki-source-b73fb67f4958acd1b9891c47
    resource: repo://src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java
  - id: openwiki-source-6e89b5f8c328f7ec4453ba87
    resource: repo://src/main/java/org/bartram/myfeeder/service/ArticleService.java
  - id: openwiki-source-56fcd3b783cc26c73155d1a6
    resource: repo://src/main/java/org/bartram/myfeeder/service/BoardService.java
  - id: openwiki-source-54ee9600bde3e6d1f8016bed
    resource: repo://src/main/java/org/bartram/myfeeder/service/InterestService.java
  - id: openwiki-source-ceace95a2ece4ef8bcc2b11d
    resource: repo://src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java
  - id: openwiki-source-1bf13317d5c3962a6e27f90d
    resource: repo://src/main/resources/db/migration/V7__engagement.sql
  - id: openwiki-source-a57d7e53cd49fac081e44335
    resource: repo://src/test/java/org/bartram/myfeeder/controller/TopicSuggestionApiIntegrationTest.java
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Engagement Capture and Topic Suggestion Workflow

This page covers two cooperating subsystems shipped in v0.3.0: **engagement capture** (recording
that a user opened, starred, boarded or Raindrop-saved an article) and **gap discovery**
(surfacing engaged-but-unmatched articles as topic suggestions, and the Dismiss/Create-topic
lifecycle that retires them). Both read and write the same `article_engagement` table; gap
discovery additionally owns `topic_suggestion_dismissal`. See
[Interest Ranking](../domain/interest-ranking.md) for how engagement feeds the learned-weight
model and [Interest Scoring Pipeline](interest-scoring-pipeline.md) for how an article becomes
SCORED in the first place.

## The four engagement triggers

Every trigger writes through `ArticleEngagementStore`, and every write-site is intentionally kept
**outside any transaction boundary**: a failed engagement insert must never abort the user action
that triggered it.

| Kind | Where it's recorded | Rule |
|---|---|---|
| `OPEN_ORIGINAL` | `useOpenOriginal` (`hooks/useEngagement.ts`): fire-and-forget `PUT /api/articles/{id}/engagement/open` sent after `window.open` | Every entry point (both ReadingPane buttons and the `o` key) goes through this one hook; in-body links and Copy Link never record |
| `STAR` | `ArticleService.updateState`, only on an unstarred→starred transition | Unstarring deletes nothing |
| `BOARD` | `BoardService.addArticle`, after the save-or-already-present branch | A re-add to a board the article is already on still credits the engagement |
| `RAINDROP` | `RaindropService.saveToRaindrop`, immediately after `createBookmark` returns | Recorded outside the Resilience4j breaker bean; a failed or blocked save (not configured, disabled, no collection, API failure) records nothing because the capture call sits after the only point that can throw |

(`src/main/java/org/bartram/myfeeder/service/ArticleService.java`,
`src/main/java/org/bartram/myfeeder/service/BoardService.java`,
`src/main/java/org/bartram/myfeeder/integration/RaindropService.java`,
`src/main/frontend/src/hooks/useEngagement.ts`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Frontend hook
    participant Svc as "ArticleService / BoardService / RaindropService"
    participant Store as ArticleEngagementStore

    User->>UI: open / star / board add / Raindrop save
    UI->>Svc: the user's action (PUT open, updateState, addArticle, saveToRaindrop)
    Svc->>Svc: perform the save (may throw before this point)
    Svc->>Store: recordQuietly(articleId, kind)
    Store->>Store: INSERT ... ON CONFLICT DO NOTHING (autocommit, no transaction)
    alt insert fails
        Store-->>Svc: swallowed, logged at WARN
    end
    Svc-->>UI: action result (unaffected by the engagement write)
```
*Every capture call sits after the point where the triggering action could fail, and never opens or joins a transaction.*

### `ArticleEngagementStore.recordQuietly` (D-07)

`ArticleEngagementStore` writes only `article_engagement`: one sticky row per `(article_id, kind)`
via `INSERT ... ON CONFLICT (article_id, kind) DO NOTHING`. No method opens a transaction on
purpose — each statement autocommits on its own. `recordQuietly` wraps `record` in a
`try/catch (DataAccessException)` and on failure logs a WARN with the kind, article id and the
exception's simple class name only (never its message or cause), so a database hiccup while
recording engagement can never fail the star, board add or Raindrop save that triggered it.
`kinds(articleId)` returns the recorded kinds in enum declaration order
(`OPEN_ORIGINAL, STAR, BOARD, RAINDROP`), which is also the API and display order.
(`src/main/java/org/bartram/myfeeder/repository/ArticleEngagementStore.java`,
`src/main/java/org/bartram/myfeeder/model/EngagementKind.java`)

## Stickiness and Forget

Engagement rows are sticky by design:

- **Unstarring, removing an article from a board, or deleting a board** keep the engagement row —
  only the action is undone, not the signal that it once happened.
- **Deleting the article or its feed cascades** the engagement row (`article_engagement.article_id`
  references `article(id) ON DELETE CASCADE`, from `V7__engagement.sql`).
- **Forget** is the one deliberate removal path: `DELETE /api/articles/{id}/engagement`
  (`ArticleService.forgetEngagement`) calls `ArticleEngagementStore.deleteAll`, which removes every
  engagement row for the article at once. It returns 204 with no tombstone — once forgotten, the
  article's first-engagement clock is gone, not reset.

In the UI, Forget is reached from the reading pane's `ScoreRow`: when the article is scored or has
any recorded engagement, the row shows `Engaged: <kinds> · Forget` (kinds rendered with
`ENGAGEMENT_LABEL`, e.g. "opened", "starred", "on a board", "saved to Raindrop"), and the Forget
button fires `useForgetEngagement()` with no confirm dialog, no undo and no success toast.
(`src/main/frontend/src/components/ScoreRow.tsx`,
`src/main/frontend/src/hooks/useEngagement.ts`)

## The frontend post-engagement reaction

`afterEngagement(qc, id, onPriority)` in `hooks/engagementReaction.ts` is the single reaction run
after every successful engagement action — open, star, board add (including Read Later and the
`b` key), Raindrop save, and Forget:

1. **Invalidates** the shared refresh set via `invalidateAfterLearnedChange`: `['interest',
   'learned']`, `['interest', 'suggestions']` and `['articles']`; off the Priority route, it also
   invalidates every other currently-open by-id `['article', n]` query (`n !== id`). It never
   touches `['article', n, 'extracted']` — the extracted-content (reader view) query is left alone.
2. **Refetches** `['article', id]` directly with `staleTime: 0` and `retry: false`, so the reading
   pane's badge and "Why N?" breakdown reflect the engagement immediately rather than waiting out
   the client's normal 30s staleness window.
3. **On Priority only**, compares the refetched `interestScore` against the loaded row's score. If
   they differ, it patches that one row in place through `patchPriorityArticle` and sets
   `rankingChanged` — it never invalidates, resets, or refetches `['priority']` itself, so the list
   being triaged never re-sorts underneath the user. If a vote mutation on the same article is
   currently pending, the compare is skipped (the vote's own response already patched the row).
4. **Never rejects**: the triggering action already succeeded, so a failed refetch is swallowed
   silently — no toast, no error state.

```mermaid
sequenceDiagram
    participant Action as "Engagement action (open/star/board/Raindrop/Forget)"
    participant React as afterEngagement
    participant QC as QueryClient
    participant API as "GET /api/articles/{id}"

    Action->>React: on success
    React->>QC: invalidate ['interest','learned'], ['interest','suggestions'], ['articles'] (+ other by-id, off Priority)
    React->>API: refetch ['article', id] (staleTime 0, retry false)
    API-->>React: fresh article
    alt onPriority and score changed and no vote pending
        React->>QC: patchPriorityArticle(id, {interestScore}); setRankingChanged(true)
    end
    Note over React: ['priority'] is never invalidated, reset or refetched here
    React-->>Action: resolves (failures swallowed, never rejects)
```
*The shared post-engagement reaction: refresh everything an action could have changed except the list the user is triaging.*

Actions that deliberately do **not** run this reaction: unstarring, removing an article from a
board, and read/unread toggles — none of these are engagement signals, so none refresh learned
weights, the article cache, or Priority.
(`src/main/frontend/src/hooks/engagementReaction.ts`, `src/main/frontend/src/hooks/useEngagement.ts`)

## Gap discovery: topic suggestions

Gap discovery surfaces engaged articles that scoring judged against every topic and still found no
match — a signal that the user's topics have a blind spot. `GET /api/interest/suggestions` serves
`{items: [{articleId, title, feedTitle, interestScore}], total}`; `PUT
/api/interest/suggestions/{articleId}/dismissal` retires one for good.

### Candidacy predicate

`TopicSuggestionStore.CANDIDATES` is the single source of truth (`TopicSuggestionService.list`
calls it with a 30-day cutoff and the configured near-miss threshold). An article qualifies when
**all** of the following hold:

- It has at least one `article_engagement` row whose kind's first recorded `created_at` (each
  `(article_id, kind)` pair keeps only its *first* timestamp, via `ON CONFLICT DO NOTHING`) falls
  within the last `TopicSuggestionService.WINDOW_DAYS` (30) days — so the candidate's window uses
  the most recent *first* engagement of any kind: re-opening an old article doesn't refresh the
  window, but engaging it with a new kind (e.g. starring an already-opened article) does.
- It has a `SCORED` row in `article_score`.
- It has **no** `article_feedback` row (an unvoted article only).
- It has **no** `topic_suggestion_dismissal` row (not already dismissed or turned into a topic).
- Its best noul — the `MAX(article_topic_score.noul)` over every topic row regardless of the
  topic's weight sign, or `0` when it matched no topic row at all — is strictly below
  `myfeeder.interest.suggestions.near-miss` (0.35 by default; `MyfeederProperties` enforces
  `0 < near-miss <= 0.5` at startup under the fixed text `SUGGESTIONS_INVALID`).

`TopicSuggestionStore` is also the only class that reads `topic_suggestion_dismissal` — the
ranking SQL in `InterestScoreQueries` never does, guarded by
`V7EngagementMigrationTest.rankingSqlReadsEngagementButNotDismissals`.

### Ordering, capping, and badges

`TopicSuggestionService.list()` takes the raw candidates, looks up each one's display badge via
`InterestScoreQueries.displayScores` (the same badge shown everywhere else, computed in a second
step after the unchanged ranking SQL), and sorts:

1. Badge **ascending** (the lowest-scoring, most "surprising" misses first),
2. then latest engagement **newest first**,
3. then article id **descending**.

The response returns the first `TopicSuggestionService.MAX_SUGGESTIONS` (10) rows as `items`, plus
every qualifying article's count as `total`. A candidate whose `SCORED` row (and hence its badge)
disappeared between the candidate query and the badge lookup is dropped silently and excluded from
`total` as well as `items`.
(`src/main/java/org/bartram/myfeeder/repository/TopicSuggestionStore.java`,
`src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java`)

### Lifecycle: Dismiss, Create topic, and `handle`

`TopicSuggestionStore.handle(articleId, reason)` is the **only** writer of
`topic_suggestion_dismissal`, and it is a single statement:

```sql
INSERT INTO topic_suggestion_dismissal (article_id, reason)
SELECT a.id, CAST(:reason AS text) FROM article a WHERE a.id = :articleId
ON CONFLICT (article_id) DO NOTHING
```

It keeps the **first** reason ever written and is otherwise a no-op on a repeat; a stale/missing
article id inserts nothing and never throws, so a stale suggestion can never block a topic save.
It opens no transaction of its own, so when called from inside another transaction it simply joins
it.

```mermaid
stateDiagram-v2
    [*] --> Candidate: engaged + SCORED, no vote, no dismissal, best noul below near-miss
    Candidate --> Dismissed: PUT /suggestions/{id}/dismissal → handle(DISMISSED)
    Candidate --> TopicCreated: POST /topics with sourceArticleId, same transaction as the topic insert → handle(TOPIC_CREATED)
    Dismissed --> Dismissed: repeat dismiss / repeat topic create keeps the first reason
    TopicCreated --> TopicCreated: deleting the created topic keeps this row
    Dismissed --> [*]: no un-dismiss; a later engagement never revives it
    TopicCreated --> [*]: no un-dismiss; a later engagement never revives it
```
*Gap-discovery lifecycle: both terminal reasons are permanent — there is no un-dismiss.*

Two ways out of the candidate pool:

- **Dismiss** (`PUT /api/interest/suggestions/{articleId}/dismissal`, bodyless, 204,
  idempotent): `TopicSuggestionService.dismiss` 404s on an unknown article id, otherwise calls
  `store.handle(articleId, SuggestionDismissalReason.DISMISSED)`. This is immediate and permanent
  — there is no un-dismiss endpoint or UI affordance.
- **Create topic from a suggestion**: the Interests dialog's "Suggested topics" row adds a
  prefilled `+20` draft (`addDraft({ description: title.trim().slice(0, 500), weight: 20,
  sourceArticleId })`) to the already-open dialog without saving anything. Saving that draft calls
  `POST /api/interest/topics` with `sourceArticleId` set. `InterestService.createTopic` is
  `@Transactional`: it validates, enforces the 25-topic cap, saves the topic, and — only when
  `sourceArticleId` is non-null — calls `suggestionStore.handle(sourceArticleId,
  SuggestionDismissalReason.TOPIC_CREATED)` **in that same transaction**. A validation failure or a
  cap rejection (400) happens before the save, so nothing is written at all; a failure in the
  dismissal insert rolls back the topic insert too (proven by
  `TopicSuggestionApiIntegrationTest.aFailedDismissalInsertRollsBackTheTopic`, which forces the
  store's `handle` to throw and asserts both the topic count and the dismissal row stay at zero). A
  stale `sourceArticleId` (the article was since deleted) still lets the topic save succeed,
  because `handle`'s `INSERT ... SELECT ... WHERE a.id = :articleId` simply matches no row.
  `PUT /topics/{id}` (editing an existing topic) ignores any `sourceArticleId` in the body — only
  the create path writes TOPIC_CREATED.
- **Deleting the topic later keeps the dismissal row** (carried over from the Phase 8 stickiness
  rule): `topic_suggestion_dismissal` has no reference to `interest_topic`, so removing the topic
  that was created from a suggestion does not un-handle the source article. Combined with "no
  un-dismiss," a handled article never returns to the suggestions list, even after a later
  engagement.

(`src/main/java/org/bartram/myfeeder/service/InterestService.java`,
`src/main/java/org/bartram/myfeeder/service/TopicSuggestionService.java`,
`src/main/java/org/bartram/myfeeder/controller/TopicSuggestionController.java`,
`src/main/resources/db/migration/V7__engagement.sql`)

### Frontend: the Interests dialog

`InterestsDialog`'s `SuggestedTopics` section sits after Topics and before the Re-score footer; it
renders nothing (not even its heading) while the suggestions list is empty, loading, or failed.
The heading reads `Suggested topics (N of M)` only when the server capped the list, otherwise
plain `Suggested topics`. Each row shows the badge, the title as plain text, the feed name, and
Create topic / Dismiss buttons — never the engagement kind or its timestamp.

- While a draft created from a suggestion is unsaved, its row shows "Draft added" with no further
  actions, so the same suggestion can't be drafted twice; saving the draft hides the row (a saved
  row keeps its `sourceArticleId` so it stays hidden until the next refetch), and discarding the
  draft makes the row active again.
- At 25 topic rows (counting unsaved drafts), Create topic is disabled with the tooltip "You have
  25 topics, the maximum."; Dismiss keeps working regardless.
- The reading pane's own "Create topic from article" draft also carries `sourceArticleId`, so
  there is exactly one draft-creation code path shared by both entry points; `TopicRow` only sends
  `sourceArticleId` on create, never on an update PUT.
- `useTopicSuggestions` uses `staleTime: 0`, so the list refetches every time the Interests dialog
  opens. It is also invalidated by `invalidateAfterLearnedChange` (so every vote and every
  engagement reaction can change it), by topic create/delete, and by Re-score and Dismiss — see
  `useInterest.test.tsx` for `topicCreateMarksSuggestionsStale`,
  `topicDeleteMarksSuggestionsStale`, and `rescoreMarksSuggestionsStale`.

(`src/main/frontend/src/components/InterestsDialog.tsx`,
`src/main/frontend/src/hooks/useInterest.ts`)

### Jev is never called

Nothing in the suggestion lifecycle — listing, dismissing, or creating a topic from a suggestion —
calls Jev. `TopicSuggestionStore` and `TopicSuggestionService` read stored scores and dismissal
rows only; `InterestService.createTopic` persists the topic text the user wrote without judging
it against anything. `TopicSuggestionApiIntegrationTest` asserts this with an `@AfterEach
neverCallsJev()` that verifies `jevApiClient.judge(...)` was never invoked, across every test in
the class including the atomic-rollback test
(`aFailedDismissalInsertRollsBackTheTopic`). See the
[Testing Guide](../testing/guide.md) for how `TopicSuggestionStoreTest`,
`TopicSuggestionServiceTest`, and `TopicSuggestionApiIntegrationTest` fit into the broader
interest-ranking/engagement test suite.

## Related pages

- [Interest Ranking](../domain/interest-ranking.md) — how engagement feeds the learned-weight
  model (`eng_learned`, open/save weights, the engagement cap) that also powers suggestion badges.
- [Interest Scoring Pipeline](interest-scoring-pipeline.md) — how an article reaches `SCORED`, the
  prerequisite for both engagement learning and suggestion candidacy.
- [Raindrop Integration](../integrations/raindrop.md) — `RaindropService.saveToRaindrop` and the
  circuit breaker the RAINDROP engagement write sits outside of.
- [Architecture Overview](../architecture/overview.md) — where these services and stores sit in
  the overall system.
- [Testing Guide](../testing/guide.md) — test patterns for engagement and gap-discovery changes.
