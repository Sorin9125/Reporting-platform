import { randomUUID } from "node:crypto";
import { QueryTypes, literal } from "sequelize";
import { setTimeout as sleep } from "node:timers/promises";
import workerConfig from "../config/worker.js";
import { importJobModel } from "../models/index.js";
import withWriteLock from "../utils/writeLock.js";
import processImportJob from "./importProcessor.js";

const leaseLiteral = () => literal(`datetime('now', '+${Math.ceil(workerConfig.leaseMs / 1000)} seconds')`);

// Reconcile expired leases idempotently. Batch writes are transactions, so the
// persisted counters and lastCommittedRow are the authoritative resume point.
const recoverExpiredJobs = async ({ maxAttempts = workerConfig.maxAttempts } = {}) => withWriteLock(async () => {
    const sequelize = importJobModel.sequelize;
    await sequelize.query(`
        UPDATE import_jobs SET status = 'failed', failureReason = 'WORKER_CRASHED',
            finishedAt = CURRENT_TIMESTAMP, lockedBy = NULL, lockedUntil = NULL, heartbeatAt = NULL
        WHERE status = 'processing' AND (lockedUntil IS NULL OR
            (datetime(lockedUntil) <= datetime('now') AND attemptCount >= :maxAttempts))
    `, { replacements: { maxAttempts }, logging: false });
    const recoveredCount = await sequelize.query(`
        UPDATE import_jobs SET status = 'queued', lockedBy = NULL, lockedUntil = NULL, heartbeatAt = NULL
        WHERE status = 'processing' AND datetime(lockedUntil) <= datetime('now') AND attemptCount < :maxAttempts
    `, { replacements: { maxAttempts }, type: QueryTypes.BULKUPDATE, logging: false });
    return recoveredCount;
});

// A random per-claim owner is also the fencing token. Every write and terminal
// transition checks it, so a worker that wakes after lease loss cannot commit.
const claimNextJob = async (shouldStop = () => false) => {
    if (shouldStop()) return null;
    await recoverExpiredJobs();
    for (;;) {
        if (shouldStop()) return null;
        const job = await importJobModel.findOne({
            where: { status: "queued" }, attributes: ["id", "fileHash", "lastCommittedRow", "importedRowCount", "errorRowCount", "totalRows", "attemptCount"],
            order: [["createdAt", "ASC"], ["id", "ASC"]], logging: false,
        });
        if (!job) return null;
        const lockedBy = randomUUID();
        const [claimed] = await withWriteLock(() => importJobModel.update({
            status: "processing", lockedBy, lockedUntil: leaseLiteral(), heartbeatAt: literal("CURRENT_TIMESTAMP"),
            startedAt: literal("COALESCE(startedAt, CURRENT_TIMESTAMP)"), attemptCount: literal('"attemptCount" + 1'),
        }, { where: { id: job.id, status: "queued" }, logging: false }));
        if (claimed === 1) {
            if (shouldStop()) {
                // stop() may run while the lease claim is in flight. Fence the
                // rollback with lockedBy so only this unstarted claim is reset.
                await withWriteLock(() => importJobModel.update({
                    status: "queued", lockedBy: null, lockedUntil: null, heartbeatAt: null,
                    attemptCount: job.attemptCount,
                }, { where: { id: job.id, status: "processing", lockedBy }, logging: false }));
                return null;
            }
            job.lockedBy = lockedBy;
            job.attemptCount += 1;
            return job;
        }
    }
};

const startImportWorker = ({ pollMs = workerConfig.pollMs, concurrency = workerConfig.concurrency, processJob = processImportJob } = {}) => {
    const running = new Set();
    const stopController = new AbortController();
    const isStopped = () => stopController.signal.aborted;
    let pause = new AbortController();
    const run = async (job) => {
        try { await processJob(job); }
        catch (error) { console.error(`Import job ${job.id} could not be updated:`, error); }
    };
    const fillFreeSlots = async () => {
        while (!isStopped() && running.size < concurrency) {
            const job = await claimNextJob(isStopped);
            if (!job) return;
            const task = run(job).finally(() => { running.delete(task); pause.abort(); });
            running.add(task);
        }
    };
    const loop = async () => {
        while (!isStopped()) {
            pause = new AbortController();
            try { await fillFreeSlots(); }
            catch (error) { console.error("Checking for queued imports failed:", error); }
            if (!isStopped()) await sleep(pollMs, undefined, { signal: pause.signal }).catch(() => {});
        }
        await Promise.all(running);
    };
    const finished = loop();
    return () => { stopController.abort(); pause.abort(); return finished; };
};

export { claimNextJob, recoverExpiredJobs };
export default startImportWorker;
