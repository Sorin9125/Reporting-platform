import "./testEnv.js";
import "./fileDbEnv.js";
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import express from "express";
import jwt from "jsonwebtoken";
import db from "../config/db.js";
import enrichmentConfig from "../config/enrichment.js";
import uploadConfig from "../config/upload.js";
import { userModel, importJobModel, importedRecordModel } from "../models/index.js";
import router from "../routes/index.js";
import createSimulator from "../simulator/app.js";
import processImportJob from "../services/importProcessor.js";
import startImportWorker, { claimNextJob } from "../services/importWorker.js";
import withWriteLock from "../utils/writeLock.js";
import migration from "../migrations/001-create-import-schema.js";
import addOriginalFilename from "../migrations/002-add-import-original-filename.js";
import addJobLifecycle from "../migrations/003-add-import-job-lifecycle.js";

db.options.logging = false;

const HEADER = "externalId,date,category,amount,currency,description";
const FINAL_STATES = new Set(["completed", "partial", "failed"]);

let apiServer;
let simulatorServer;
let baseUrl;
let user;
let sequence = 0;
// Idempotency-Key of every enrichment call.
let enrichmentCalls = [];
// Runs before the simulator answers; tests replace it to delay or fail calls.
let onEnrichment = (req, res, next) => next();

const listen = (app) => new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
});
const urlOf = (server) => `http://127.0.0.1:${server.address().port}`;
const close = (server) => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
});

const validRow = (overrides = {}) => Object.values({
    externalId: `TX-${++sequence}`, date: "2026-11-03", category: "Groceries",
    amount: "42.5", currency: "RON", description: "weekly shopping", ...overrides,
}).join(",");
const validRows = (count) => Array.from({ length: count }, () => validRow());
const authHeaders = (userId) => ({
    Authorization: `Bearer ${jwt.sign({ role: "user" }, process.env.JWT_SECRET, { subject: String(userId), expiresIn: "1h" })}`,
});
const csv = (rows, header = HEADER) => `${[header, ...rows].join("\n")}\n`;

const createUser = (overrides = {}) => userModel.create({
    firstName: "Test", email: `worker-${++sequence}@example.test`, passwordHash: "test-password-hash", ...overrides,
});

const createJob = async (content, overrides = {}) => {
    const fileHash = createHash("sha256").update(content).digest("hex");
    fs.writeFileSync(path.join(uploadConfig.uploadDir, `${fileHash}.csv`), content);
    return importJobModel.create({ userId: user.id, fileHash, ...overrides });
};

// Claims and processes one job, without the polling loop.
const importCsv = async (content, options) => {
    const { id } = await createJob(content);
    const job = await claimNextJob();
    assert.equal(job.id, id);
    await processImportJob(job, options);
    return importJobModel.findByPk(id);
};

const recordsOf = (jobId) => importedRecordModel.findAll({
    where: { importJobId: jobId }, order: [["sourceRowNumber", "ASC"]],
});

const waitFor = async (condition, message) => {
    const deadline = Date.now() + 10_000;
    while (!(await condition())) {
        if (Date.now() > deadline) assert.fail(`Timed out: ${message}`);
        await sleep(10);
    }
};
const waitForFinalStates = (ids) => waitFor(async () => {
    const jobs = await importJobModel.findAll({ where: { id: ids } });
    return jobs.every((job) => FINAL_STATES.has(job.status));
}, "jobs did not finish");

const getImport = (id, userId) => fetch(`${baseUrl}/api/imports/${id}`, {
    headers: userId === undefined ? {} : authHeaders(userId),
});

before(async () => {
    fs.mkdirSync(uploadConfig.uploadDir, { recursive: true });
    await db.transaction(async (transaction) => {
        await migration.up({ sequelize: db, transaction });
        await addOriginalFilename.up({ sequelize: db, transaction });
        await addJobLifecycle.up({ sequelize: db, transaction });
    });
    user = await createUser();

    const simulator = express();
    simulator.use((req, res, next) => {
        enrichmentCalls.push(req.get("Idempotency-Key"));
        return onEnrichment(req, res, next);
    }, createSimulator());
    simulatorServer = await listen(simulator);
    enrichmentConfig.baseUrl = urlOf(simulatorServer);
    enrichmentConfig.baseDelayMs = 1;

    const api = express();
    api.use("/api", router);
    apiServer = await listen(api);
    baseUrl = urlOf(apiServer);
});

