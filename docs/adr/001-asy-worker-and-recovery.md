# ADR 001: Asynchronous worker and crash recovery

- **Status:** Accepted
- **Date:** 2026-12-28
- **Related:** [Architecture](../architecture.md) sections 1, 2.2, and 5; [Requirements](../requirements.md) sections 4 and 7

## Context

CSV processing must be submitted without holding an HTTP request open, and the worker must handle multiple jobs and recover from interruption. Files contain at least 100,000 rows, work is committed in batches, and every source row must have exactly one persisted outcome. The design uses SQLite `import_jobs` as the queue and stores uploaded files on disk by SHA-256. The target is one Node.js application using SQLite; no paid or separately operated infrastructure is required.

## Options

### A. In-process worker polling the database

The API process starts a background worker that polls `import_jobs` and atomically claims queued work. Job state and queue membership remain in SQLite. Claims use a UUID owner token, a 60-second lease, and a heartbeat every 15 seconds. The worker polls for expired leases and resumes from the last committed source row, up to three claims.

- **Advantages:** Reuses the existing database and deployment; no broker dependency; queue state survives process restarts.
- **Costs:** Worker availability is tied to the API process; CPU-heavy processing can compete with HTTP traffic; SQLite limits write concurrency; multiple API replicas require careful claim and lease coordination.

### B. Separate persistent queue

The API publishes jobs to an external durable broker, and an independently operated worker consumes them. The database remains the source of truth for user-visible status and imported outcomes.

- **Advantages:** Worker scaling and API scaling can be separated; broker-specific delivery, retry, and monitoring features may improve throughput and operations at larger scale.
- **Costs:** Adds infrastructure and operational work; requires a reliable transaction/outbox or reconciliation path between job creation in SQLite and queue publication; delivery remains at least once and still requires idempotent database writes.

## Decision

Choose **Option A** for the current project. Treat `import_jobs` as the durable queue and run a worker outside the HTTP request cycle in the Node process. A conditional `queued` to `processing` update claims a job, increments `attemptCount`, and sets `lockedBy`, `lockedUntil`, and `heartbeatAt`. SQLite's clock is used for lease comparisons and expirations.

Each batch transaction commits its records, row errors, counters, and `lastCommittedRow` together. Recovery streams the file and skips source rows through that checkpoint. Retried enrichment requests retain the same batch number and idempotency key. The token and unexpired lease are checked for heartbeats, batch commits, and terminal updates, fencing out workers that resume after losing ownership. Since the database transaction rolls back an interrupted batch, no staging cleanup is needed. After three claims, an expired job becomes final `failed` with `WORKER_CRASHED`; missing uploads continue to fail with `SOURCE_FILE_MISSING`.

A legacy `processing` row with no lease is failed as `WORKER_CRASHED`. Its pre-migration checkpoint is unknown, so replaying it could collide with already persisted row outcomes.

## Consequences and limits

- A process restart does not lose queued jobs, but processing pauses until the application and worker restart.
- The design supports the course workload and a single SQLite-backed deployment; it does not promise horizontal worker scaling or high availability.
- Lease and heartbeat defaults are 60 and 15 seconds; the heartbeat interval must be lower than the lease. A job receives at most three claims by default. These values are configurable through `WORKER_LEASE_MS`, `WORKER_HEARTBEAT_MS`, and `WORKER_MAX_ATTEMPTS`.
- Queue persistence does not make file storage durable: deployment must preserve `UPLOAD_DIR` across restarts. A queued job whose file is unavailable must fail visibly rather than appear complete.
- The optional completion webhook remains best effort and must not affect the import's final status.

## Verification

- Submit several jobs, including at least five concurrent jobs, and verify prompt `202` responses, single claims, progress, and terminal states.
- Terminate the worker during a batch, restart it, and verify that committed rows remain intact, the uncommitted batch is retried, counters match persisted outcomes, and no source row is duplicated or omitted.
- Simulate a stale worker continuing after recovery; verify its old token cannot commit a batch or change the terminal state.
- Expire a job at its attempt limit and verify it becomes `failed` with `WORKER_CRASHED`; run recovery more than once and verify it is idempotent.
- Exercise missing upload, enrichment timeout/exhausted retries, and unrecoverable processing failure; verify the job becomes `failed` and is excluded from reports.
- Repeat a submission and enrichment batch to verify existing upload idempotency and stable batch idempotency behavior.

