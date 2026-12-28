import "./testEnv.js";
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import db from "../config/db.js";
import { userModel, importJobModel, importedRecordModel } from "../models/index.js";
import router from "../routes/index.js";
import migration from "../migrations/001-create-import-schema.js";
import addOriginalFilename from "../migrations/002-add-import-original-filename.js";
import addJobLifecycle from "../migrations/003-add-import-job-lifecycle.js";
import protectFinalStatus from "../migrations/004-protect-final-import-status.js";
import addReportingIndexes from "../migrations/005-add-reporting-indexes.js";

db.options.logging = false;
let server;
let baseUrl;
let sequence = 0;
let owner;
let other;
let admin;

const token = (user, role = user.role) => jwt.sign({ role }, process.env.JWT_SECRET, {
    algorithm: "HS256", subject: String(user.id), expiresIn: "1h",
});
const request = (user, path, role = user.role) => fetch(`${baseUrl}/api/reports${path}`, {
    headers: { Authorization: `Bearer ${token(user, role)}` },
});

const createUser = (role = "user") => userModel.create({
    firstName: "Report test", email: `report-${++sequence}@example.test`, passwordHash: "test-hash", role,
});
const createJob = (userId, status, suffix) => importJobModel.create({
    userId, fileHash: String(suffix).padStart(64, "a").slice(-64), status,
    totalRows: status === "completed" ? 2 : status === "partial" ? 2 : 1,
    importedRowCount: status === "completed" ? 2 : status === "partial" ? 1 : 0,
    errorRowCount: status === "partial" ? 1 : 0,
    createdAt: new Date(`2026-02-0${suffix}T12:00:00.000Z`),
});
const addRecord = (job, sourceRowNumber, payload) => importedRecordModel.create({
    importJobId: job.id, sourceRowNumber, payload,
});

before(async () => {
    await db.transaction(async (transaction) => {
        await migration.up({ sequelize: db, transaction });
        await addOriginalFilename.up({ sequelize: db, transaction });
        await addJobLifecycle.up({ sequelize: db, transaction });
        await protectFinalStatus.up({ sequelize: db, transaction });
        await addReportingIndexes.up({ sequelize: db, transaction });
    });
    const app = express();
    app.use("/api", router);
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
    await importJobModel.destroy({ where: {} });
    await userModel.destroy({ where: {} });
    sequence = 0;
    owner = await createUser();
    other = await createUser();
    admin = await createUser("admin");
    const completed = await createJob(owner.id, "completed", 1);
    const partial = await createJob(owner.id, "partial", 2);
    const failed = await createJob(owner.id, "failed", 3);
    const foreign = await createJob(other.id, "completed", 4);
    await addRecord(completed, 2, { externalId: "TX-1", date: "2026-02-01", category: "food", amount: 10, currency: "EUR", amountEur: 10 });
    await addRecord(completed, 3, { externalId: "TX-2", date: "2026-02-02", category: "food", amount: 20, currency: "EUR", amountEur: 20 });
    await addRecord(partial, 2, { externalId: "=1+1", date: "2026-02-02", category: "travel,local", amount: 5, currency: "RON", description: "line\nnext", amountEur: 1 });
    await addRecord(failed, 2, { externalId: "TX-FAILED", date: "2026-02-02", category: "food", amount: 900, currency: "EUR", amountEur: 900 });
    await addRecord(foreign, 2, { externalId: "TX-OTHER", date: "2026-02-02", category: "food", amount: 3, currency: "EUR", amountEur: 3 });
});

after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
});

test("aggregates use SQL groups, include only completed and partial rows, and scope by owner", async () => {
    const response = await request(owner, "/aggregates?groupBy=category");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { groupBy: "category", data: [
        { key: "food", count: 2, sumAmountEur: 30, avgAmountEur: 15 },
        { key: "travel,local", count: 1, sumAmountEur: 1, avgAmountEur: 1 },
    ] });
});

