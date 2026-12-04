# Releases, upgrades and rollback

PRD INS-2. Every install runs a tagged release. Upgrades take a backup first, apply migrations in place and wait until
the API answers from the new release. A failed upgrade prints the one command that puts the previous release and its
data back.

## Versions

- **Semantic versions**, tagged `vMAJOR.MINOR.PATCH` on the main branch. The root and both app `package.json` files
  carry the same version. `/api/v1/health` reports it, with the commit the image was built from:
  `{"status":"ok","db":true,"redis":true,"version":"0.2.0","commit":"3f2a9c1..."}`.
- **PATCH**: fixes only. No migration that changes or drops existing data.
- **MINOR**: new features. Migrations add tables, columns or values. Existing data keeps working, and the release
  before it can still run on the new schema until the next migration needs it.
- **MAJOR**: anything that needs the client to act (a setting to fill in, a provider to set up, an API change for
  platform clients). The upgrade notes in `CHANGELOG.md` say what.

## Cutting a release

1. The regression gate passes on the main branch (`npm run verify`).
2. Set the version in `package.json`, `apps/api/package.json` and `apps/web/package.json`.
3. Add the release to `CHANGELOG.md`. List any migration and say whether it can be rolled back without the backup.
4. Commit (`chore: release v0.2.0`), then tag: `git tag -a v0.2.0 -m "v0.2.0"`. Push the commit and the tag.

### Migration rules

- A migration never edits or deletes data that a running release reads. Deprecate first, remove in a later MAJOR.
- A migration that rewrites data (a backfill) is written to run twice safely, because a failed start runs it again.
- Migrations run when the API starts (`prisma migrate deploy`). A failed migration stops the API, so it never runs on
  a half-migrated schema.

## Upgrading an install

```bash
cd lms/deploy
./upgrade.sh v0.2.0
```

Run it as the user who owns the checkout, in the `docker` group. Do not use `sudo`: git refuses a repository owned
by someone else.

What it does:

1. Refuses if tracked files were changed by hand on the server, or if the tag does not exist.
2. Takes a backup (`backups/db-<stamp>.dump` and `files-<stamp>.tgz`) and stops if the backup fails.
3. Checks out the tag, builds it with `GIT_COMMIT` set, then starts it. The API applies pending migrations on start.
4. Waits for `/health` to answer `ok` (or `degraded`, which means only Redis is unwell) from the tag's commit. The
   wait is five minutes by default; set `HEALTH_WAIT_SECONDS` for a release whose migrations take longer.

On failure it says how to go back, depending on how far it got:

- **Before the new release started** (a failed build): the previous release is still running on its data. It prints
  `git checkout <previous> && GIT_COMMIT=<previous> docker compose up -d --build`. No data is lost.
- **After it started**: its migrations may have run. Look at `docker compose logs api` first. A slow migration may
  still be running, and running `./upgrade.sh <tag>` again keeps waiting. Only if the release is broken, use the
  printed `./rollback.sh <stamp> <previous commit>`.

**Running it again after a failure** carries on: it takes no second backup (the data may already be migrated),
builds and waits again. The backup to go back to is the one the first attempt printed.

Copy `deploy/backups/` off the server before an upgrade, as for every backup.

### The first move onto a tagged release

An install set up from the main branch before releases were tagged has no `upgrade.sh` yet. Move it once by hand:

```bash
cd lms && git fetch --tags && docker compose -f deploy/docker-compose.yml exec backup sh /usr/local/bin/backup.sh once
git checkout v0.1.0
cd deploy && GIT_COMMIT=$(git rev-parse HEAD) docker compose up -d --build
```

From then on, use `./upgrade.sh`.

## Rolling back

```bash
./rollback.sh 20261210-023000 3f2a9c1        # the command upgrade.sh printed; asks you to type ROLLBACK
```

1. It checks that the backup is whole, reading it inside the backup container (the backups belong to root).
2. It builds the previous release, so a failed build leaves the running install, and the checkout, as they were.
3. It stops the API. Then, in one database transaction, it empties the schema and restores the backup. Emptying the
   schema also removes tables a newer migration added, which would otherwise break the next upgrade. If the restore
   fails, the transaction is undone and the data stays as it was.
4. It restores the uploaded files and starts everything.
5. It waits for `/health` to answer from the previous commit. A release from before `/health` reported its commit
   counts once it answers.

**Everything written after the backup is lost:** orders, trips, payments and uploads. Before rolling back an install
that has taken real orders since the upgrade, export what you need, or fix forward with a PATCH release instead.

If an upgrade failed before its migrations ran (the build failed, say), going back needs no restore. Check out the
previous commit and run `GIT_COMMIT=$(git rev-parse HEAD) docker compose up -d --build`.

## Setting up an install

See `INSTALL.md`.
