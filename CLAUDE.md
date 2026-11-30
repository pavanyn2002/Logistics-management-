# Logistics Management Platform

Transport operations platform for an asset-light Indian transport business (see `docs/PRD.md`).
Self-hosted on one VM with Docker Compose.

**After every code change, use the `ship-task` skill** (`.claude/skills/ship-task/SKILL.md`): it runs the
regression gate and records progress in `docs/PROGRESS.md`. Do not report work as done without it.

## Layout

| Path | What |
|---|---|
| `apps/api` | NestJS + Prisma API (PostgreSQL, Redis). Business rules as pure functions in `src/domain`, HTTP modules in `src/modules`, cross-cutting code in `src/common`. |
| `apps/web` | React + Vite single-page app: staff console, driver/supplier mobile view, public tracking page. |
| `deploy` | Production Docker Compose stack, nginx (TLS, edge rate limits), backup and TLS scripts. |
| `scripts/verify.sh` | The regression gate. |
| `docs` | PRD, TRD, COMPLIANCE (Indian regulations), PLAN, DEPLOY, PROGRESS. |

## Commands (run from the repository root)

```bash
docker compose -f deploy/docker-compose.dev.yml up -d   # local Postgres + Redis
cp apps/api/.env.example apps/api/.env                  # first time only
npm install
npm run migrate:deploy -w apps/api                      # apply migrations to the dev database
npm run dev -w apps/api                                 # API on :3000 (seeds admin from .env on first start)
npm run dev -w apps/web                                 # web on :5173, proxies /api to :3000

npm run verify                                          # full regression gate — must pass before every commit
npm run verify -- --fast                                # same, without browser smoke test and audit
npm test -w apps/api                                    # unit tests only
npm run test:e2e -w apps/api                            # API end-to-end tests (needs Postgres + Redis)
npm run migrate:dev -w apps/api -- --name <change>      # create a migration after editing schema.prisma
```

## Conventions that are easy to get wrong

- Money is integer paise; rates are basis points in the `Setting` table. No floats, no hard-coded rates.
- Routes are staff-only by default. `@Roles`, `@AnyUser` or `@Public` open them; driver/supplier routes must scope by `user.partyId`.
- Trip status changes go through `TripsService.move`; legal transitions are in `src/domain/trip-state.ts`.
- Ledger postings go through `FinanceService.post` and must balance.
- Versions are pinned deliberately: TypeScript 5.9, NestJS 11, Prisma 6. Upgrade them as their own task with the gate green before and after.
- The regulatory content in `docs/COMPLIANCE.md` is a working map, not legal advice; items marked "⚠ verify" are unconfirmed.
