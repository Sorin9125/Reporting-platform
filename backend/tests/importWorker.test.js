import "./testEnv.js";
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import express from "express";
import db from "../config/db.js";
import uploadConfig from "../config/upload.js";
import { importJobModel, importedRecordModel, rowErrorModel, userModel } from "../models/index.js";
import createSimulator from "../simulator/app.js";
import migration from "../migrations/001-create-import-schema.js";
import addOriginalFilename from "../migrations/002-add-import-original-filename.js";

db.options.logging = false;

let service;
let serviceUrl;
let serviceUnavailable = false;
let pollImports;
let sequence = 0;

const listen = (app) => new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
});
const close = (server) => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
});

before(async () => {
    await db.transaction(async (transaction) => {
        await migration.up({ sequelize: db, transaction });
        await addOriginalFilename.up({ sequelize: db, transaction });
    });
    await fs.mkdir(uploadConfig.uploadDir, { recursive: true });
    const app = express();
    app.use((req, res, next) => {
        if (serviceUnavailable) return res.sendStatus(503);
        next();
    });
    app.use(createSimulator());
    service = await listen(app);
    serviceUrl = `http://127.0.0.1:${service.address().port}`;
    process.env.ENRICHMENT_BASE_URL = serviceUrl;
    process.env.ENRICHMENT_MAX_RETRIES = "0";
    ({ pollImports } = await import("../services/importWorker.js"));
});

beforeEach(() => {
    serviceUnavailable = false;
});

after(async () => {
    await close(service);
    await db.close();
    await fs.rm(uploadConfig.uploadDir, { recursive: true, force: true });
});

async function createJob(csv) {
    const user = await userModel.create({
        firstName: "Worker Test",
        email: `worker-${++sequence}@example.test`,
        passwordHash: "test-password-hash",
    });
    const fileHash = createHash("sha256").update(csv).digest("hex");
    await fs.writeFile(path.join(uploadConfig.uploadDir, `${fileHash}.csv`), csv);
    const job = await importJobModel.create({ userId: user.id, fileHash, originalFilename: "worker-test.csv" });
    return job;
}

test("worker enriches valid rows and records invalid rows in a partial job", async () => {
    const rows = Array.from({ length: 10 }, (_, index) =>
        `TX-${index + 1},2026-11-03,Groceries,42.5,RON,"memo, ${index + 1}"`);
    rows[4] = "TX-5,2026-11-03,Groceries,not-a-number,RON,invalid amount";
    const job = await createJob(`externalId,date,category,amount,currency,description\n${rows.join("\n")}\n`);

    await pollImports();

    await job.reload();
    assert.equal(job.status, "partial");
    assert.equal(job.totalRows, 10);
    assert.equal(job.importedRowCount, 9);
    assert.equal(job.errorRowCount, 1);
    const records = await importedRecordModel.findAll({ where: { importJobId: job.id }, order: [["sourceRowNumber", "ASC"]], raw: true });
    const errors = await rowErrorModel.findAll({ where: { importJobId: job.id }, raw: true });
    assert.equal(records.length, 9);
    const firstPayload = JSON.parse(records[0].payload);
    assert.equal(firstPayload.amountEur, 8.54);
    assert.equal(firstPayload.category, "groceries");
    assert.equal(firstPayload.description, "memo, 1");
    assert.equal(errors[0].sourceRowNumber, 5);
    assert.equal(JSON.parse(errors[0].issues)[0].code, "NOT_A_NUMBER");
});

test("worker treats enrichment rejection as a row error", async () => {
    const job = await createJob("externalId,date,category,amount,currency\nTX-1,2026-11-03,Groceries,42.5,XYZ\n");

    await pollImports();

    await job.reload();
    assert.equal(job.status, "failed");
    assert.equal(job.totalRows, 1);
    assert.equal(job.importedRowCount, 0);
    assert.equal(job.errorRowCount, 1);
    const [error] = await rowErrorModel.findAll({ where: { importJobId: job.id }, raw: true });
    assert.equal(JSON.parse(error.issues)[0].code, "ENRICHMENT_REJECTED");
});

test("worker fails a job with no partial batch when enrichment stays unavailable", async () => {
    serviceUnavailable = true;
    const job = await createJob("externalId,date,category,amount,currency\nTX-1,2026-11-03,Groceries,42.5,RON\n");

    await pollImports();

    await job.reload();
    assert.equal(job.status, "failed");
    assert.equal(job.totalRows, 0);
    assert.equal(job.importedRowCount, 0);
    assert.equal(job.errorRowCount, 0);
    assert.equal(await importedRecordModel.count({ where: { importJobId: job.id } }), 0);
    assert.equal(await rowErrorModel.count({ where: { importJobId: job.id } }), 0);
});

test("worker fails jobs with an invalid header", async () => {
    const job = await createJob("wrong,header\nTX-1,42\n");

    await pollImports();

    await job.reload();
    assert.equal(job.status, "failed");
    assert.equal(job.totalRows, 0);
    assert.equal(await importedRecordModel.count({ where: { importJobId: job.id } }), 0);
});
