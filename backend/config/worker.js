import dotenv from "dotenv";
dotenv.config();

// The enrichment service accepts at most 1,000 rows per call (docs/architecture.md §6.1).
const MAX_BATCH_SIZE = 1000;

const pollMs = Number(process.env.WORKER_POLL_MS ?? 2000);
const batchSize = Number(process.env.WORKER_BATCH_SIZE ?? MAX_BATCH_SIZE);
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 5);

if (!Number.isInteger(pollMs) || pollMs <= 0) {
    throw new Error("WORKER_POLL_MS must be a positive integer");
}
if (!Number.isInteger(batchSize) || batchSize <= 0 || batchSize > MAX_BATCH_SIZE) {
    throw new Error(`WORKER_BATCH_SIZE must be an integer between 1 and ${MAX_BATCH_SIZE}`);
}
if (!Number.isInteger(concurrency) || concurrency <= 0) {
    throw new Error("WORKER_CONCURRENCY must be a positive integer");
}

// Settings of the import worker (docs/architecture.md §7).
const workerConfig = {
    // Wait between two checks for queued jobs.
    pollMs,
    // Rows per enrichment call and per database transaction.
    batchSize,
    // Jobs processed at the same time.
    concurrency,
};

export default workerConfig;
