---
type: Quickstart
title: myfeeder OpenWiki Quickstart
description: Entry point for the myfeeder codebase wiki — a Spring Boot 4 / React feed reader with Jev-powered interest ranking and engagement learning, plus Raindrop.io export. Explains what the app does, how the repo is organized, and links to architecture, workflows, domain model, integrations, operations, and testing docs.
tags: [quickstart, myfeeder, spring-boot, feed-reader, interest-ranking, jev]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-830a4568c1108ceac90855ce
    resource: repo://.planning/PROJECT.md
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
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
---

# myfeeder Quickstart

**myfeeder** is a self-hosted, single-user feed reader modeled on Feedly: it subscribes to RSS/Atom/JSON Feed sources, polls them on a schedule, stores articles in PostgreSQL, and lets a user read, star, organize (folders/boards), and export saved articles to Raindrop.io. See [Repository doc](../docs/initial-design.md) for the original product brief.

Since v0.2.1 myfeeder is no longer just a feed reader: it also ranks articles by interest. Every newly ingested article is judged once by TypeSafe's **Jev** judgment model against the reader's written interest profile and weighted topic rubric, and a **Priority** view surfaces what matters most via an explainable 0–100 score. Since v0.3.0 the ranking also **learns from engagement** — opening an article's original link or saving it (star, board, Raindrop) is a small, capped, thumbs-overridable implicit up-vote computed at query time, with gap-discovery topic suggestions for engaged articles that no topic covers. These features are core, shipped functionality as of **v0.3.1**, not experiments.

- **Backend**: Spring Boot 4.0.8, Java 25, Spring Data JDBC (not JPA) + Flyway (migrations through `V7`), Redis cache, Resilience4j (circuit breaker + retry), Spring AI (Anthropic chat starter present but unused by any endpoint; TypeSafe/Jev judgment client is the AI integration actually wired up).
- **Frontend**: React 19 + TypeScript SPA (`/src/main/frontend/`), TanStack Query, Zustand, Vite; built and embedded into the Spring Boot jar's static resources.
- **Persistence**: PostgreSQL via Testcontainers (dev/test) or Docker Compose; Redis for `@Cacheable` (Raindrop collections).
- **Interest ranking**: `org.springaicommunity:spring-ai-starter-typesafe` (explicit version, not in the Spring AI BOM); myfeeder owns the `TypeSafeClient` bean and calls it from a bounded, off-request scoring path, never on the polling or request thread.
- **Single-user deployment**: no auth/multi-tenancy — see [Repository doc](../docs/initial-design.md) and the "single-user deployment" note in `FeedPollingScheduler`.

## Where to start

| If you want to... | Go to |
|---|---|
| Understand the overall runtime shape (packages, layers, frontend build) | [Architecture Overview](architecture/overview.md) |
| Understand the Jev interest-scoring runtime (TypeSafeClient bean, scoring queue, sweep, query-time blend) | [Interest Ranking & Engagement Learning Architecture](architecture/interest-ranking.md) |
| Understand how feeds get polled, backoff, and retention works | [Feed Lifecycle Workflow](workflows/feed-lifecycle.md) |
| Walk the full interest-ranking/engagement loop end to end | [Interest Ranking & Engagement Lifecycle](workflows/interest-ranking-lifecycle.md) |
| Understand the core data model (Feed/Article/Folder/Board/Integration) and API rules | [Domain Concepts](domain/concepts.md) |
| Understand the interest-scoring domain rules (score blend math, feedback, engagement, gap discovery) | [Interest Scoring & Engagement Domain Model](domain/interest-scoring-model.md) |
| Understand the Jev integration (judge() calls, resilience, throttle levers) | [TypeSafe Jev Integration](integrations/jev.md) |
| Understand the Raindrop.io export integration and its resilience pattern | [Raindrop Integration](integrations/raindrop.md) |
| Build, run, deploy, or debug production issues | [Operations Runbook](operations/runbook.md) |
| Know what tests exist and how to run them | [Testing Guide](testing/guide.md) |

