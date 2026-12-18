# Runbook: data corruption

Bad writes, a failed migration, or a database that will not start.

## Contain

1. **Stop writers** if corruption is ongoing: stop the web/worker process.
   Readers may continue against a snapshot.
2. **Take a backup before any repair.**
   `bun scripts/backup-postgres.mjs` (Linux host; writes a custom-format dump
   under `/mnt/data/backups/foundrysignal` and a `last-backup.json` marker).
   Never run a repair on the only copy.
3. Identify the blast radius: which tables, which tenants, since when. Prisma
   models are the map (`prisma/schema.prisma`).

## Diagnose

- Migration state: `bun x prisma migrate status`. A partially applied migration
  is the most common cause of a schema/data mismatch.
- Database health: can `psql` connect? Check the Postgres log, disk space, and
  the disk's own health. Do not run `prisma migrate reset` against anything
  that matters.
- Application writes: use `AuditEvent` and `createdAt`/`updatedAt` to bracket the
  bad window.

## Recover

- **Restore** to a separate database first, validate, then switch:
  `pg_restore --format=custom --no-owner -d <target> <dump>`.
  Point `DATABASE_URL` at the validated copy and restart.
- **Replay** only if the bad writes are identifiable and reversible in a
  transaction you have reviewed. Prefer restoring and re-applying good work.
- **Re-run migrations** with `bun x prisma migrate deploy` after the restore is in
  place. Never hand-edit `_prisma_migrations` without recording why.

## After

- Reconcile externally visible state that may have continued during the outage
  (payments via the billing intent watcher, pending onchain attestations and
  practice transfers by signature).
- Document the root cause, the exact restore point, and what was lost.
- Add a test or constraint that would have caught it.
