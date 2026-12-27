---
type: Runbook
title: myfeeder Operations Runbook
description: Practical build, run, release, and deployment guidance for myfeeder — local dev commands, the Docker/Helm/k3s deployment pipeline, required secrets/env vars (including the Jev/TypeSafe API key), known infrastructure gotchas, and the Jev throttle/emergency-stop levers for production incidents.
resource: build.gradle.kts
tags: [operations, deployment, docker, helm, kubernetes, runbook, jev]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T15:14:37.474Z
sources:
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-2a9daaac1604f238ef4c63fb
    resource: repo://build.gradle.kts
  - id: openwiki-source-a2371d6362e5db4bc834ad03
    resource: repo://CLAUDE.md
  - id: openwiki-source-828d24ee9ccc8738afe410fb
    resource: repo://deploy.sh
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-e5dcb45322e31f835560b357
    resource: repo://helm/myfeeder/templates/app-deployment.yaml
  - id: openwiki-source-61633941f0ae598bce52a4cb
    resource: repo://helm/myfeeder/templates/app-secret.yaml
  - id: openwiki-source-2bb8ede863f7ef1dc40b6b9f
    resource: repo://helm/myfeeder/values.yaml
generated: { by: "openwiki/0.11.0", at: "2026-12-27T15:14:37.474Z" }
---

# Operations Runbook

