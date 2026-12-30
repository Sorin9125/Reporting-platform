import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import enrichmentConfig from "../config/enrichment.js";
import uploadConfig from "../config/upload.js";
import { importJobModel, userModel } from "../models/index.js";
import processImportJob from "../services/importProcessor.js";
import createSimulator from "../simulator/app.js";
import writeCsvFile from "./csvGenerator.js";

const SEED_PASSWORD = "seed-password-123";
const USERS = [
    { firstName: "Admin", email: "admin@example.test", role: "admin" },
    { firstName: "Ana", email: "ana@example.test", role: "user" },
    { firstName: "Bogdan", email: "bogdan@example.test", role: "user" },
];

const FIRST_JOB_DATE = Date.UTC(2026, 10, 1, 9);
const DAY_MS = 24 * 60 * 60 * 1000;
const SECOND_MS = 1000;

// Fixed here, so the settings in .env cannot change the seeded data.
const IMPORT_OPTIONS = { batchSize: 1000, maxErrorRate: 0.1 };

// One job per state (docs/architecture.md §5), each with its own file.
const describeJobs = ({ largeRows, smallRows }) => [
    { email: "ana@example.test", name: "completed", rows: largeRows, errorRate: 0, status: "completed" },
    { email: "ana@example.test", name: "partial", rows: largeRows, errorRate: 0.1, status: "partial" },
    { email: "ana@example.test", name: "failed-threshold", rows: smallRows, errorRate: 0.2, status: "failed" },
    { email: "ana@example.test", name: "processing", rows: smallRows, errorRate: 0, status: "processing" },
    { email: "ana@example.test", name: "queued", rows: smallRows, errorRate: 0.05, status: "queued" },
    { email: "bogdan@example.test", name: "completed-other-user", rows: smallRows, errorRate: 0, status: "completed" },
];

const listen = (app) => new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve(server)));
});

// Runs a task with its own simulator in "ok" mode, on a free port.
const withSimulator = async (task) => {
    const server = await listen(createSimulator());
    const { baseUrl } = enrichmentConfig;
    enrichmentConfig.baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        return await task();
    } finally {
        enrichmentConfig.baseUrl = baseUrl;
        server.close();
        server.closeAllConnections();
    }
};

// Writes the file where an upload would put it: <UPLOAD_DIR>/<sha256>.csv.
const storeCsv = async (options) => {
    const tempPath = path.join(uploadConfig.uploadDir, `.seed-${process.pid}.tmp`);
    try {
        const { fileHash } = await writeCsvFile(tempPath, options);
        await fs.promises.rename(tempPath, path.join(uploadConfig.uploadDir, `${fileHash}.csv`));
        return fileHash;
    } finally {
        await fs.promises.rm(tempPath, { force: true });
    }
};

const createUsers = async () => {
    const passwordHash = await bcrypt.hash(SEED_PASSWORD, 12);
    const users = await userModel.bulkCreate(USERS.map((user) => ({ ...user, passwordHash })), { validate: true });
    return new Map(users.map((user) => [user.email, user.id]));
};

// silent keeps the given updatedAt; Sequelize would replace it with the current time.
const createJob = async ({ email, name, rows, errorRate, status }, index, userIds) => {
    const fileHash = await storeCsv({ rows, errorRate, seed: index + 1 });
    const createdAt = new Date(FIRST_JOB_DATE + index * DAY_MS);
    const startedAt = new Date(createdAt.getTime() + SECOND_MS);
    const lockedBy = status === "queued" ? null : randomUUID();
    const job = await importJobModel.create({
        userId: userIds.get(email),
        fileHash,
        originalFilename: `${name}.csv`,
        createdAt,
        updatedAt: createdAt,
        ...(status === "queued" ? {} : {
            status: "processing", startedAt, updatedAt: startedAt,
            lockedBy, lockedUntil: new Date(Date.now() + 60_000), heartbeatAt: new Date(), attemptCount: 1,
        }),
        // Interrupted after the counting pass, before the first batch.
        ...(status === "processing" ? { totalRows: rows } : {}),
    }, { silent: true });
    if (status === "queued" || status === "processing") return job;

    // The real import code decides the outcome, so the seeded rows are what an
    // uploaded file would give.
    await processImportJob(job, IMPORT_OPTIONS);
    await job.reload();
    if (job.status !== status) {
        throw new Error(`${name}.csv ended as ${job.status} (${job.failureReason ?? "no reason"}) instead of ${status}`);
    }
    // Fixed times instead of today's, so every seed gives the same history.
    const finishedAt = new Date(startedAt.getTime() + 60 * SECOND_MS);
    await importJobModel.update({ finishedAt, updatedAt: finishedAt }, { where: { id: job.id }, silent: true });
    return job.reload();
};

// Fills an empty, migrated database with users and one import job per state.
// Resolves to the created jobs.
const seedDatabase = async ({ largeRows = 100_000, smallRows = 5000 } = {}) => {
    if (await userModel.count() > 0) throw new Error("the database already has users; seed an empty one");

    fs.mkdirSync(uploadConfig.uploadDir, { recursive: true });
    const userIds = await createUsers();
    return withSimulator(async () => {
        const jobs = [];
        for (const [index, description] of describeJobs({ largeRows, smallRows }).entries()) {
            jobs.push(await createJob(description, index, userIds));
        }
        return jobs;
    });
};

export { SEED_PASSWORD, USERS };
export default seedDatabase;
