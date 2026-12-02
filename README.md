# Logistics Management Platform

A logistics platform for goods transport, installed separately for each client company (the client
is the operator and transporter of record). Orders come in through channels the operator switches on
in admin — platform API with webhooks (first: the construction-materials marketplace), customer
self-booking (Porter-style), and the staff console — and are fulfilled by own onboarded drivers,
agencies and fleet owners, or third-party carriers through their APIs. The platform runs the trip end
to end: dispatch with a compliance gate, live tracking, documents, cash and advances, settlements and
invoices. Release 0 (built) is the intercity full-truck-load back office; release 1 is the Bengaluru
same-city pilot (`docs/PLAN.md` §0). Goods only.

It is self-hosted: one VM, Docker Compose, nginx in front.

## Documents

| Doc | What it answers |
|---|---|
| [docs/PRD.md](docs/PRD.md) | What we are building, for whom, and what each module must do |
| [docs/TRD.md](docs/TRD.md) | How it is built: architecture, data model, integrations, security |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md) | Indian regulations that apply and what the product does about each |
| [docs/PLAN.md](docs/PLAN.md) | Phases, timeline, team, registrations, risks |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Installing, securing, backing up and updating on your own VM |
| [docs/PLATFORM_API.md](docs/PLATFORM_API.md) | How an e-commerce site or marketplace books through the API |
| [docs/BUNDLE.md](docs/BUNDLE.md) | Selling it alone or bundled with the materials marketplace and the projects platform |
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
