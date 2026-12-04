---
name: ship-task
description: Use for EVERY code change in this repository — before starting a task, and again before committing or telling the user it is done. Picks the next task from docs/PROGRESS.md, enforces the build rules that prevent the bugs this codebase is prone to, runs the full regression gate (scripts/verify.sh), and records the result in docs/PROGRESS.md. Trigger on "next task", "continue", "implement", "fix", "add", "build", "done?", or any edit under apps/ or deploy/.
---

# Ship a task without breaking anything

This project handles money, legal compliance and personal data. A change is finished only when
the regression gate passes and the progress log says so. Follow the four stages in order.

## Stage 1 — Before writing code

1. Read `docs/PROGRESS.md`: the status table, **Known gaps**, and the **Bug log**.
2. Pick one task. If the user named one, use that; otherwise take the top item under **Next up**.
   One task = one requirement ID (or a small group) from `docs/PRD.md` section 5.
3. Write down, in your reply, the acceptance criteria as observable behaviour
   ("an OPS user gets 403 on …", "the ledger still balances after …"). These become tests.
4. Run `npm run verify -- --fast` first. If it is already red, stop and fix that before adding
   anything — never build on a failing gate.

## Stage 2 — While building

Follow `CLAUDE.md` for layout and commands. These rules exist because breaking them causes
real-world loss; each has a test that will catch you, but do not rely on that.

**Money**
- Amounts are integer paise (`Int`). Never floats, never rupees in the database.
- Rates are basis points and live in the `Setting` table (`src/domain/settings.ts`), never as literals in code.
- Every movement of money posts to the ledger through `FinanceService.post`, which refuses unbalanced entries.
  After any finance change, the trial balance must still report `balanced: true` in an end-to-end test.
- An issued invoice or approved settlement is never recalculated. Corrections are new entries.

**State and concurrency**
- A trip changes status only through `TripsService.move` (guarded `updateMany` on the old status).
  New statuses or transitions go in `src/domain/trip-state.ts` with unit tests for what is allowed AND what is refused.
- Anything two people could do at once (assign, pay, approve, number a document) needs a row lock,
  advisory lock or guarded update, plus a `Promise.all` test proving exactly one wins.
- Document numbers (LR, invoice, order, trip) come from `PrismaService.nextCounter` inside the same transaction.

**Compliance**
- Dispatch rules are rows in `ComplianceRule` evaluated by pure functions in `src/domain/compliance.ts`.
  A new legal requirement = a new check function + a default rule + unit tests for pass, fail and boundary.
- An unknown check must fail closed. Overrides need role ADMIN or COMPLIANCE, a reason, and are stored on the trip.
- Legal thresholds (e-way bill value, validity km/day, cash cap, TDS, GST) are settings. If a number
  comes from `docs/COMPLIANCE.md` and is marked "⚠ verify", keep it configurable and say so in PROGRESS.

**Access and privacy**
- Every route is staff-only unless it carries `@Public()`, `@Roles(...)` or `@AnyUser()`.
  A route opened to DRIVER or SUPPLIER must filter by `user.partyId` (see `TripsService.scope`) and
  must have a test where a different driver/supplier gets 403 or 404.
- Customer price is never sent to a driver or supplier; hire price is never sent to a driver who is not the supplier.
- Never return `bankAccountEnc`; never store a full Aadhaar number; add new secret field names to
  `SECRET_FIELDS` in `src/common/audit.interceptor.ts`.
- New personal data needs a line in the erasure path (`PartiesService.anonymise`) and the export path.

**Input and abuse**
- Every request body and query is a DTO class with `class-validator` rules; unknown fields are rejected globally.
- Anything that sends an SMS, checks a secret, or is public needs `@RateLimit(...)`.
  Count logged-in callers `by: 'user'` — mobile networks share one address among thousands of phones.
- Uploads go through `FilesController` (content sniffing, size cap). Never trust a client-supplied MIME type or filename.

**Database**
- Change `prisma/schema.prisma`, then `npm run migrate:dev -w apps/api -- --name <what_changed>`. Commit the
  generated migration. Never edit a migration that has been committed; add a new one.
- A migration must be safe on a database with data: no dropping columns that hold data, new required
  columns need a default.

**Frontend**
- All API calls go through the shared client (token refresh, error display). No inline styles or scripts that
  would violate the Content-Security-Policy in `deploy/nginx/headers.conf.template`.
- Every form disables its submit button while pending and shows the server's error message.

**Tests come with the change**
- Pure rule → unit test in `src/**/*.spec.ts`. Endpoint or flow → end-to-end test in `apps/api/test/*.e2e.ts`
  using the `World` builders. UI flow that staff or drivers depend on → extend `apps/web/e2e/smoke.mjs`.
- Fixing a bug: first write a test that fails because of the bug, then fix it. Add a row to the Bug log.
- Test the refusal as well as the success: wrong role, wrong owner, wrong state, bad input, repeated request.

## Stage 3 — The regression gate (after every task, no exceptions)

```bash
npm run verify
```

It runs, in order: services reachable → no `.only`/`.skip` → no secrets tracked → API typecheck →
migrations match schema → API unit tests → API end-to-end tests (real Postgres and Redis) → API build →
web typecheck → web unit tests → web build → browser smoke test of the whole order-to-cash journey →
dependency audit → compose file validation.

If anything fails:
- Read the failing output. Find the cause. Fix the code, or fix the test only if the test's expectation was wrong
  and you can say why.
- **Never** make the gate pass by deleting or skipping a test, loosening an assertion, raising a limit,
  adding `any`/`@ts-ignore`, or catching and ignoring an error. If you cannot fix it, stop and report it as broken.
- Re-run the full gate after the fix, not just the test that failed.

Then review your own diff (`git diff`) against the Stage 2 rules, line by line. Check specifically:
new route without a role decision; new `findMany` without scoping for non-staff; arithmetic on money
outside `src/domain/money.ts`; a status written with `update` instead of `move`; a secret in a log line
or error message; a hard-coded rate or threshold.

If the change touched `deploy/` or a Dockerfile, also build and start the stack and hit `/healthz` and
`/api/v1/health` through nginx (see `docs/DEPLOY.md`, "Testing the stack locally").

## Stage 4 — Record and commit

1. Update `docs/PROGRESS.md`:
   - Flip the requirement's row in the status table (`Not started` → `Partial` → `Done`) and name the test that proves it.
   - Move the task out of **Next up**; add anything you discovered to **Known gaps**.
   - Add any bug you found to the **Bug log** (what, cause, the regression test that now covers it).
   - Append one line to **Gate history**: date, commit, test counts, result.
   - `Done` means: built, tested for success and refusal, gate green. Anything less is `Partial` with a note saying what is missing.
2. If behaviour, configuration or deployment changed, update the matching doc (`docs/TRD.md`, `docs/DEPLOY.md`,
   `apps/api/.env.example`, `deploy/gen-env.sh`).
3. Commit with a message that says what changed and why. Push to the working branch.
4. Tell the user plainly: what was done, the gate result with counts, what is still not done, and anything
   that needs their decision. If the gate is red or a step was skipped, say that first.

## Never

- Report a task as done with a failing or un-run gate.
- Skip, disable or weaken a test to get green.
- Commit `.env` files, keys, or real customer data. Use the builders in `apps/api/test/helpers.ts` for test data.
- Change a legal number in `docs/COMPLIANCE.md` or the default settings from memory — cite the source in the doc.
- Run destructive database commands (`migrate reset`, `TRUNCATE`, `DROP`) against anything but a database whose
  name ends in `_test`, `_smoke`, `_shadow` or `_dev`.