test("day and month groups and matching report filters use UTC ISO payload dates", async () => {
    const day = await (await request(owner, "/aggregates?groupBy=day&dateFrom=2026-02-02&currency=EUR")).json();
    assert.deepEqual(day.data, [{ key: "2026-02-02", count: 1, sumAmountEur: 20, avgAmountEur: 20 }]);
    const month = await (await request(owner, "/aggregates?groupBy=month&category=food")).json();
    assert.deepEqual(month.data, [{ key: "2026-02", count: 2, sumAmountEur: 30, avgAmountEur: 15 }]);
});

test("status aggregation includes all job states and admin user filtering is enforced", async () => {
    const own = await (await request(owner, "/aggregates?groupBy=status")).json();
    assert.deepEqual(own.data, [{ key: "completed", count: 1 }, { key: "failed", count: 1 }, { key: "partial", count: 1 }]);
    assert.equal((await request(owner, `/aggregates?groupBy=status&userId=${other.id}`)).status, 403);
    const all = await (await request(admin, "/aggregates?groupBy=status")).json();
    assert.equal(all.data.find(({ key }) => key === "completed").count, 2);
    const selected = await (await request(admin, `/aggregates?groupBy=status&userId=${other.id}`)).json();
    assert.deepEqual(selected.data, [{ key: "completed", count: 1 }]);
});

test("invalid filters, missing groupBy, and foreign job ids return consistent client errors", async () => {
    assert.equal((await request(owner, "/aggregates")).status, 400);
    assert.equal((await request(owner, "/aggregates?groupBy=unknown")).status, 400);
    assert.equal((await request(owner, "/aggregates?groupBy=day&dateFrom=2026-02-30")).status, 400);
    assert.equal((await request(owner, "/aggregates?groupBy=day&dateFrom=2026-03-01&dateTo=2026-02-01")).status, 400);
    assert.equal((await request(owner, "/aggregates?groupBy=day&importJobId=999999")).status, 404);
    const foreignJob = await importJobModel.findOne({ where: { userId: other.id } });
    assert.equal((await request(owner, `/aggregates?groupBy=day&importJobId=${foreignJob.id}`)).status, 404);
    const queued = await createJob(owner.id, "queued", 5);
    assert.equal((await request(owner, `/aggregates?groupBy=day&importJobId=${queued.id}`)).status, 409);
    assert.equal((await request(owner, `/export?importJobId=${queued.id}`)).status, 409);
});

test("JSON export streams the same owner-visible filter set and excludes failed jobs", async () => {
    const response = await request(owner, "/export?format=json&dateFrom=2026-02-02&currency=EUR");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /application\/json/);
    assert.match(response.headers.get("content-disposition"), /attachment; filename="report-.*\.json"/);
    const data = await response.json();
    assert.equal(data.length, 1);
    assert.deepEqual({ ...data[0], id: undefined, importJobId: undefined }, {
        id: undefined, importJobId: undefined, sourceRowNumber: 3,
        externalId: "TX-2", date: "2026-02-02", category: "food", amount: 20, currency: "EUR", description: "", amountEur: 20,
    });
    assert.ok(Number.isInteger(data[0].id));
    assert.ok(Number.isInteger(data[0].importJobId));
});

test("CSV export quotes special fields and neutralizes formula-like text", async () => {
    const response = await request(owner, "/export?format=csv&category=travel%2Clocal");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/csv/);
    const csv = await response.text();
    assert.ok(csv.startsWith("id,importJobId,sourceRowNumber"));
    assert.match(csv, /"'=1\+1"/);
    assert.match(csv, /"travel,local"/);
    assert.match(csv, /"line\nnext"/);
});

test("export rejects unsupported formats and non-admin cross-user filters", async () => {
    assert.equal((await request(owner, "/export?format=xml")).status, 400);
    assert.equal((await request(owner, "/export?userId=2")).status, 403);
});

test("DBP expression and keyset indexes appear in SQLite query plans", async () => {
    const plan = await db.query(`
        EXPLAIN QUERY PLAN
        SELECT id FROM imported_records
        WHERE importJobId = :jobId
          AND json_extract(payload, '$.category') = :category
          AND id > :afterId
        ORDER BY id ASC LIMIT 1000
    `, { replacements: { jobId: 1, category: "food", afterId: 0 } });
    const details = plan.flat().map((row) => row.detail ?? "").join(" ");
    assert.match(details, /imported_records_job_category_idx/);
});
