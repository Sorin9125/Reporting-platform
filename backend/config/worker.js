import dotenv from "dotenv";
dotenv.config();

// The enrichment service accepts at most 1,000 rows per call (docs/architecture.md §6.1).
const MAX_BATCH_SIZE = 1000;

const pollMs = Number(process.env.WORKER_POLL_MS ?? 2000);
const batchSize = Number(process.env.WORKER_BATCH_SIZE ?? MAX_BATCH_SIZE);
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 5);
const leaseMs = Number(process.env.WORKER_LEASE_MS ?? 60_000);
const heartbeatMs = Number(process.env.WORKER_HEARTBEAT_MS ?? 15_000);
const maxAttempts = Number(process.env.WORKER_MAX_ATTEMPTS ?? 3);
const maxErrorRate = process.env.MAX_ERROR_RATE ?? "0.10";

if (!Number.isInteger(pollMs) || pollMs <= 0) {
    throw new Error("WORKER_POLL_MS must be a positive integer");
}
if (!Number.isInteger(batchSize) || batchSize <= 0 || batchSize > MAX_BATCH_SIZE) {
    throw new Error(`WORKER_BATCH_SIZE must be an integer between 1 and ${MAX_BATCH_SIZE}`);
}
if (!Number.isInteger(concurrency) || concurrency <= 0) {
    throw new Error("WORKER_CONCURRENCY must be a positive integer");
}
if (!Number.isInteger(leaseMs) || leaseMs <= 0) throw new Error("WORKER_LEASE_MS must be a positive integer");
if (!Number.isInteger(heartbeatMs) || heartbeatMs <= 0 || heartbeatMs >= leaseMs) {
    throw new Error("WORKER_HEARTBEAT_MS must be positive and shorter than WORKER_LEASE_MS");
}
if (!Number.isInteger(maxAttempts) || maxAttempts <= 0) throw new Error("WORKER_MAX_ATTEMPTS must be a positive integer");
// Checked as text: Number("") is 0, which would fail every job with an invalid row.
if (!/^(0(\.\d+)?|1(\.0+)?)$/.test(maxErrorRate)) {
    throw new Error("MAX_ERROR_RATE must be a number between 0 and 1, such as 0.10");
}

// Settings of the import worker (docs/architecture.md §7).
const workerConfig = {
    // Wait between two checks for queued jobs.
    pollMs,
    // Rows per enrichment call and per database transaction.
    batchSize,
    // Jobs processed at the same time.
    concurrency,
    leaseMs,
    heartbeatMs,
    maxAttempts,
    // Highest share of invalid rows a job may have and still end as partial.
    maxErrorRate: Number(maxErrorRate),
};

export default workerConfig;