beforeEach(async () => {
    enrichmentCalls = [];
    onEnrichment = (req, res, next) => next();
    await importJobModel.destroy({ where: {} });
});

after(async () => {
    await close(apiServer);
    await close(simulatorServer);
    await db.close();
    fs.rmSync(uploadConfig.uploadDir, { recursive: true, force: true });
    fs.rmSync(process.env.DB_STORAGE, { force: true });
});

test("a valid file is imported, enriched and marked completed", async () => {
    const job = await importCsv(csv([
        validRow({ externalId: "TX-A" }),
        validRow({ externalId: "TX-B", category: " Public  Transport ", amount: "10", currency: "EUR", description: "" }),
    ]));

    assert.equal(job.status, "completed");
    assert.deepEqual([job.totalRows, job.importedRowCount, job.errorRowCount], [2, 2, 0]);
    assert.equal(job.failureReason, null);
    assert.ok(job.startedAt <= job.finishedAt);
    const records = await recordsOf(job.id);
    assert.deepEqual(records.map(({ sourceRowNumber, payload }) => ({ sourceRowNumber, payload })), [
        {
            sourceRowNumber: 2,
            payload: {
                externalId: "TX-A", date: "2026-11-03", category: "groceries", amount: 42.5,
                currency: "RON", description: "weekly shopping", amountEur: 8.54,
            },
        },
        {
            sourceRowNumber: 3,
            payload: {
                externalId: "TX-B", date: "2026-11-03", category: "public transport", amount: 10,
                currency: "EUR", amountEur: 10,
            },
        },
    ]);
});

test("rows are saved in batches, each with its own enrichment call", async () => {
    const job = await importCsv(csv(validRows(25)), { batchSize: 10 });
    assert.equal(job.status, "completed");
    assert.equal(job.importedRowCount, 25);
    assert.deepEqual(enrichmentCalls, [1, 2, 3].map((batch) => `job-${job.id}-batch-${batch}`));
    const rowNumbers = (await recordsOf(job.id)).map((record) => record.sourceRowNumber);
    assert.deepEqual(rowNumbers, Array.from({ length: 25 }, (_, i) => i + 2));
});

test("quotes, line breaks, CRLF, a BOM, blank lines and reordered columns are understood", async () => {
    const content = "\uFEFFcurrency,amount,category,date,externalId,description\r\n" +
        'RON,1,food,2026-11-03,TX-1,"bread, milk\nand ""eggs"""\r\n' +
        "\r\n" +
        "RON,2,food,2026-11-03,TX-2,\r\n";
    const job = await importCsv(content);
    assert.equal(job.status, "completed");
    const records = await recordsOf(job.id);
    assert.deepEqual(records.map((record) => record.sourceRowNumber), [2, 4]);
    assert.equal(records[0].payload.description, 'bread, milk\nand "eggs"');
});

test("the description column is optional", async () => {
    const job = await importCsv("externalId,date,category,amount,currency\nTX-1,2026-11-03,food,1,RON\n");
    assert.equal(job.status, "completed");
});

const unreadableFiles = [
    { name: "a missing column", content: "externalId,date,category,amount\nTX-1,2026-11-03,food,1\n", reason: "INVALID_HEADER" },
    { name: "an unknown column", content: csv([], `${HEADER},extra`), reason: "INVALID_HEADER" },
    { name: "a duplicated column", content: csv([], `${HEADER},amount`), reason: "INVALID_HEADER" },
    { name: "only blank space", content: "\n", reason: "INVALID_HEADER" },
    { name: "a byte order mark only", content: "\uFEFF", reason: "INVALID_HEADER" },
    { name: "a header but no rows", content: csv([]), reason: "NO_DATA_ROWS" },
    { name: "an unclosed quote", content: csv(['TX-1,2026-11-03,"food,1,RON,']), reason: "INVALID_CSV" },
    { name: "an oversized row", content: csv([validRow({ description: "x".repeat(70_000) })]), reason: "INVALID_CSV" },
];
for (const { name, content, reason } of unreadableFiles) {
    test(`a file with ${name} fails with ${reason}`, async () => {
        const job = await importCsv(content);
        assert.equal(job.status, "failed");
        assert.equal(job.failureReason, reason);
        assert.ok(job.finishedAt);
        assert.equal(enrichmentCalls.length, 0);
    });
}

