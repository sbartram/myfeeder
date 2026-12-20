---
type: Runbook
title: myfeeder Operations Runbook
description: Practical build, run, release, and deployment guidance for myfeeder — local dev commands, the Docker/Helm/k3s deployment pipeline, required secrets (including the TypeSafe Jev key), interest-scoring throttle/incident levers, issue-tracking/planning doc locations, and known infrastructure gotchas.
resource: build.gradle.kts
tags: [operations, deployment, docker, helm, kubernetes, runbook, interest-scoring]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T14:17:03.570Z
sources:
  - id: openwiki-source-ef7629065e06131773b2ed05
    resource: repo://.claude/skills/interest-calibration/SKILL.md
  - id: openwiki-source-345c2e9224a6f02470bff299
    resource: repo://.claude/skills/release/SKILL.md
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-d6639519234042199a7ed3b0
    resource: repo://.planning/MILESTONES.md
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-828d24ee9ccc8738afe410fb
    resource: repo://deploy.sh
  - id: openwiki-source-e5dcb45322e31f835560b357
    resource: repo://helm/myfeeder/templates/app-deployment.yaml
  - id: openwiki-source-61633941f0ae598bce52a4cb
    resource: repo://helm/myfeeder/templates/app-secret.yaml
  - id: openwiki-source-0a50732f461f501fbe68e757
    resource: repo://src/main/java/org/bartram/myfeeder/config/JevEventLogging.java
  - id: openwiki-source-bfd9e6b64553ce72d0555fce
    resource: repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java
  - id: openwiki-source-e10d497b6eb67a010f44960a
    resource: repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java
  - id: openwiki-source-e543b55a9b54e13df8badad4
    resource: repo://src/main/resources/application.yaml
generated: { by: "openwiki/0.10.1", at: "2026-12-20T14:17:03.570Z" }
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

Docker must be running for both `./gradlew test` and `./gradlew bootRun`. `compose.yaml` defines Postgres + Redis for local dev; `TestcontainersConfiguration` (in `src/test/java/...`) provides the same for tests and `bootTestRun`.

## Release and deploy pipeline

The [release skill](../../.claude/skills/release/SKILL.md) (`.claude/skills/release/SKILL.md`) is the authoritative, up-to-date procedure reference — consult it directly for the full sequence and gotchas rather than treating this summary as the source of truth. "Cut a release" means, in this exact order:

```bash
./gradlew release                       # 1. cut + push release tag (axion) — BEFORE building
./gradlew clean bootJar                 # 2. build the jar (clean forces fresh frontend embed)
VERSION=$(./gradlew currentVersion -q | grep 'Project version' | awk '{print $NF}')
docker build --provenance=false -t registry.bartram.org/bartram/myfeeder:$VERSION .
docker push registry.bartram.org/bartram/myfeeder:$VERSION
./deploy.sh $VERSION                    # see "Required secrets" below
kubectl -n myfeeder rollout status deploy/myfeeder
kubectl -n myfeeder logs deploy/myfeeder --tail=20
```

Ordering matters: `release` **before** `bootJar`, or the jar gets stamped `-SNAPSHOT`. Always pass `$VERSION` explicitly to `deploy.sh` — omitting it makes axion compute the *next* snapshot version, which won't match any pushed image. For a minor release (new schema/view), cut with `./gradlew release -Prelease.versionIncrementer=incrementMinor`; the default increments the patch.

- **Registry**: `registry.bartram.org/bartram/myfeeder`
- **Cluster**: k3s (`k3s-ansible` context), namespace `myfeeder`
- **Helm chart**: `helm/myfeeder/` — deploys the app + Redis; Postgres is external at `pg.bartram.org`
- **Image build**: Dockerfile-based (`eclipse-temurin:25-jre` runtime), not Paketo buildpacks — see the Docker 29 gotcha below for why. `docker build` only packages `build/libs/*.jar`; the jar must already contain the embedded frontend (built via `./gradlew clean bootJar`, which chains `npmBuild` → `processResources`).

### Required secrets

`deploy.sh` (`repo://deploy.sh#L1-L32`) reads these environment variables and threads them into Helm via `--set secrets.*`, which the chart writes into the app's Kubernetes `Secret` (`repo://helm/myfeeder/templates/app-secret.yaml#L7-L13`) and mounts as container env vars (`repo://helm/myfeeder/templates/app-deployment.yaml#L35-L53`):

