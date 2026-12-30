import "./testEnv.js";
import "./fileDbEnv.js";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import db from "../config/db.js";
import enrichmentConfig from "../config/enrichment.js";
import uploadConfig from "../config/upload.js";
import { userModel, importJobModel, importedRecordModel, rowErrorModel } from "../models/index.js";
import writeCsvFile, { INVALID_ROWS, generateCsvLines } from "../seeds/csvGenerator.js";
import seedDatabase, { SEED_PASSWORD } from "../seeds/seedDatabase.js";
import readCsvRows from "../services/csvReader.js";
import parseImportRow from "../services/importRow.js";
import migration from "../migrations/001-create-import-schema.js";
import addOriginalFilename from "../migrations/002-add-import-original-filename.js";
import addJobLifecycle from "../migrations/003-add-import-job-lifecycle.js";
import protectFinalStatus from "../migrations/004-protect-final-import-status.js";
import addWorkerLeases from "../migrations/005-add-worker-leases.js";

db.options.logging = false;

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "reporting-platform-test-seed-"));
const generate = (options) => [...generateCsvLines(options)].join("");

// Generates a file and checks its rows with the import code. A currency the
// enrichment service rejects still passes here.
const readGenerated = async (options) => {
    const filePath = path.join(directory, "generated.csv");
    await writeCsvFile(filePath, options);
    const rows = [];
    for await (const row of readCsvRows(filePath)) rows.push(parseImportRow(row));
    return rows;
};
const isRejectedLater = ({ payload }) => payload?.currency === "JPY";

before(async () => {
    await db.transaction(async (transaction) => {
        await migration.up({ sequelize: db, transaction });
        await addOriginalFilename.up({ sequelize: db, transaction });
        await addJobLifecycle.up({ sequelize: db, transaction });
        await protectFinalStatus.up({ sequelize: db, transaction });
        await addWorkerLeases.up({ sequelize: db, transaction });
    });
});

after(async () => {
    await db.close();
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(uploadConfig.uploadDir, { recursive: true, force: true });
    fs.rmSync(process.env.DB_STORAGE, { force: true });
});

test("the same options give the same file, another seed gives another one", () => {
    const options = { rows: 500, errorRate: 0.1, seed: 7 };
    assert.equal(generate(options), generate(options));
    assert.notEqual(generate(options), generate({ ...options, seed: 8 }));
});

test("the generated data does not change between versions", () => {
    // Fails when the generator changes. Datasets recorded in docs/capacity.md
    // are then no longer reproducible, so update the hash only on purpose.
    const hash = createHash("sha256").update(generate({ rows: 1000, errorRate: 0.1, seed: 1 })).digest("hex");
    assert.equal(hash, "2afaefbcc69b947f857501cfbd9b308447ca3fa84203c9d4154faf99459d4771");
});

test("the returned hash and size describe the written file", async () => {
    const filePath = path.join(directory, "hash.csv");
    const { fileHash, size, invalidRows } = await writeCsvFile(filePath, { rows: 200, errorRate: 0.05, seed: 3 });
    const content = fs.readFileSync(filePath);
    assert.equal(fileHash, createHash("sha256").update(content).digest("hex"));
    assert.equal(size, content.length);
    assert.equal(invalidRows, 10);
});

for (const { errorRate, invalid } of [
    { errorRate: 0, invalid: 0 },
    { errorRate: 0.1, invalid: 200 },
    { errorRate: 0.105, invalid: 210 },
    { errorRate: 1, invalid: 2000 },
]) {
    test(`an error rate of ${errorRate} gives exactly ${invalid} invalid rows of 2000`, async () => {
        const rows = await readGenerated({ rows: 2000, errorRate, seed: 5 });
        assert.equal(rows.length, 2000);
        assert.equal(rows.filter((row) => row.issues || isRejectedLater(row)).length, invalid);
    });
}

test("valid rows have unique external ids", async () => {
    const rows = await readGenerated({ rows: 2000, seed: 5 });
    assert.equal(new Set(rows.map((row) => row.payload.externalId)).size, 2000);
});

test("invalid rows have the problems they were made for", async () => {
    const rows = await readGenerated({ rows: INVALID_ROWS.length, errorRate: 1, seed: 1 });
    const codes = rows.map((row) => row.issues?.map((issue) => issue.code) ?? ["ENRICHMENT_REJECTED"]);
    assert.deepEqual(codes, INVALID_ROWS.map((invalidRow) => invalidRow.codes));
});

test("invalid options are refused", () => {
    for (const options of [{ rows: 0 }, { rows: 1.5 }, { rows: 1, errorRate: 1.1 }, { rows: 1, errorRate: Number.NaN }, { rows: 1, seed: -1 }]) {
        assert.throws(() => generate(options), /must be/);
    }
});

test("the seed creates users and one job per state, and refuses a second run", async () => {
    const { baseUrl } = enrichmentConfig;
    const jobs = await seedDatabase({ largeRows: 2000, smallRows: 100 });
    assert.equal(enrichmentConfig.baseUrl, baseUrl);

    assert.deepEqual(jobs.map((job) => [job.originalFilename, job.status, job.totalRows, job.importedRowCount, job.errorRowCount]), [
        ["completed.csv", "completed", 2000, 2000, 0],
        ["partial.csv", "partial", 2000, 1800, 200],
        ["failed-threshold.csv", "failed", 100, 80, 20],
        ["processing.csv", "processing", 100, 0, 0],
        ["queued.csv", "queued", 0, 0, 0],
        ["completed-other-user.csv", "completed", 100, 100, 0],
    ]);
    assert.equal(jobs[2].failureReason, "ERROR_THRESHOLD_EXCEEDED");
    for (const job of jobs) {
        assert.equal(await importedRecordModel.count({ where: { importJobId: job.id } }), job.importedRowCount);
        assert.equal(await rowErrorModel.count({ where: { importJobId: job.id } }), job.errorRowCount);
        assert.ok(fs.existsSync(path.join(uploadConfig.uploadDir, `${job.fileHash}.csv`)));
    }
    assert.equal(jobs[0].createdAt.toISOString(), "2026-11-01T09:00:00.000Z");
    assert.equal(jobs[0].finishedAt.toISOString(), "2026-11-01T09:01:01.000Z");
    assert.deepEqual([jobs[0], jobs[3], jobs[4]].map((job) => job.updatedAt.toISOString()), [
        "2026-11-01T09:01:01.000Z", "2026-11-04T09:00:01.000Z", "2026-11-05T09:00:00.000Z",
    ]);

    // Every kind of invalid row reached the database, enrichment rejections too.
    const errors = await rowErrorModel.findAll({ where: { importJobId: jobs[1].id } });
    const codes = new Set(errors.flatMap((error) => error.issues.map((issue) => issue.code)));
    assert.deepEqual([...codes].sort(), [...new Set(INVALID_ROWS.flatMap((invalidRow) => invalidRow.codes))].sort());

    const users = await userModel.findAll({ order: [["id", "ASC"]] });
    assert.deepEqual(users.map((user) => user.role), ["admin", "user", "user"]);
    assert.ok(await bcrypt.compare(SEED_PASSWORD, users[0].passwordHash));

    await assert.rejects(seedDatabase(), /already has users/);
    assert.equal(await importJobModel.count(), jobs.length);
});