myfeeder is a Spring Boot 4.0.8 app on Java 25 ([build.gradle.kts#L1-L15](../../build.gradle.kts#L1-L15)). This page covers local dev commands, the release/deploy pipeline, required secrets, scoring-incident levers, and known infrastructure gotchas.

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

`bootTestRun` loads `src/test/resources/application.yaml` (shadowing main), which is Jev-offline by design (no API key placeholder, `baseUrl` pointing at `http://127.0.0.1:9`); never export `SPRING_AI_TYPESAFE_*` or `SPRING_PROFILES_ACTIVE=dev` in the shell running `./gradlew test`, or the suite will call the billed Jev API.

## Release and deploy pipeline

"Cut a release" means, in this exact order ([build.gradle.kts#L82-L92](../../build.gradle.kts#L82-L92), [deploy.sh#L1-L32](../../deploy.sh#L1-L32)):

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

Ordering matters: `release` **before** `bootJar`, or the jar gets stamped `-SNAPSHOT`. Always pass `$VERSION` explicitly to `deploy.sh` — omitting it makes axion compute the *next* snapshot version, which won't match any pushed image.

- **Registry**: `registry.bartram.org/bartram/myfeeder`
- **Cluster**: k3s (`k3s-ansible` context), namespace `myfeeder`
- **Helm chart**: `helm/myfeeder/` — deploys the app + Redis; Postgres is external at `pg.bartram.org`
- **Image build**: Dockerfile-based (`eclipse-temurin:25-jre` runtime, non-root `appuser`), not Paketo buildpacks — see the Docker 29 gotcha below for why ([Dockerfile#L1-L22](../../Dockerfile#L1-L22)). `docker build` only packages `build/libs/*.jar`; the jar must already contain the embedded frontend (built via `./gradlew clean bootJar`, which chains `npmBuild` → `processResources`); the plain `jar` task is disabled so that glob stays unambiguous ([build.gradle.kts#L133-L140](../../build.gradle.kts#L133-L140)).
- **Secrets required for deploy** (`deploy.sh` → Helm `--set secrets.*` → the `*-secret` Secret → env vars on the container, [deploy.sh#L13-L32](../../deploy.sh#L13-L32), [helm/myfeeder/templates/app-secret.yaml#L1-L17](../../helm/myfeeder/templates/app-secret.yaml#L1-L17), [helm/myfeeder/templates/app-deployment.yaml#L29-L58](../../helm/myfeeder/templates/app-deployment.yaml#L29-L58)):
  - `MYFEEDER_PG_PASSWORD` and `MYFEEDER_ANTHROPIC_API_KEY` — hard requirements; `deploy.sh` has no fallback for either, so an unset value fails under `set -u`.
  - `MYFEEDER_RAINDROP_API_TOKEN` — optional; if unset, `deploy.sh` prints a warning and Raindrop stays disabled (see [Raindrop Integration](../integrations/raindrop.md)).
  - `MYFEEDER_TYPESAFE_API_KEY` — the Jev/TypeSafe interest-scoring API key; optional in the same way as Raindrop (`deploy.sh` warns and continues if unset), but production deployments should set it since a blank key just logs `TypeSafe Jev not configured; interest scoring disabled` rather than failing startup ([CLAUDE.md#L149-L149](../../CLAUDE.md#L149-L149)). See [Jev / TypeSafe Integration](../integrations/jev-typesafe.md) and [Interest Scoring Workflow](../workflows/interest-scoring.md) for how the key is consumed.

## Jev scoring incidents: throttle and emergency-stop levers

Two production levers exist for interest-scoring incidents (429s, breaker trips, runaway load), both documented alongside the Jev resilience design in `CLAUDE.md` ([CLAUDE.md#L155-L155](../../CLAUDE.md#L155-L155)):

1. **Throttle the sweep without a release** — lower the scoring sweep's batch size on the live Deployment:

   ```bash
   kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_INTEREST_SWEEPBATCHSIZE=<n>
   ```

   This restarts the pod with the overridden batch size. Once a durable value is chosen, land it in `myfeeder.interest.sweep-batch-size` in `application.yaml` and ship it through a normal release — then **remove the out-of-band override**:

   ```bash
   kubectl -n myfeeder set env deploy/myfeeder MYFEEDER_INTEREST_SWEEPBATCHSIZE-
   ```

   Skipping this cleanup step is a trap: a stale `kubectl set env` override is an out-of-band Deployment field that a subsequent `helm upgrade` three-way merge does not know to remove, so it can silently survive and keep overriding the new yaml value after the "real" fix is deployed.

2. **Emergency full stop for Jev calls** — redeploy with `MYFEEDER_TYPESAFE_API_KEY` unset (blank). The app-owned `TypeSafeClient` bean backs off when the key is blank rather than failing startup, so this cleanly disables all interest scoring without touching any other behavior.

Keep `myfeeder.interest.concurrency` at 1 and never re-enable the TypeSafe SDK's own retry layer when investigating these incidents — the single Resilience4j `jev` retry layer is deliberately the only retry, and stacking a second one multiplies 429s.

### Diagnosing a scoring incident

Jev's structured event log lines (retry attempts, retries exhausted, breaker state transitions — emitted by `config/JevEventLogging`) all carry the prefix `Jev ` ([CLAUDE.md#L151-L151](../../CLAUDE.md#L151-L151)). Grep them out of the running pod's logs:

```bash
kubectl -n myfeeder logs deploy/myfeeder | grep 'Jev '
```

This surfaces retry/backoff activity and circuit-breaker state changes without the message, body, or key ever appearing in the log line.

## OpenWiki maintenance

This repository's `openwiki/` docs are regenerated by a scheduled GitHub Actions workflow (`.github/workflows/openwiki-update.yml`), which runs weekly (`cron: "0 8 * * 0"`, Sundays at 08:00 UTC) or on manual `workflow_dispatch`, via `openwiki code --update --print`, opening a PR on branch `openwiki/update` that can touch `openwiki/`, `AGENTS.md`, and `CLAUDE.md` ([.github/workflows/openwiki-update.yml#L1-L45](../../.github/workflows/openwiki-update.yml#L1-L45)). Do not hand-edit generated pages under `openwiki/` outside of an explicit request — prefer changing source/docs and letting the next scheduled run regenerate these pages. `openwiki/INSTRUCTIONS.md` is the user-authored brief controlling scope/priorities for this wiki; it is not itself regenerated.

## Known infrastructure gotchas

(source: `CLAUDE.md`, kept current there — summarized here)

- **Docker 29 + containerd image store corrupts buildpack image exports** — pods failed to start with a wrong-diffID error. Root cause: Docker 29's containerd-backed image store mis-derives layer diffIDs on export for certain images (a known moby bug class), which strict consumers like k3s containerd reject. This is why the build moved from `bootBuildImage` (Paketo) to a plain `Dockerfile`. If you ever consider going back to buildpacks, re-read the full incident writeup in `CLAUDE.md` first — there's a documented emergency recovery procedure using `skopeo` if it recurs.
- **`pg.bartram.org` is split-horizon DNS** — only the LAN resolver (`192.168.44.6`) has the real record; public resolvers return nothing. k3s nodes must use the LAN resolver (configured via `k3s-ansible`'s `lan_dns_servers`), with a CoreDNS forward block routing `bartram.org` there. cert-manager bypasses this via `--dns01-recursive-nameservers-only` so ACME still resolves public records.
- **Helm `startupProbe` gates readiness/liveness** — `startupProbe` (5s × 60 = up to 5 min) must succeed before liveness/readiness probes run ([helm/myfeeder/values.yaml#L22-L30](../../helm/myfeeder/values.yaml#L22-L30), [helm/myfeeder/templates/app-deployment.yaml#L63-L80](../../helm/myfeeder/templates/app-deployment.yaml#L63-L80)). Configurable in `values.yaml` under `app.probes.{startup,readiness,liveness}`. Don't add `initialDelaySeconds` to the liveness probe — the startup probe is already the gate.
- **`imagePullPolicy`**: the chart defaults to `Always` ([helm/myfeeder/values.yaml#L5-L8](../../helm/myfeeder/values.yaml#L5-L8)) because SNAPSHOT tags get reused/stale under `IfNotPresent` during development; `IfNotPresent` is only safe with immutable release tags.
- **`MaxDirectMemorySize`**: the Helm chart hardcodes `JDK_JAVA_OPTIONS=-XX:MaxDirectMemorySize=64M` on the container ([helm/myfeeder/templates/app-deployment.yaml#L58-L61](../../helm/myfeeder/templates/app-deployment.yaml#L58-L61)), a holdover from when the old Paketo buildpack image hardcoded a far smaller 10M cap that starved Netty/Lettuce (Redis client). The current `eclipse-temurin:25-jre` image has container-aware defaults and doesn't strictly need the override, but the chart still sets it for tuning headroom — use `JDK_JAVA_OPTIONS`, not `_JAVA_OPTIONS`, if you need to change it.
- **Outbound `RestClient` User-Agent**: `config/RestClientConfig.java` registers a `RestClientCustomizer` setting `myfeeder/<version>` on all outbound calls — some CDNs (e.g. Vercel) rate-limit the default JDK/Reactor-Netty HTTP client user agent by returning HTTP 200 with a bogus body. Never construct a raw `RestClient.builder()` bypassing the auto-configured bean, or you'll lose this and get silently garbage responses instead of errors.
- **`./gradlew release` pushes via git CLI, not jgit** — axion-release's bundled jgit can't read OpenSSH-format keys, so `build.gradle.kts` clears the default push action and finalizes via a `gitPushRelease` Exec task calling `git push --follow-tags` ([build.gradle.kts#L82-L92](../../build.gradle.kts#L82-L92)). Don't replace this with raw axion auth config.
- **Clipboard API requires HTTPS**: the app is served over plain HTTP on the LAN, so `navigator.clipboard` is unavailable — clipboard actions fall back to `document.execCommand('copy')`.

See [Architecture Overview](../architecture/overview.md) for how the frontend build embeds into the backend jar, [Raindrop Integration](../integrations/raindrop.md) for how the Raindrop token flows through `deploy.sh` into the Helm secret, [Jev / TypeSafe Integration](../integrations/jev-typesafe.md) for the scoring client and resilience design behind the levers above, and [Interest Scoring Workflow](../workflows/interest-scoring.md) for the sweep/eligibility logic those levers throttle.