| Env var | Helm value | Required? | Behavior if unset |
|---|---|---|---|
| `MYFEEDER_PG_PASSWORD` | `secrets.postgresPassword` | **required** | `deploy.sh` has no fallback; set -u fails without it |
| `MYFEEDER_ANTHROPIC_API_KEY` | `secrets.anthropicApiKey` | **required** | same |
| `MYFEEDER_RAINDROP_API_TOKEN` | `secrets.raindropApiToken` | optional | `deploy.sh` defaults it to empty, prints a warning, and Raindrop integration stays disabled — see [Raindrop Integration](../integrations/raindrop.md) |
| `MYFEEDER_TYPESAFE_API_KEY` | `secrets.typesafeApiKey` | optional | `deploy.sh` defaults it to empty, prints a warning, and interest scoring (TypeSafe Jev) stays disabled — see [TypeSafe Jev Integration](../integrations/jev.md) |

`deploy.sh` applies the same warn-and-disable pattern to both optional tokens (`repo://deploy.sh#L13-L22`):

```bash
# Raindrop is optional; default to empty so set -u doesn't trip.
RAINDROP_TOKEN="${MYFEEDER_RAINDROP_API_TOKEN:-}"
if [[ -z "$RAINDROP_TOKEN" ]]; then
  echo "Warning: MYFEEDER_RAINDROP_API_TOKEN is unset; Raindrop integration will be disabled in this deployment."
fi

# TypeSafe Jev is optional; default to empty so set -u doesn't trip.
TYPESAFE_KEY="${MYFEEDER_TYPESAFE_API_KEY:-}"
if [[ -z "$TYPESAFE_KEY" ]]; then
  echo "Warning: MYFEEDER_TYPESAFE_API_KEY is unset; interest scoring (TypeSafe Jev) will be disabled in this deployment."
fi
```

Both tokens flow through `helm upgrade --install ... --set secrets.raindropApiToken=... --set secrets.typesafeApiKey=...` (`repo://deploy.sh#L24-L32`), so (per the release skill) neither may contain `,` or `\`. A blank `typesafeApiKey` reaches the pod as a blank `MYFEEDER_TYPESAFE_API_KEY`, which the application binds to `spring.ai.typesafe.api-key` — a blank key disables Jev calls but the app still starts cleanly; see [TypeSafe Jev Integration](../integrations/jev.md#the-app-owned-typesafeclient-bean).

## Interest-scoring operations

Interest scoring (Jev-backed article judging and the query-time blend) has its own operational levers, separate from general deploy/secrets handling. See [Interest Ranking & Engagement Learning Architecture](../architecture/interest-ranking.md) for the scoring design and [TypeSafe Jev Integration](../integrations/jev.md#operational-throttle-levers) for the client-level resilience config (retry/circuit-breaker).

### Throttle levers

Sweep pacing is controlled by `myfeeder.interest.*` properties in `application.yaml` (`repo://src/main/resources/application.yaml#L33-L39`):

```yaml
myfeeder:
  interest:
    window-days: 14
    concurrency: 1
    queue-capacity: 1000
    sweep-batch-size: 50     # candidate articles scored per sweep pass
    sweep-delay: PT2M        # pause between sweep passes
    sweep-initial-delay: PT1M
```

