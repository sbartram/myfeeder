---
type: Quickstart
title: myfeeder OpenWiki Quickstart
description: Entry point for the myfeeder codebase wiki — a Spring Boot 4 / React feed reader (Feedly-style RSS/Atom/JSON Feed aggregator) with Raindrop.io export and a Jev (TypeSafe) interest-scoring/engagement-learning subsystem. Explains what the app does, how the repo is organized, and links to architecture, workflows, domain model, integrations, operations, and testing docs.
tags: [quickstart, myfeeder, spring-boot, feed-reader, interest-scoring, jev]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-d6639519234042199a7ed3b0
    resource: repo://.planning/MILESTONES.md
  - id: openwiki-source-830a4568c1108ceac90855ce
    resource: repo://.planning/PROJECT.md
  - id: openwiki-source-2a9daaac1604f238ef4c63fb
    resource: repo://build.gradle.kts
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-9f0c7cf4f85988b7eeb61cf4
    resource: repo://src/main/java/org/bartram/myfeeder/MyfeederApplication.java
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# myfeeder Quickstart

**myfeeder** is a self-hosted feed reader modeled on Feedly: it subscribes to RSS/Atom/JSON Feed sources, polls them on a schedule, stores articles in PostgreSQL, and lets a single user read, star, organize (folders/boards), and export saved articles to Raindrop.io. Since v0.2.1 it also ranks unread articles by interest: every new article is judged once by TypeSafe's **Jev** judgment model against the reader's written interest profile and weighted topic rubric, producing an explainable 0–100 score surfaced in a Priority view. Since v0.3.0 that ranking also **learns from engagement** — opening or saving an article nudges topic weights as a small, capped, thumbs-overridable implicit up-vote, computed at query time with no extra Jev calls. See `docs/initial-design.md` for the original product brief and [Interest Ranking Domain Model](domain/interest-ranking.md) / [Engagement Learning Workflow](workflows/engagement-learning.md) for the full subsystem.

- **Backend**: Spring Boot 4.0.8, Java 25, Spring Data JDBC (not JPA) + Flyway (migrations through V7), Redis cache, Resilience4j, Spring AI 2.0.1 (Anthropic chat starter present but unused by any endpoint), and `org.springaicommunity:spring-ai-starter-typesafe` 0.1.0 (Jev interest scoring — an explicit version pin since it is not in the Spring AI BOM).
- **Frontend**: React 19 + TypeScript SPA (`src/main/frontend/`), TanStack Query, Zustand, Vite; built and embedded into the Spring Boot jar's static resources.
- **Persistence**: PostgreSQL via Testcontainers (dev/test) or Docker Compose; Redis for `@Cacheable` (Raindrop collections). Jackson 3.x's **databind** package moved to `tools.jackson.databind.*` (Boot auto-configures that `ObjectMapper`), while Jackson annotations (`@JsonProperty`, etc.) stayed in `com.fasterxml.jackson.annotation.*` — see `CLAUDE.md`'s "Spring Boot 4 / Jackson 3.x Notes" section.
- **Single-user deployment**: no auth/multi-tenancy — see `docs/initial-design.md` and the "single-user deployment" note in `FeedPollingScheduler`.

## Where to start

| If you want to... | Go to |
|---|---|
| Understand the runtime shape (packages, layers, frontend build) | [Architecture Overview](architecture/overview.md) |
| Understand how feeds get polled, backoff, and retention works | [Feed Lifecycle Workflow](workflows/feed-lifecycle.md) |
| Understand the data model (Feed/Article/Folder/Board) and API rules | [Domain Concepts](domain/concepts.md) |
| Understand the interest-scoring/topic/engagement schema and invariants | [Interest Ranking Domain Model](domain/interest-ranking.md) |
| Understand the end-to-end Jev scoring pipeline (sweep, queue, eligibility, status) | [Interest Scoring Pipeline](workflows/interest-scoring.md) |
| Understand how engagement/thumbs feedback learns and nudges weights, and how topic gaps are suggested | [Engagement Learning Workflow](workflows/engagement-learning.md) |
| Understand the Jev (TypeSafe) client, its resilience layer, and failure mapping | [Jev (TypeSafe) AI Scoring Integration](integrations/jev-typesafe.md) |
| Understand the Raindrop.io export integration and its resilience pattern | [Raindrop Integration](integrations/raindrop.md) |
| Build, run, deploy, or debug production issues, including Jev throttle levers | [Operations Runbook](operations/runbook.md) |
| Know what tests exist and how to run them | [Testing Guide](testing/guide.md) |

## Repository map (top level)

