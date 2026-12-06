---
type: Quickstart
title: myfeeder OpenWiki Quickstart
description: Entry point for the myfeeder codebase wiki — a Spring Boot 4 / React feed reader (Feedly-style RSS/Atom/JSON Feed aggregator) with Raindrop.io export and a Jev-powered interest-ranking subsystem. Explains what the app does, how the repo is organized, and routes to architecture, workflows, domain model, integrations, operations, and testing docs.
tags: [quickstart, myfeeder, spring-boot, feed-reader, interest-ranking]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-ef7629065e06131773b2ed05
    resource: repo://.claude/skills/interest-calibration/SKILL.md
  - id: openwiki-source-345c2e9224a6f02470bff299
    resource: repo://.claude/skills/release/SKILL.md
  - id: openwiki-source-d6639519234042199a7ed3b0
    resource: repo://.planning/MILESTONES.md
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-2a9daaac1604f238ef4c63fb
    resource: repo://build.gradle.kts
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-8122e6795ddabaf3e36c6167
    resource: repo://src/main/resources/db/migration/V6__interest_scoring.sql
  - id: openwiki-source-1bf13317d5c3962a6e27f90d
    resource: repo://src/main/resources/db/migration/V7__engagement.sql
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# myfeeder Quickstart

**myfeeder** is a self-hosted feed reader modeled on Feedly: it subscribes to RSS/Atom/JSON Feed sources, polls them on a schedule, stores articles in PostgreSQL, and lets a single user read, star, organize (folders/boards), and export saved articles to Raindrop.io. Since v0.2.x it also judges every new article against a user-authored interest profile/topic rubric (via the external **Jev** scoring API, reached through the `TypeSafe` SDK) and ranks unread articles in a **Priority** view; since v0.3.x it captures engagement (opens, stars, board adds, Raindrop saves) to learn topic weights implicitly and to surface gap-discovery topic suggestions. See `docs/initial-design.md` for the original product brief.

- **Backend**: Spring Boot 4.0.8, Java 25, Spring Data JDBC (not JPA) + Flyway, Redis cache, Resilience4j, Spring AI (Anthropic, chat-only, currently unused by any endpoint), plus `org.springaicommunity:spring-ai-starter-typesafe` for Jev interest scoring.
- **Frontend**: React 19 + TypeScript SPA (`src/main/frontend/`), TanStack Query, Zustand, Vite; built and embedded into the Spring Boot jar's static resources.
- **Persistence**: PostgreSQL via Testcontainers (dev/test) or Docker Compose; Redis for `@Cacheable` (Raindrop collections).
- **Feed parsing**: ROME 2.1.0 plus the separate `com.rometools:rome-modules:2.1.0` artifact for Media RSS / iTunes / GeoRSS namespace support.
- **Single-user deployment**: no auth/multi-tenancy — see `docs/initial-design.md` and the "single-user deployment" note in `FeedPollingScheduler`.

## Where to start

| If you want to... | Go to |
|---|---|
| Understand the runtime shape (packages, layers, frontend build) | [Architecture Overview](architecture/overview.md) |
| Understand how feeds get polled, backoff, and retention works | [Feed Lifecycle Workflow](workflows/feed-lifecycle.md) |
| Understand the data model (Feed/Article/Folder/Board) and API rules | [Domain Concepts](domain/concepts.md) |
| Understand the Raindrop.io export integration and its resilience pattern | [Raindrop Integration](integrations/raindrop.md) |
| Understand the interest-ranking data model (profiles, topics, scores, engagement) | [Interest Ranking Domain Model](domain/interest-ranking.md) |
| Understand how an article gets scored end-to-end (queue → Jev → tiers) | [Interest Scoring Pipeline](workflows/interest-scoring-pipeline.md) |
| Understand how opens/stars/saves become engagement, learned weights, and topic suggestions | [Engagement Capture and Topic Suggestion Workflow](workflows/engagement-and-suggestions.md) |
| Understand the Jev/TypeSafe client, its resilience config, and error mapping | [Jev (TypeSafe) Scoring Integration](integrations/jev-typesafe.md) |
| Build, run, deploy, or debug production issues (including Jev throttling) | [Operations Runbook](operations/runbook.md) |
| Know what tests exist and how to run them | [Testing Guide](testing/guide.md) |

## Repository map (top level)

