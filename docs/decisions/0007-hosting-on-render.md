# 0007: Host the API on Render, deploying from main

## Status
accepted

## Date
2026-12-01

## Context
"Natan chose Render (he has an account)." He created the Blueprint himself on 2026-12-01. On 2026-12-04 "Natan chose auto-deploy" (commit cd9b4a1). Sources: `docs/archive/progress-local-setup.md`, "Docker image and Render Blueprint", "Render is live"; commit cd9b4a1.

## Options considered
- Render: one Docker web service, Render Postgres 17, a 10 GB disk.
- Other hosts (not documented).

## Decision
We will host on Render from `render.yaml` and, since 2026-12-04, deploy every push to main once its checks pass (`autoDeployTrigger: checksPass`).

## Consequences
A merge to main is a production deploy and a short outage; migrations run in `preDeployCommand`. Details: "Production on Render" in `apps/api/README.md`.