test("a job whose uploaded file is gone fails with SOURCE_FILE_MISSING", async () => {
    await importJobModel.create({ userId: user.id, fileHash: "d".repeat(64) });
    const job = await claimNextJob();
    await processImportJob(job);
    await job.reload({ attributes: ["status", "failureReason"] });
    assert.deepEqual([job.status, job.failureReason], ["failed", "SOURCE_FILE_MISSING"]);
});

const invalidRows = [
    { name: "an empty externalId", row: { externalId: "" } },
    { name: "an impossible date", row: { date: "2026-02-30" } },
    { name: "a date in another format", row: { date: "03.11.2026" } },
    { name: "an empty category", row: { category: " " } },
    { name: "a non-numeric amount", row: { amount: "12.5x" } },
    { name: "an invalid currency", row: { currency: "lei" } },
    { name: "a description that is too long", row: { description: "x".repeat(256) } },
    { name: "too many fields", row: { description: "a,b" } },
];
for (const { name, row } of invalidRows) {
    test(`until M2.5, a row with ${name} fails the job and never completes it`, async () => {
        const job = await importCsv(csv([validRow(), validRow(row)]));
        assert.equal(job.status, "failed");
        assert.equal(job.failureReason, "ROW_VALIDATION_FAILED");
        assert.equal(await importedRecordModel.count({ where: { importJobId: job.id } }), 0);
    });
}

test("until M2.5, a row rejected by the enrichment service fails the job", async () => {
    const job = await importCsv(csv([validRow(), validRow({ currency: "XYZ" })]));
    assert.deepEqual([job.status, job.failureReason], ["failed", "ENRICHMENT_REJECTED"]);
});

test("a failure in a later batch keeps earlier batches, and the counter matches them", async () => {
    onEnrichment = (req, res, next) => (req.get("Idempotency-Key").endsWith("batch-3") ? res.sendStatus(500) : next());
    const job = await importCsv(csv(validRows(25)), { batchSize: 10 });
    assert.deepEqual([job.status, job.failureReason], ["failed", "ENRICHMENT_UNAVAILABLE"]);
    assert.equal(job.totalRows, 25);
    assert.equal(job.importedRowCount, 20);
    assert.equal((await recordsOf(job.id)).length, 20);
});

test("a batch that cannot be saved is rolled back completely", async () => {
    const { id } = await createJob(csv(validRows(20)));
    // Takes the place of the last row of the second batch.
    await importedRecordModel.create({ importJobId: id, sourceRowNumber: 21, payload: {} });
    await processImportJob(await claimNextJob(), { batchSize: 10 });

    const job = await importJobModel.findByPk(id);
    assert.deepEqual([job.status, job.failureReason], ["failed", "INTERNAL_ERROR"]);
    assert.equal(job.importedRowCount, 10);
    const rowNumbers = (await recordsOf(id)).map((record) => record.sourceRowNumber);
    assert.deepEqual(rowNumbers, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 21]);
});

test("the database accepts a failure reason only on failed jobs", async () => {
    await assert.rejects(() => importJobModel.create({
        userId: user.id, fileHash: "e".repeat(64), failureReason: "INVALID_HEADER",
    }));
});

test("jobs are claimed oldest first", async () => {
    const newer = await createJob(csv(validRows(1)));
    const older = await createJob(csv(validRows(1)), { createdAt: new Date("2026-01-01") });
    assert.equal((await claimNextJob()).id, older.id);
    assert.equal((await claimNextJob()).id, newer.id);
    assert.equal(await claimNextJob(), null);
});

test("simultaneous claims never take the same job twice", async () => {
    const jobs = [await createJob(csv(validRows(1))), await createJob(csv(validRows(1)))];
    const claims = await Promise.all(Array.from({ length: 5 }, () => claimNextJob()));
    const claimedIds = claims.filter(Boolean).map((job) => job.id).sort((a, b) => a - b);
    assert.deepEqual(claimedIds, jobs.map((job) => job.id));
});

test("the write lock runs writes one at a time and survives a failed one", async () => {
    const events = [];
    const write = (name, fails) => withWriteLock(async () => {
        events.push(`${name} starts`);
        await sleep(5);
        events.push(`${name} ends`);
        if (fails) throw new Error(name);
        return name;
    });
    const results = await Promise.allSettled([write("a"), write("b", true), write("c")]);
    assert.deepEqual(events, ["a starts", "a ends", "b starts", "b ends", "c starts", "c ends"]);
    assert.deepEqual(results.map((result) => result.status), ["fulfilled", "rejected", "fulfilled"]);
});