- `myfeeder.interest.sweep-batch-size` (default `50`) caps how many candidate articles one sweep pass scores (`repo://src/main/java/org/bartram/myfeeder/scheduler/InterestScoringSweep.java#L24`).
- `myfeeder.interest.sweep-delay` (default `PT2M`) is the pause between sweep passes.
- **Emergency throttle without a redeploy** — lower the batch size live via `kubectl set env` (Spring relaxed binding turns `myfeeder.interest.sweep-batch-size` into `MYFEEDER_INTEREST_SWEEPBATCHSIZE`):

  ```bash
  kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_INTEREST_SWEEPBATCHSIZE=5
  ```

  This restarts the pod (the new pod's circuit breaker starts `CLOSED`). `sweep-delay` can be throttled the same way (`MYFEEDER_INTEREST_SWEEPDELAY=PT5M`) if lowering the batch size alone isn't enough.
- **Before the next Helm upgrade**, remove the out-of-band override explicitly:

  ```bash
  kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_INTEREST_SWEEPBATCHSIZE-
  ```

  A Helm upgrade performs a three-way merge against the last applied manifest, not the live object, so it does not know about an env var set directly via `kubectl set env` and will leave it in place unless it's removed first.
- **Emergency stop** — unset the TypeSafe key entirely and redeploy (or `kubectl set env ... MYFEEDER_TYPESAFE_API_KEY-`): a blank key makes `isConfigured()` return `false`, which short-circuits scoring before the circuit breaker or retry layer are ever touched — the hard stop when throttling the sweep isn't fast enough (`repo://src/main/java/org/bartram/myfeeder/integration/JevApiClientImpl.java#L33-L36`).

### Where tuning constants live

Per decision D-14, the blend/engagement tuning constants (`myfeeder.interest.blend.*`: `profile-points`, `learn-rate`, `learned-cap`, `engagement.{open-weight,save-weight,cap}`, `tiers.{high,neutral}`) and the gap-discovery `suggestions.near-miss` value live **only** in the committed `application.yaml` (and, where they diverge from test defaults, `src/test/resources/application-dev.yaml`) — **never** set them via Helm `--set` or a `kubectl set env` override (`repo://src/main/resources/application.yaml#L40-L58`). The `sweep-batch-size` / `sweep-delay` `kubectl set env` override above is the one sanctioned exception, and it is explicitly temporary — it must be removed once the equivalent value is committed to yaml, for the three-way-merge reason above.

To tune these constants, use the [interest-calibration skill](../../.claude/skills/interest-calibration/SKILL.md) (`.claude/skills/interest-calibration/SKILL.md`), which drives `scripts/interest-calibration-replay.sh` — a read-only `psql` replay of the production blend query, drift-guarded by `InterestCalibrationReplaySqlTest` — against real data before any value is committed.

### Diagnosing incidents from logs

`JevEventLogging` emits fixed-format log lines for retry attempts, retry exhaustion, and circuit-breaker state transitions, with no exception messages, response bodies, or API keys ever included. Grep production logs for retry/breaker activity:

```bash
kubectl -n myfeeder logs deploy/myfeeder | grep -E 'Jev (retry|circuit breaker)'
```

See [TypeSafe Jev Integration](../integrations/jev.md#event-logging-jeveventlogging) for the exact line shapes and what triggers each.

## Issue tracking & planning

This repository tracks tasks with **beads** (`bd`) rather than ad hoc TODOs: `bd ready` lists available work, `bd show <id>` views an issue, `bd update <id> --claim` claims it, and `bd close <id>` completes it. Issues live in a local Dolt DB, synced via `refs/dolt/data` on the git remote, with `.beads/issues.jsonl` as a passive export. See AGENTS.md's Beads Integration block for the full workflow, session-completion protocol, and git/sync policy profiles (`repo://AGENTS.md#L32-L80`).

`.planning/` holds this project's GSD-style planning history and rationale — `PROJECT.md`, `MILESTONES.md`, `ROADMAP.md`, `STATE.md`, `RETROSPECTIVE.md`, and per-milestone phase folders under `.planning/milestones/`. For example, `.planning/MILESTONES.md` records what shipped in v0.2.1 (interest ranking) and v0.3.0/v0.3.1 (engagement learning), including deferred items and calibration decisions (`repo://.planning/MILESTONES.md#L1-L55`). None of this is required startup reading; it's useful when a change's *why* isn't obvious from the code alone.

## OpenWiki maintenance

This repository's `openwiki/` docs are regenerated by a scheduled GitHub Actions workflow (`.github/workflows/openwiki-update.yml`, weekly on Sundays at 08:00 UTC — cron `0 8 * * 0` — via `openwiki code --update --print`, opening a PR on branch `openwiki/update` that also picks up any resulting changes to `AGENTS.md`/`CLAUDE.md`). The workflow can also be triggered manually via `workflow_dispatch`. Do not hand-edit generated pages under `openwiki/` outside of an explicit request — prefer changing source/docs and letting the next scheduled run regenerate these pages. `openwiki/INSTRUCTIONS.md` is the user-authored brief controlling scope/priorities for this wiki; it is not itself regenerated.

## Known infrastructure gotchas (source: `CLAUDE.md`, kept current there — summarized here)

- **Docker 29 + containerd image store corrupts buildpack image exports** — pods failed to start with a wrong-diffID error. Root cause: Docker 29's containerd-backed image store mis-derives layer diffIDs on export for certain images (a known moby bug class), which strict consumers like k3s containerd reject. This is why the build moved from `bootBuildImage` (Paketo) to a plain `Dockerfile`. If you ever consider going back to buildpacks, re-read the full incident writeup in `CLAUDE.md` first — there's a documented emergency recovery procedure using `skopeo` if it recurs, and a daemon-config workaround (`{"features":{"containerd-snapshotter":false}}`, [moby/moby#47150](https://github.com/moby/moby/issues/47150)) if buildpacks are ever needed again.
- **`pg.bartram.org` is split-horizon DNS** — only the LAN resolver (`192.168.44.6`) has the real record; public resolvers return nothing. k3s nodes must use the LAN resolver (configured via `k3s-ansible`'s `lan_dns_servers`), with a CoreDNS forward block routing `bartram.org` there. cert-manager bypasses this via `--dns01-recursive-nameservers-only` so ACME still resolves public records.
- **Helm `startupProbe` gates readiness/liveness** — `startupProbe` (5s × 60 = up to 5 min) must succeed before liveness/readiness probes run. Configurable in `values.yaml` under `app.probes.{startup,readiness,liveness}` (`repo://helm/myfeeder/values.yaml#L22-L31`). Don't add `initialDelaySeconds` to the liveness probe — the startup probe is already the gate.
- **`imagePullPolicy`**: use `Always` during development (SNAPSHOT tags get reused/stale under `IfNotPresent`); `IfNotPresent` is only safe with immutable release tags. The chart currently defaults to `Always` (`repo://helm/myfeeder/values.yaml#L6-L7`).
- **`MaxDirectMemorySize` (historical, Paketo-only)**: the old buildpack hardcoded a 10M direct-memory cap that starved Netty/Lettuce (Redis client). The current Dockerfile-based image (JRE, container-aware defaults) doesn't need the override, but the Helm chart still sets `JDK_JAVA_OPTIONS=-XX:MaxDirectMemorySize=64M` (`repo://helm/myfeeder/templates/app-deployment.yaml#L55-L56`) for tuning — use that env var, not `_JAVA_OPTIONS`.
- **Outbound `RestClient` User-Agent**: `config/RestClientConfig.java` registers a `RestClientCustomizer` setting `myfeeder/<version>` on all outbound calls — some CDNs (e.g. Vercel) rate-limit the default JDK HttpClient user agent by returning HTTP 200 with a bogus body. Never construct a raw `RestClient.builder()` bypassing the auto-configured bean, or you'll lose this and get silently garbage responses instead of errors. (The Jev client is an intentional, documented exception — it `clone()`s the auto-configured builder rather than bypassing it; see [TypeSafe Jev Integration](../integrations/jev.md#the-app-owned-typesafeclient-bean).)
- **`./gradlew release` pushes via git CLI, not jgit** — axion-release's bundled jgit can't read OpenSSH-format keys, so `build.gradle.kts` clears the default push action and finalizes via a `gitPushRelease` Exec task calling `git push --follow-tags` (`repo://build.gradle.kts#L79-L90`). Don't replace this with raw axion auth config.
- **A stray git-lfs `pre-push` hook can block the release tag push** — a global `git lfs install` leaves a `pre-push` hook that runs `git lfs pre-push` even though this repo has no LFS content; it can intermittently fail with a locking-API error. Fix: `git config lfs.https://github.com/sbartram/myfeeder.git/info/lfs.locksverify false` (already set in this clone; re-apply after a fresh re-clone).
- **Clipboard API requires HTTPS**: the app is served over plain HTTP on the LAN, so `navigator.clipboard` is unavailable — clipboard actions fall back to `document.execCommand('copy')`.

See [Architecture Overview](../architecture/overview.md) for how the frontend build embeds into the backend jar, and [Raindrop Integration](../integrations/raindrop.md) for how the Raindrop token flows through `deploy.sh` into the Helm secret.
