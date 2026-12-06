---
type: Runbook
title: myfeeder Operations Runbook
description: Practical build, run, release, and deployment guidance for myfeeder — local dev commands, the Docker/Helm/k3s deployment pipeline, required secrets/env vars, the interest-ranking (Jev) throttle and emergency-stop levers, issue-tracking (bd/beads) conventions, and known infrastructure gotchas that have caused real incidents.
resource: build.gradle.kts
tags: [operations, deployment, docker, helm, kubernetes, runbook, interest-ranking, beads]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-06T16:56:56.723Z
sources:
  - id: openwiki-source-ef7629065e06131773b2ed05
    resource: repo://.claude/skills/interest-calibration/SKILL.md
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-828d24ee9ccc8738afe410fb
    resource: repo://deploy.sh
  - id: openwiki-source-e5dcb45322e31f835560b357
    resource: repo://helm/myfeeder/templates/app-deployment.yaml
  - id: openwiki-source-2bb8ede863f7ef1dc40b6b9f
    resource: repo://helm/myfeeder/values.yaml
  - id: openwiki-source-068b4c54848ec0b7c44aa265
    resource: repo://src/main/java/org/bartram/myfeeder/config/TypeSafeConfig.java
  - id: openwiki-source-e10d497b6eb67a010f44960a
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.9.0", at: "2026-12-06T16:56:56.723Z" }
---

# Operations Runbook

## Local development

```bash
./gradlew build                 # full build; runs npmBuild (frontend) via Gradle task wiring
./gradlew test                  # backend tests; requires Docker running (Testcontainers)
cd src/main/frontend && npm test              # frontend tests (Vitest)
./gradlew test --tests "org.bartram.myfeeder.MyfeederApplicationTests"   # single test class
./gradlew bootTestRun           # run app with Testcontainers-managed Postgres/Redis (no Compose needed)
./gradlew bootRun               # run app with compose.yaml-managed Postgres/Redis
cd src/main/frontend && npm run dev           # Vite dev server on :5173, proxies /api to :8080
```

Docker must be running for both `./gradlew test` and `./gradlew bootRun`. `compose.yaml` defines Postgres + Redis for local dev; `TestcontainersConfiguration` (`src/test/java/org/bartram/myfeeder/TestcontainersConfiguration.java`) provides the same for tests and `bootTestRun`.

`./gradlew bootTestRun` runs on the test classpath, so `src/test/resources/application.yaml` shadows `src/main/resources/application.yaml` entirely — `TestMyfeederApplication` compensates by activating the `dev` profile, whose `src/test/resources/application-dev.yaml` overlay restores the real Jev base URL, a 1-minute first sweep, and the production HTTP timeouts. Export `MYFEEDER_TYPESAFE_API_KEY` before `bootTestRun` to exercise live interest scoring locally; see [Jev/TypeSafe Integration](../integrations/jev-typesafe.md) for the full shadowing mechanism. Never export `SPRING_AI_TYPESAFE_*` or `SPRING_PROFILES_ACTIVE=dev` in a shell that runs plain `./gradlew test` — either would make the suite place billed Jev calls.

## Release and deploy pipeline

The `.claude/skills/release/SKILL.md` skill is the authoritative, up-to-date release/deploy procedure for this repo (cut tag → build jar → Docker build/push → `deploy.sh` → rollout check), including every deploy-time gotcha below. Reconciled with it, "cut a release" means, in this exact order:

```bash
./gradlew release                       # 1. cut + push release tag (axion) — BEFORE building
./gradlew clean bootJar                 # 2. build the jar (clean forces fresh frontend embed)
VERSION=$(./gradlew currentVersion -q | grep 'Project version' | awk '{print $NF}')
docker build --provenance=false -t registry.bartram.org/bartram/myfeeder:$VERSION .
docker push registry.bartram.org/bartram/myfeeder:$VERSION
./deploy.sh $VERSION                    # needs MYFEEDER_PG_PASSWORD + MYFEEDER_ANTHROPIC_API_KEY (MYFEEDER_RAINDROP_API_TOKEN and MYFEEDER_TYPESAFE_API_KEY optional)
kubectl -n myfeeder rollout status deploy/myfeeder
kubectl -n myfeeder logs deploy/myfeeder --tail=20
```

For a minor release (new schema, dependency, or view), cut the tag with `./gradlew release -Prelease.versionIncrementer=incrementMinor`; the default increments the patch.

Ordering matters: `release` **before** `bootJar`, or the jar gets stamped `-SNAPSHOT`. Always pass `$VERSION` explicitly to `deploy.sh` — omitting it makes axion compute the *next* snapshot version, which won't match any pushed image.