## Repository map (top level)

- `/src/main/java/org/bartram/myfeeder/` — Spring Boot backend (see [Architecture Overview](architecture/overview.md) for package breakdown)
- `/src/main/frontend/` — React SPA source; `npm run build` outputs to `src/main/resources/static/`
- `/src/main/resources/db/migration/` — Flyway migrations `V1`–`V7`, where `V6` adds the interest-scoring tables and `V7` adds engagement capture (see [Domain Concepts](domain/concepts.md) and [Interest Scoring & Engagement Domain Model](domain/interest-scoring-model.md))
- `/src/test/java/...` — JUnit/Mockito/Testcontainers backend tests; `src/main/frontend/src/**/*.test.ts(x)` — Vitest frontend tests (see [Testing Guide](testing/guide.md))
- `/helm/myfeeder/`, `/Dockerfile`, `/compose.yaml`, `/deploy.sh` — deployment tooling (see [Operations Runbook](operations/runbook.md))
- `/docs/initial-design.md` — the original product brief
- `/AGENTS.md` and `/CLAUDE.md` — the most detailed, actively-maintained engineering references in this repo (build commands, gotchas, conventions, the full Interest Ranking section). This wiki synthesizes and cross-links them rather than duplicating them wholesale; treat `AGENTS.md`/`CLAUDE.md` as the fastest-changing source of truth for day-to-day gotchas, since they are updated in the same change as any cross-cutting behavior.
- `/.planning/` — GSD (get-stuff-done) planning docs: `PROJECT.md` (current state, requirements, constraints), `MILESTONES.md`/`ROADMAP.md`, `STATE.md`, and `milestones/*-ROADMAP.md` archives — this is where milestone rationale and "why was it built this way" history lives.
- `.beads/` — the `bd` (beads) issue tracker database; task-level history (what was worked, in what order, with what issue IDs) lives here rather than in markdown TODO files.

## Current state (v0.3.1)

- **Codebase size**: roughly 6.0k lines of main Java, 16.2k of test Java, 15.0k of TypeScript/TSX.
- **Shipped milestones**: v0.2.1 added interest ranking end-to-end (profile/topic rubric, per-article Jev scoring, query-time blend into a Priority view, thumbs feedback). v0.3.0/v0.3.1 ("Engagement Learning") added engagement capture (open/save as implicit signals), engagement-driven learning of topic weights, explainable engagement UI, and gap-discovery topic suggestions.
- **Key versions**: Spring Boot 4.0.8, Java 25, Spring AI BOM 2.0.1, Spring Cloud 2025.1.3, `spring-ai-starter-typesafe` 0.1.0 (Jev model `jev-1.13.0`).

## Backlog / known gaps

- **Frontend component/theme deep-dive** — `/src/main/frontend/src/components/*`, `themes.ts`, `useKeyboardShortcuts.ts` — deferred; [Architecture Overview](architecture/overview.md) covers structure and conventions at a summary level, not every component's props/behavior.
- **Dropbox / Google Drive export** — mentioned in the original product brief (`/docs/initial-design.md`) as a desired integration; not implemented in source, so not documented as a working feature.
- **Spring AI / Anthropic chat** — declared as a dependency (`spring-ai-starter-model-anthropic`) in `/build.gradle.kts`, but no controller/service currently exposes a chat feature; flagged here so a future agent doesn't assume it's wired up. (The AI feature that *is* wired up is the TypeSafe Jev judgment client — see [TypeSafe Jev Integration](integrations/jev.md).)
- **Next milestone** — not yet defined at time of writing; candidates (engagement-calibration re-run, a real backfill of historical stars/boards as engagement, a reading-pane engagement status line, feed affinity) are tracked in `/.planning/PROJECT.md` rather than duplicated here since they change frequently.
