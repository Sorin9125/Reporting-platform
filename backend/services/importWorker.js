import { setTimeout as sleep } from "node:timers/promises";
import workerConfig from "../config/worker.js";
import { importJobModel } from "../models/index.js";
import withWriteLock from "../utils/writeLock.js";
import processImportJob from "./importProcessor.js";

// Takes the oldest queued job and marks it as processing. Resolves to null when
// the queue is empty. The status condition in the UPDATE makes the claim atomic:
// if another worker was faster, no row changes and the next job is tried.
const claimNextJob = async (shouldStop = () => false) => {
    for (;;) {
        if (shouldStop()) return null;
        const job = await importJobModel.findOne({
            where: { status: "queued" },
            attributes: ["id", "fileHash"],
            order: [["createdAt", "ASC"], ["id", "ASC"]],
            logging: false,
        });
        if (!job) return null;
        if (shouldStop()) return null;

        const startedAt = new Date();
        const [claimed] = await withWriteLock(() => importJobModel.update(
            { status: "processing", startedAt },
            { where: { id: job.id, status: "queued" }, logging: false },
        ));
        if (claimed === 1) {
            if (!shouldStop()) return job;
            // stop() may have been called while the claim UPDATE was in flight.
            // Return our unstarted claim to the queue before the loop exits.
            await withWriteLock(() => importJobModel.update(
                { status: "queued", startedAt: null },
                { where: { id: job.id, status: "processing", startedAt }, logging: false },
            ));
            return null;
        }
    }
};

// Starts the background worker (docs/architecture.md §1.1). It polls import_jobs
// and processes up to "concurrency" jobs at the same time, outside any HTTP
// request. Returns stop(), which resolves after the running jobs have finished.
const startImportWorker = ({
    pollMs = workerConfig.pollMs,
    concurrency = workerConfig.concurrency,
    processJob = processImportJob,
} = {}) => {
    const running = new Set();
    let stopped = false;
    let pause = new AbortController();

    const run = async (job) => {
        try {
            await processJob(job);
        } catch (error) {
            console.error(`Import job ${job.id} could not be updated:`, error);
        }
    };

    const fillFreeSlots = async () => {
        while (!stopped && running.size < concurrency) {
            const job = await claimNextJob(() => stopped);
            if (!job) return;
            const task = run(job).finally(() => {
                running.delete(task);
                // A slot is free: look for the next job without waiting.
                pause.abort();
            });
            running.add(task);
        }
    };

    const loop = async () => {
        while (!stopped) {
            pause = new AbortController();
            try {
                await fillFreeSlots();
            } catch (error) {
                console.error("Checking for queued imports failed:", error);
            }
            if (stopped) break;
            // Ends early, with an AbortError, when a job finishes or on stop().
            await sleep(pollMs, undefined, { signal: pause.signal }).catch(() => {});
        }
        await Promise.all(running);
    };

    const finished = loop();
    return () => {
        stopped = true;
        pause.abort();
        return finished;
    };
};

export { claimNextJob };
export default startImportWorker;