- `src/main/java/org/bartram/myfeeder/` — Spring Boot backend (`config/`, `controller/`, `event/`, `integration/`, `model/`, `parser/`, `repository/`, `scheduler/`, `service/`); see [Architecture Overview](architecture/overview.md) for the package breakdown, including the interest-scoring packages.
- `src/main/frontend/` — React SPA source; `npm run build` outputs to `src/main/resources/static/`.
- `src/main/resources/db/migration/` — Flyway migrations `V1`–`V7` (`V6` adds the interest-scoring schema, `V7` adds engagement capture and topic-suggestion dismissal); see [Domain Concepts](domain/concepts.md) and [Interest Ranking Domain Model](domain/interest-ranking.md).
- `src/test/java/...` — JUnit/Mockito/Testcontainers backend tests; `src/main/frontend/src/**/*.test.ts(x)` — Vitest frontend tests (see [Testing Guide](testing/guide.md)).
- `helm/myfeeder/`, `Dockerfile`, `compose.yaml`, `deploy.sh` — deployment tooling (see [Operations Runbook](operations/runbook.md)).
- `.beads/` — the **bd (beads)** issue tracker database; use `bd ready`/`bd show`/`bd update --claim`/`bd close` for task tracking instead of markdown TODO lists (see `AGENTS.md`/`CLAUDE.md`).
- `.claude/skills/release/SKILL.md` — the release skill: the exact tag → build → push → deploy → rollout-check pipeline for cutting a myfeeder release.
- `.claude/skills/interest-calibration/SKILL.md` — the interest-calibration skill: tunes tier thresholds, profile points, and engagement open/save weight and cap via a read-only replay against production data, then commits approved values to yaml.
- `docs/initial-design.md`, `docs/plans/2026-03-15-backend-implementation.md` — the original product brief and the historical backend design plan the codebase was first built from, commit-by-commit; `.planning/MILESTONES.md` records the shipped milestones since (v0.2.x interest ranking, v0.3.x engagement learning).
- `CLAUDE.md` — the most detailed, actively-maintained engineering reference in this repo (build commands, gotchas, conventions, the full interest-ranking/Jev behavioral contract); this wiki synthesizes and cross-links it rather than duplicating it wholesale. Treat `CLAUDE.md` as the fastest-changing source of truth for day-to-day gotchas.
- `openwiki/` — this generated wiki itself. **Pages here are generated/regenerated from source, not hand-edited**: per the `AGENTS.md`/`CLAUDE.md` OpenWiki blocks, use the repository's documented maintenance process to refresh pages after source changes, and prefer updating source code/docs (letting OpenWiki regenerate) over editing a generated page directly.

## How this codebase evolved (git history highlights)

The project started from `docs/plans/2026-03-15-backend-implementation.md`, a full backend design spec, and was implemented commit-by-commit in dependency order: config → models → migrations → repositories → parser → services (Feed, Article, Polling, Raindrop, Retention) → controllers → scheduler. After the initial backend, feature work layered on: Raindrop.io collection picker, folders/boards, OPML import, per-user UI preferences (themes, font size, keyboard shortcuts), and a `design-review-fixes` branch that refactored request DTOs from raw `Map` bodies to typed records, decoupled feed scheduling via Spring application events, and fixed pagination/backoff bugs.

Two further milestones then shipped an entire new subsystem on top of that backend:

- **v0.2.x — Interest Ranking** (releases `v0.1.24` dependency upgrade, `v0.2.0` interest ranking live, `v0.2.1` calibrated tiers): added the `V6` schema (interest profile/topics, article scores, feedback), the app-owned `TypeSafeClient` bean with a single Resilience4j retry layer behind a `jev` circuit breaker, a background scoring queue/sweep decoupled from polling, a query-time blend that drives the Priority view and tier badges, and reversible thumbs feedback.
- **v0.3.x — Engagement Learning** (releases `v0.3.0` engagement capture, `v0.3.1` learning model/explainability/gap discovery): added the `V7` schema (`article_engagement`, `topic_suggestion_dismissal`), transaction-free engagement capture on open/star/board-add/Raindrop-save, a second learned-weight term derived from engagement at query time (capped, thumbs-overridable, zero-floored), explainable "Why N?" splits, and gap-discovery topic suggestions for engaged-but-uncovered articles.

Recent commits favor targeted refactors with an explanatory commit message and a matching `CLAUDE.md` update — when changing a cross-cutting behavior, update `CLAUDE.md`'s relevant bullet in the same change. `.planning/MILESTONES.md` and `.planning/ROADMAP.md` carry the authoritative, detailed record of what shipped in each milestone and what was deferred.

## Backlog

- **Frontend component/theme deep-dive** — `src/main/frontend/src/components/*`, `themes.ts`, `useKeyboardShortcuts.ts` — deferred; [Architecture Overview](architecture/overview.md) covers structure and conventions at a summary level, not every component's props/behavior.
- **Dropbox / Google Drive export** — mentioned in the original product brief (`docs/initial-design.md`) as a planned integration; not implemented in source, so not documented as a working feature.
- **Spring AI / Anthropic chat** — declared as a dependency (`spring-ai-starter-model-anthropic`) in `build.gradle.kts` and requires `spring.ai.anthropic.api-key`, but no controller/service currently exposes a chat feature; flagged here so a future agent doesn't assume it's wired up. (Distinct from the Jev/TypeSafe interest-scoring integration, which *is* fully wired up — see [Jev (TypeSafe) Scoring Integration](integrations/jev-typesafe.md).)
- **Engagement constants revisit** — the v0.3.1 engagement open/save weight and cap (0.25 / 0.5 / 8) were calibrated on data below the recommended floor and shipped via a documented fallback; `.planning/milestones/` and the `interest-calibration` skill carry the revisit criteria.
- **Carried-forward items from the v0.2.x/v0.3.x milestones** — a frontend ESLint error in `WhyBreakdown`, an ENG-F5 engagement backfill recommended but unscheduled, and a Raindrop retry/backoff tuning TODO — see `.planning/MILESTONES.md` "Carried into the next milestone" notes rather than duplicating them here, since they change frequently.
