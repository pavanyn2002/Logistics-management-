# Logistics Management Platform

A transport operations platform for an asset-light Indian transport business: we take
loads from customers, source trucks and drivers either directly (owner-drivers) or
through agencies and fleet owners, and the platform runs the trip end to end — vehicle
sourcing with a compliance gate, trip tracking, documents, advances, settlements and
invoices. Intercity goods first; cabs and cars later.

It is self-hosted: one VM, Docker Compose, nginx in front.

## Documents

| Doc | What it answers |
|---|---|
| [docs/PRD.md](docs/PRD.md) | What we are building, for whom, and what each module must do |
| [docs/TRD.md](docs/TRD.md) | How it is built: architecture, data model, integrations, security |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md) | Indian regulations that apply and what the product does about each |
| [docs/PLAN.md](docs/PLAN.md) | Phases, timeline, team, registrations, risks |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Installing, securing, backing up and updating on your own VM |
| [docs/PROGRESS.md](docs/PROGRESS.md) | What is built, what is not, known gaps, and the regression gate history |

## Try it

```bash
# Production-style, on a VM with Docker:
cd deploy && ./gen-env.sh your.domain you@example.com && docker compose up -d --build

# Development:
docker compose -f deploy/docker-compose.dev.yml up -d
cp apps/api/.env.example apps/api/.env && npm install
npm run migrate:deploy -w apps/api
npm run dev -w apps/api      # API on :3000
npm run dev -w apps/web      # web on :5173
```

## Working on it

Every change ends with `npm run verify` (type checks, unit tests, end-to-end tests against a real
database, a browser test of the whole order-to-cash journey, dependency audit) and an update to
`docs/PROGRESS.md`. The procedure is in `.claude/skills/ship-task/SKILL.md`.