- **Registry**: `registry.bartram.org/bartram/myfeeder`
- **Cluster**: k3s (`k3s-ansible` context), namespace `myfeeder`
- **Helm chart**: `helm/myfeeder/` — deploys the app + Redis; Postgres is external at `pg.bartram.org`
- **Image build**: Dockerfile-based (`eclipse-temurin:25-jre` runtime), not Paketo buildpacks — see the Docker 29 gotcha below for why. `docker build` only packages `build/libs/*.jar`; the jar must already contain the embedded frontend (built via `./gradlew clean bootJar`, which chains `npmBuild` → `processResources`).
- **Secrets required for deploy** (`deploy.sh`, verified against the current script): `MYFEEDER_PG_PASSWORD` and `MYFEEDER_ANTHROPIC_API_KEY` are required (the script runs under `set -euo pipefail` and references them directly). `MYFEEDER_RAINDROP_API_TOKEN` is optional — see [Raindrop Integration](../integrations/raindrop.md); if unset, `deploy.sh` prints a warning and Raindrop stays disabled. `MYFEEDER_TYPESAFE_API_KEY` is also optional — if unset, `deploy.sh` prints a warning and interest scoring (Jev) stays disabled, but the app still starts cleanly. Every key or token is passed through `helm --set`, so none may contain `,` or `\`.

## Interest-ranking operations

The interest-scoring (Jev) pipeline has its own operational levers, separate from the general release/deploy flow. Full mechanism and data-flow detail lives in [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) and [Jev/TypeSafe Integration](../integrations/jev-typesafe.md); this section is the condensed on-call procedure.

### Tuning calibrated constants

The blend/engagement/tier constants (`myfeeder.interest.blend.*`, including `profile-points`, `learn-rate`, `learned-cap`, `engagement.open-weight`/`save-weight`/`cap`, and `blend.tiers.high`/`neutral`) are **calibrated**, not operational, values. Use the `interest-calibration` skill (`.claude/skills/interest-calibration/SKILL.md`) to tune them: it drives `scripts/interest-calibration-replay.sh`, a read-only psql replay of the verbatim `InterestScoreQueries` blend, guarded by `InterestCalibrationReplaySqlTest`.

- Approved values go into main `src/main/resources/application.yaml`.
- A value only goes into `src/test/resources/application-dev.yaml` as well when it differs from the test yaml's defaults (profile-points 100, tiers 70/40, engagement 0.25/0.5/8) — `DevProfileConfigTest` and the fixture tests (`InterestScoreQueriesTest`, `FeedbackApiIntegrationTest`, `PriorityApiIntegrationTest`) assume the test yaml stays at those defaults.
- **Never** tune these constants through Helm `--set` or a `kubectl set env` override (D-14) — they are query-time blend math, not deploy-time config, and an out-of-band override would silently diverge from what calibration recorded.

### Throttling the sweep (429s / breaker trips)

`InterestScoringSweep` enqueues `min(free queue room, myfeeder.interest.sweep-batch-size)` eligible articles every `sweep-delay`, after `sweep-initial-delay`. If Jev 429s or the `jev` circuit breaker starts tripping:

1. **Durable fix**: lower `myfeeder.interest.sweep-batch-size` and/or lengthen `sweep-delay` in `src/main/resources/application.yaml`, then cut a normal release (see above).
2. **Emergency lever without a release**: apply a live env override — Spring Boot's relaxed binding maps `myfeeder.interest.sweep-batch-size` to `MYFEEDER_INTEREST_SWEEPBATCHSIZE`:
   ```bash
   kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_INTEREST_SWEEPBATCHSIZE=20
   ```
   This restarts the pod immediately (the new pod's breaker starts CLOSED).
3. **Required cleanup once the value lands in yaml**: remove the out-of-band override explicitly —
   ```bash
   kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_INTEREST_SWEEPBATCHSIZE-
   ```
   This step is mandatory, not optional: a later `helm upgrade`'s three-way merge can otherwise keep the stale out-of-band env var even after the same setting is checked into `application.yaml`, leaving the pod running a value nobody can see in source control.

### Emergency full stop

To stop all interest scoring immediately (e.g. a billing concern or a sustained Jev outage), unset the API key and redeploy:

```bash
kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_TYPESAFE_API_KEY-
```

or redeploy via `./deploy.sh` with `MYFEEDER_TYPESAFE_API_KEY` unset in the environment — a blank key makes `TypeSafeConfig`'s app-owned `TypeSafeClient` bean report "not configured," the sweep and scorer no-op, and the app otherwise starts and runs normally (feeds keep polling; nothing is scored).

### Invariants that must never change on-call

- **Concurrency stays 1** (`myfeeder.interest.concurrency: 1`, D-07): the scoring executor is intentionally single-threaded. Do not raise it as a throttle "fix" in either direction — raising it increases request rate, and the sweep-batch-size/sweep-delay levers above are the only sanctioned throttle.
- **The SDK retry layer must never be re-enabled.** `spring.ai.typesafe.retry.max-retries` must stay `0`; the Resilience4j `jev` retry (3 attempts, 429 `retry-after-ms` honored, capped at 10s) is the only retry layer. Enabling both layers multiplies retries on every 429 and makes rate-limit pressure worse, not better.

## OpenWiki maintenance

This repository's `openwiki/` docs are regenerated by a scheduled GitHub Actions workflow (`.github/workflows/openwiki-update.yml`, weekly on Sundays at 08:00 UTC via `openwiki code --update --print`, opening a PR on branch `openwiki/update` that can also touch `AGENTS.md`/`CLAUDE.md`). Do not hand-edit generated pages under `openwiki/` outside of an explicit request — prefer changing source/docs and letting the next scheduled run regenerate these pages. `openwiki/INSTRUCTIONS.md` is the user-authored brief controlling scope/priorities for this wiki; it is not itself regenerated.

## Issue tracking and handoff conventions

This project tracks all work in **bd (beads)**, not markdown TODOs or ad hoc notes:

```bash
bd ready                # find available work
bd show <id>            # view issue details
bd update <id> --claim  # claim work
bd close <id>           # complete work
```

Run `bd prime` for the full workflow context and the session-close protocol, and use `bd remember` for persistent project knowledge instead of a `MEMORY.md` file. For operational tasks performed while running this runbook's procedures (throttling the sweep, cutting a release, investigating an infrastructure gotcha), file or update a bd issue rather than leaving follow-up work untracked.

The repository's default git/commit/push policy is **conservative**: do not run `git commit`, `git push`, or a Dolt remote sync (`bd dolt push`) unless explicitly asked. At handoff, report changed files, validation performed, and the suggested next commands instead of running them — a "team-maintainer" profile that permits committing/pushing as part of session close only applies where the repository has explicitly opted in, and an explicit "do not commit" / "do not push" instruction always wins regardless of profile.

## Known infrastructure gotchas (source: `CLAUDE.md`, kept current there — summarized here)

- **Docker 29 + containerd image store corrupts buildpack image exports** — pods failed to start with a wrong-diffID error. Root cause: Docker 29's containerd-backed image store mis-derives layer diffIDs on export for certain images (a known moby bug class), which strict consumers like k3s containerd reject. This is why the build moved from `bootBuildImage` (Paketo) to a plain `Dockerfile`. If you ever consider going back to buildpacks, re-read the full incident writeup in `CLAUDE.md` first — there's a documented emergency recovery procedure using `skopeo` if it recurs.
- **`pg.bartram.org` is split-horizon DNS** — only the LAN resolver (`192.168.44.6`) has the real record; public resolvers return nothing. k3s nodes must use the LAN resolver (configured via `k3s-ansible`'s `lan_dns_servers`), with a CoreDNS forward block routing `bartram.org` there. cert-manager bypasses this via `--dns01-recursive-nameservers-only` so ACME still resolves public records.
- **Helm `startupProbe` gates readiness/liveness** — `startupProbe` (5s × 60 = up to 5 min, per `values.yaml`'s `app.probes.startup`) must succeed before liveness/readiness probes run (`helm/myfeeder/templates/app-deployment.yaml`). Configurable in `values.yaml` under `app.probes.{startup,readiness,liveness}`. Don't add `initialDelaySeconds` to the liveness probe — the startup probe is already the gate.
- **`imagePullPolicy`**: `values.yaml` sets `Always` — use that during development (SNAPSHOT tags get reused/stale under `IfNotPresent`); `IfNotPresent` is only safe with immutable release tags.
- **`JDK_JAVA_OPTIONS`**: the historical Paketo buildpack hardcoded a 10M direct-memory cap that starved Netty/Lettuce (Redis client). The current Dockerfile-based image (JRE, container-aware defaults) doesn't strictly need the override, but `app-deployment.yaml` still sets `JDK_JAVA_OPTIONS: "-XX:MaxDirectMemorySize=64M"` for tuning — use that env var (read automatically by `java -jar`), not `_JAVA_OPTIONS`.
- **Outbound `RestClient` User-Agent**: `config/RestClientConfig.java` registers a `RestClientCustomizer` setting `myfeeder/<version>` on all outbound calls — some CDNs (e.g. Vercel) rate-limit the default JDK HttpClient user agent by returning HTTP 200 with a bogus body. Never construct a raw `RestClient.builder()` bypassing the auto-configured bean, or you'll lose this and get silently garbage responses instead of errors.
- **`./gradlew release` pushes via git CLI, not jgit** — axion-release's bundled jgit can't read OpenSSH-format keys, so `build.gradle.kts` clears the default push action and finalizes via a `gitPushRelease` Exec task calling `git push --follow-tags`. Don't replace this with raw axion auth config.
- **Clipboard API requires HTTPS**: the app is served over plain HTTP on the LAN, so `navigator.clipboard` is unavailable — clipboard actions fall back to `document.execCommand('copy')`.

See [Architecture Overview](../architecture/overview.md) for how the frontend build embeds into the backend jar, [Raindrop Integration](../integrations/raindrop.md) for how the Raindrop token flows through `deploy.sh` into the Helm secret, and [Jev/TypeSafe Integration](../integrations/jev-typesafe.md) plus [Interest Scoring Pipeline](../workflows/interest-scoring-pipeline.md) for the full interest-ranking mechanism behind the operational levers above.
