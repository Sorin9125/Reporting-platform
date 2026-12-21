# ADR 001: Asynchronous worker and crash recovery

- **Status:** Proposed
- **Date:** 2026-12-21
- **Related:** [Architecture](../architecture.md) sections 1, 2.2, and 5; [Requirements](../requirements.md) sections 4 and 7

## Context

CSV processing must be submitted without holding an HTTP request open, and the worker must handle multiple jobs and recover from interruption. Files contain at least 100,000 rows, work is committed in batches, and every source row must have exactly one persisted outcome. The current design uses SQLite `import_jobs` as the queue, stores uploaded files on disk by SHA-256, and plans `lockedBy` and `heartbeatAt` fields for recovery. The target is a single Node.js application using SQLite; no paid or separately operated infrastructure is required.

## Options

### A. In-process worker polling the database

The API process starts a background worker that polls `import_jobs` and atomically claims queued work, as shown in the architecture sketch. Job state and queue membership remain in SQLite. The architecture plans `lockedBy` and `heartbeatAt` fields for crash recovery, but does not yet define the heartbeat interval, lease duration, or exact reclaim protocol.

- **Advantages:** Reuses the existing database and deployment; no broker dependency; queue state survives process restarts.
- **Costs:** Worker availability is tied to the API process; CPU-heavy processing can compete with HTTP traffic; SQLite limits write concurrency; multiple API replicas require careful claim and lease coordination.

### B. Separate persistent queue

The API publishes jobs to an external durable broker, and an independently operated worker consumes them. The database remains the source of truth for user-visible status and imported outcomes.

- **Advantages:** Worker scaling and API scaling can be separated; broker-specific delivery, retry, and monitoring features may improve throughput and operations at larger scale.
- **Costs:** Adds infrastructure and operational work; requires a reliable transaction/outbox or reconciliation path between job creation in SQLite and queue publication; delivery remains at least once and still requires idempotent database writes.

## Decision

Recommend **Option A** for the current project, consistent with the architecture sketch and SQLite-backed queue. Treat `import_jobs` as the durable queue and run a worker outside the HTTP request cycle in the Node process. The documented conditional `queued` to `processing` update is the initial claim guard. M2.6 must define how `lockedBy` and `heartbeatAt` are updated and how expiry is decided; those details are not yet specified in the architecture.

Recovery must resume only when it can do so safely; the architecture does not yet specify the resume algorithm. The recommended implementation should use committed database state and the unique `(importJobId, sourceRowNumber)` constraints and cross-table triggers to preserve the one-outcome-per-row invariant. The worker must also confirm ownership when writing after a claim expires, so an old worker cannot race a recovery worker; the exact locking or fencing mechanism is an M2.6 implementation detail. Re-enrichment of a retried batch can use the documented stable enrichment idempotency key. Missing uploads and unrecoverable failures should end as `failed`, consistent with the requirements; the failure reason field is planned for M2.4/M2.5.

## Consequences and limits

- A process restart does not lose queued jobs, but processing pauses until the application and worker restart.
- The design supports the course workload and a single SQLite-backed deployment; it does not promise horizontal worker scaling or high availability.
- Heartbeat frequency and lease timeout are not set by the current docs. M2.6 should document and verify values against measured batch and enrichment durations; no maximum recovery-attempt policy is currently specified.
- Queue persistence does not make file storage durable: deployment must preserve `UPLOAD_DIR` across restarts. A queued job whose file is unavailable must fail visibly rather than appear complete.
- The optional completion webhook remains best effort and must not affect the import's final status.

## Verification

- Submit several jobs, including at least five concurrent jobs, and verify prompt `202` responses, single claims, progress, and terminal states.
- Terminate the worker during a batch, restart it, and verify that committed rows remain intact, uncommitted rows are safely retried, counters match persisted outcomes, and no source row is duplicated or omitted.
- Simulate a stale worker continuing after recovery; verify the chosen ownership mechanism prevents stale writes.
- Exercise missing upload, enrichment timeout/exhausted retries, and unrecoverable processing failure; verify the job becomes `failed` and is excluded from reports.
- Repeat a submission and enrichment batch to verify existing upload idempotency and stable batch idempotency behavior.