test("the worker processes five jobs at the same time and continues after a failed one", async () => {
    const jobs = [];
    for (let i = 0; i < 5; i++) jobs.push(await createJob(csv(validRows(2500))));
    const broken = await createJob("wrong,header\n1,2\n", { createdAt: new Date("2026-01-01") });

    // The first call of each job waits until all five jobs have made one.
    const waiting = [];
    onEnrichment = (req, res, next) => {
        if (!req.get("Idempotency-Key").endsWith("batch-1")) return next();
        waiting.push(next);
        if (waiting.length === 5) waiting.forEach((resume) => resume());
        return undefined;
    };

    const stop = startImportWorker({ pollMs: 10, concurrency: 5 });
    const ids = [broken, ...jobs].map((job) => job.id);
    await waitForFinalStates(ids);
    await stop();

    const finished = await importJobModel.findAll({ where: { id: ids }, order: [["id", "ASC"]] });
    assert.deepEqual(finished.map((job) => job.status), [...Array(5).fill("completed"), "failed"]);
    assert.equal(await importedRecordModel.count(), 12_500);
});

test("the worker respects its concurrency limit and stop() waits for running jobs", async () => {
    for (let i = 0; i < 4; i++) await createJob(csv(validRows(1)));
    let running = 0;
    let highest = 0;
    let done = 0;
    const processJob = async () => {
        running++;
        highest = Math.max(highest, running);
        await sleep(30);
        running--;
        done++;
        if (done === 1) throw new Error("an unexpected error must not stop the worker");
    };

    const stop = startImportWorker({ pollMs: 10_000, concurrency: 2, processJob });
    await waitFor(() => done >= 2 && running > 0, "later jobs did not start when a slot became free");
    await stop();
    assert.equal(running, 0);
    assert.equal(highest, 2);
    assert.equal(done, 4);
});

test("upload answers 202 while an import is running, and the worker picks the new job up", async (t) => {
    const slow = await createJob(csv(validRows(1)));
    let release;
    onEnrichment = (req, res, next) => {
        if (req.get("Idempotency-Key") === `job-${slow.id}-batch-1`) release = next;
        else next();
    };
    const stop = startImportWorker({ pollMs: 10, concurrency: 2 });
    t.after(stop);
    await waitFor(() => release, "the first job did not reach the enrichment service");

    const form = new FormData();
    form.append("file", new Blob([csv(validRows(3))], { type: "text/csv" }), "new.csv");
    const response = await fetch(`${baseUrl}/api/imports`, {
        method: "POST", headers: authHeaders(user.id), body: form,
    });
    assert.equal(response.status, 202);
    const { id } = await response.json();
    await waitForFinalStates([id]);
    assert.equal((await (await getImport(slow.id, user.id)).json()).status, "processing");

    release();
    await waitForFinalStates([slow.id]);
    await stop();
    assert.equal((await (await getImport(id, user.id)).json()).status, "completed");
});

test("GET /api/imports/:id returns the status, counters and progress", async () => {
    const queued = await createJob(csv(validRows(1)));
    assert.equal((await (await getImport(queued.id, user.id)).json()).progress, 0);

    const job = await createJob(csv(validRows(2)), {
        status: "processing", totalRows: 100_000, importedRowCount: 35_000, errorRowCount: 61, startedAt: new Date(),
    });
    const response = await getImport(job.id, user.id);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.progress, 0.3506);
    assert.deepEqual(Object.keys(body).sort(), [
        "createdAt", "errorRowCount", "failureReason", "fileHash", "finishedAt", "id", "importedRowCount",
        "originalFilename", "progress", "startedAt", "status", "totalRows", "updatedAt", "userId",
    ]);
});

test("GET /api/imports/:id is limited to the owner and admins", async () => {
    const job = await createJob(csv(validRows(1)));
    const other = await createUser();
    const admin = await createUser({ role: "admin" });

    assert.equal((await getImport(job.id)).status, 401);
    assert.equal((await getImport(job.id, admin.id)).status, 200);
    const foreign = await getImport(job.id, other.id);
    const unknown = await getImport(999_999, other.id);
    assert.equal(foreign.status, 404);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await foreign.json(), await unknown.json());
    assert.equal((await getImport("abc", user.id)).status, 404);
});