- `src/main/java/org/bartram/myfeeder/` — Spring Boot backend (see [Architecture Overview](architecture/overview.md) for package breakdown); `service/` now includes the interest-scoring and engagement stack (`InterestService`, `ArticleScoringService`, `ScoringQueue`, `InterestStatusService`, `ArticleFeedbackService`, `TopicSuggestionService`, `ArticleExtractionService`, …) alongside the original feed/article/Raindrop services.
- `src/main/frontend/` — React SPA source; `npm run build` outputs to `src/main/resources/static/`
- `src/main/resources/db/migration/` — Flyway migrations `V1`–`V7`: V1–V5 are the original feed/article/folder/board/integration schema, V6 adds the six interest-scoring tables, V7 adds engagement capture and topic-suggestion dismissal (see [Domain Concepts](domain/concepts.md) and [Interest Ranking Domain Model](domain/interest-ranking.md))
- `src/test/java/...` — JUnit/Mockito/Testcontainers backend tests; `src/main/frontend/src/**/*.test.ts(x)` — Vitest frontend tests (see [Testing Guide](testing/guide.md))
- `helm/myfeeder/`, `Dockerfile`, `compose.yaml`, `deploy.sh` — deployment tooling (see [Operations Runbook](operations/runbook.md))
- `docs/initial-design.md` — the original product brief; `docs/plans/2026-03-15-backend-implementation.md` — the historical backend design plan the codebase was first built from, commit-by-commit
- `.planning/` — the live planning record that superseded the old `docs/backlog.md`: `.planning/PROJECT.md` (current requirements/state/constraints), `.planning/MILESTONES.md` (shipped-milestone summaries), and `.planning/milestones/*-phases/` (per-phase plans, research, and reviews) are the fastest-changing sources for "what's next" and "what changed recently"
- `CLAUDE.md` — the most detailed, actively-maintained engineering reference in this repo (build commands, gotchas, conventions, the full Jev scoring/resilience and engagement-learning rulebook); this wiki synthesizes and cross-links it rather than duplicating it wholesale. Treat `CLAUDE.md` as the fastest-changing source of truth for day-to-day gotchas.

## How this codebase evolved (git history highlights)

The project started from `docs/plans/2026-03-15-backend-implementation.md`, a full backend design spec, and was implemented commit-by-commit in dependency order: config → models → migrations → repositories → parser → services (Feed, Article, Polling, Raindrop, Retention) → controllers → scheduler. Feature work then layered on in two further milestones, each tracked in `.planning/`:

- **v0.2.1 "Interest Ranking"** (7 phases, 2026-09-22 → 2026-09-29): upgraded to Spring Boot 4.0.8 / Spring AI 2.0.1 / Spring Cloud 2025.1.3; integrated TypeSafe's Jev judgment model behind an app-owned `TypeSafeClient` bean with a single Resilience4j retry/breaker layer; added the interest profile/topic rubric editor and V6 schema; built the background scoring queue + sweep that never blocks polling; and shipped the query-time blend CTE that drives the Priority view, tier badges, "Why N?" breakdowns, and reversible thumbs up/down feedback.
- **v0.3.0 "Engagement Learning"** (5 phases, 2026-09-29 → 2026-10-02): added V7 (`article_engagement`, `topic_suggestion_dismissal`); captured opens/stars/board-adds/Raindrop saves as engagement; blended that engagement into the learned-weight CTE as a small, capped, thumbs-overridable implicit up-vote computed at query time; made votes vs. engagement separately explainable and reversible (Forget); and added gap-discovery topic suggestions for engaged-but-uncovered articles. Released as v0.3.0 (capture only) then v0.3.1 (learning + explainability + gap discovery + calibrated constants).

Recent commits favor targeted refactors with an explanatory commit message and a matching `CLAUDE.md` update — when changing a cross-cutting behavior, update `CLAUDE.md`'s relevant bullet in the same change. `.planning/MILESTONES.md` records each shipped milestone's phase count, git range, and key accomplishments in detail; consult it before assuming a feature is "new."

## Backlog

`docs/backlog.md` no longer exists; the live backlog is `.planning/PROJECT.md`'s "Next Milestone Goals" and "Out of Scope" sections plus `.planning/MILESTONES.md`'s "Carried into the next milestone" notes per release. Highlights as of the v0.3.0/v0.3.1 close:

- **Engagement calibration revisit** — the v0.3.1 engagement weights (open 0.25 / save 0.5 / cap 8) were kept as a fallback on thin production data (13 of a 30-article floor, 0 of 3 required non-negative topics) and are marked for re-tuning once the floor is met; see the `interest-calibration` skill and `.planning/milestones/v0.3.0-phases/12-calibration-release/12-CALIBRATION.md`.
- **Deferred engagement features** — a one-time backfill of existing stars/boards as engagement (ENG-F5), a reading-pane engagement status line, a "matched no topic" notice after engaging, and per-feed affinity.
- **Frontend component/theme deep-dive** — `src/main/frontend/src/components/*`, `themes.ts`, `useKeyboardShortcuts.ts` — deferred; [Architecture Overview](architecture/overview.md) covers structure and conventions at a summary level, not every component's props/behavior.
- **Dropbox / Google Drive export** — named in the original `docs/initial-design.md` brief; not implemented in source, so not documented as a working feature.
- **Spring AI / Anthropic chat** — declared as a dependency (`spring-ai-starter-model-anthropic`) in `build.gradle.kts` and requires `spring.ai.anthropic.api-key`, but no controller/service currently exposes a chat feature; flagged here so a future agent doesn't assume it's wired up. (This is distinct from the Jev/TypeSafe judgment integration, which is fully wired into interest scoring.)
- **Open cleanup items** — frontend ESLint errors (including a `WhyBreakdown` `set-state-in-effect` issue), `InterestsDialog` help-copy wording, and Raindrop retry/backoff tuning — tracked in `.planning/MILESTONES.md`, not duplicated here since it changes frequently.
