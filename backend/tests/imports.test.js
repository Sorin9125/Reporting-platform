import "./testEnv.js";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import db from "../config/db.js";
import uploadConfig from "../config/upload.js";
import { userModel, importJobModel } from "../models/index.js";
import router from "../routes/index.js";
import migration from "../migrations/001-create-import-schema.js";
import addOriginalFilename from "../migrations/002-add-import-original-filename.js";
import addJobLifecycle from "../migrations/003-add-import-job-lifecycle.js";
import protectFinalStatus from "../migrations/004-protect-final-import-status.js";
import addWorkerLeases from "../migrations/005-add-worker-leases.js";

db.options.logging = false;

let server;
let baseUrl;
let sequence = 0;

const sha256 = (content) => createHash("sha256").update(content).digest("hex");
const uniqueCsv = () => `externalId,date,category,amount,currency\nTX-${++sequence},2026-11-03,groceries,42.5,RON\n`;

async function createUser() {
    const key = `imports-${++sequence}`;
    return userModel.create({ firstName: "Test", email: `${key}@example.test`, passwordHash: "test-password-hash" });
}

const tokenFor = (userId, role = "user", expiresIn = "1h") => jwt.sign(
    { role }, process.env.JWT_SECRET, { algorithm: "HS256", subject: String(userId), expiresIn },
);

function upload(userId, content, { filename = "data.csv", type = "text/csv", field = "file" } = {}) {
    const form = new FormData();
    form.append(field, new Blob([content], { type }), filename);
    const headers = userId === undefined ? {} : { Authorization: `Bearer ${tokenFor(userId)}` };
    return fetch(`${baseUrl}/api/imports`, { method: "POST", headers, body: form });
}

const listImports = (userId, query = "") =>
    fetch(`${baseUrl}/api/imports${query}`, { headers: { Authorization: `Bearer ${tokenFor(userId)}` } });

const tempFilesLeft = () => fs.readdirSync(uploadConfig.uploadDir).filter((name) => name.endsWith(".tmp"));

before(async () => {
    await db.transaction(async (transaction) => {
        await migration.up({ sequelize: db, transaction });
        await addOriginalFilename.up({ sequelize: db, transaction });
        await addJobLifecycle.up({ sequelize: db, transaction });
        await protectFinalStatus.up({ sequelize: db, transaction });
        await addWorkerLeases.up({ sequelize: db, transaction });
    });
    const app = express();
    app.use("/api", router);
    await new Promise((resolve) => {
        server = app.listen(0, resolve);
    });
    baseUrl = `http://localhost:${server.address().port}`;
});

after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
    fs.rmSync(uploadConfig.uploadDir, { recursive: true, force: true });
});

test("POST /api/imports accepts a CSV with 202, a Location header and a queued job", async () => {
    const user = await createUser();
    const content = uniqueCsv();

    const response = await upload(user.id, content, { filename: "november.csv" });
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.equal(response.headers.get("location"), `/api/imports/${body.id}`);
    assert.equal(body.status, "queued");
    assert.equal(body.fileHash, sha256(content));
    assert.equal(body.originalFilename, "november.csv");
    assert.ok(body.createdAt);

    const job = await importJobModel.findByPk(body.id);
    assert.equal(job.userId, user.id);
    assert.equal(job.status, "queued");
    assert.equal(job.totalRows, 0);
});

test("the uploaded file is stored on disk under its SHA-256 and no temp file is left", async () => {
    const user = await createUser();
    const content = uniqueCsv();

    const response = await upload(user.id, content);
    assert.equal(response.status, 202);
    const storedPath = path.join(uploadConfig.uploadDir, `${sha256(content)}.csv`);
    assert.equal(fs.readFileSync(storedPath, "utf8"), content);
    assert.deepEqual(tempFilesLeft(), []);
});

test("uploading the same content again is rejected with 409 and the existing job", async () => {
    const user = await createUser();
    const content = uniqueCsv();

    const first = await (await upload(user.id, content)).json();
    // Same bytes under a different name are still the same import.
    const response = await upload(user.id, content, { filename: "renamed.csv" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
        error: {
            code: "DUPLICATE_IMPORT",
            message: "This file was already imported",
            details: { existingJobId: first.id, status: "queued" },
        },
    });
    assert.equal(await importJobModel.count({ where: { userId: user.id } }), 1);
    assert.ok(fs.existsSync(path.join(uploadConfig.uploadDir, `${sha256(content)}.csv`)));
    assert.deepEqual(tempFilesLeft(), []);
});

test("idempotency is per user: another user may import the same file", async () => {
    const owner = await createUser();
    const other = await createUser();
    const content = uniqueCsv();

    assert.equal((await upload(owner.id, content)).status, 202);
    assert.equal((await upload(other.id, content)).status, 202);
    assert.equal(await importJobModel.count({ where: { fileHash: sha256(content) } }), 2);
});

test("simultaneous identical uploads create exactly one job", async () => {
    const user = await createUser();
    const content = uniqueCsv();

    const responses = await Promise.all(Array.from({ length: 5 }, () => upload(user.id, content)));
    const statuses = responses.map((response) => response.status).sort();
    assert.deepEqual(statuses, [202, 409, 409, 409, 409]);
    assert.equal(await importJobModel.count({ where: { userId: user.id } }), 1);
    assert.deepEqual(tempFilesLeft(), []);
});

test("a file that is not a CSV is rejected with 415", async () => {
    const user = await createUser();
    const response = await upload(user.id, "hello", { filename: "notes.txt", type: "text/plain" });
    assert.equal(response.status, 415);
    assert.equal((await response.json()).error.code, "UNSUPPORTED_FILE_TYPE");
    assert.equal(await importJobModel.count({ where: { userId: user.id } }), 0);
});

test("a file over MAX_UPLOAD_MB is rejected with 413 and not kept", async () => {
    const user = await createUser();
    const tooBig = "a".repeat(uploadConfig.maxUploadBytes + 1);
    const response = await upload(user.id, tooBig);
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error.code, "FILE_TOO_LARGE");
    assert.equal(fs.existsSync(path.join(uploadConfig.uploadDir, `${sha256(tooBig)}.csv`)), false);
    assert.deepEqual(tempFilesLeft(), []);
    assert.equal(await importJobModel.count({ where: { userId: user.id } }), 0);
});

test("an empty file, a missing file field and a non-multipart body are rejected with 400", async () => {
    const user = await createUser();

    const empty = await upload(user.id, "");
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error.code, "VALIDATION_FAILED");

    const wrongField = await upload(user.id, uniqueCsv(), { field: "document" });
    assert.equal(wrongField.status, 400);
    assert.equal((await wrongField.json()).error.code, "VALIDATION_FAILED");

    const json = await fetch(`${baseUrl}/api/imports`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenFor(user.id)}`, "Content-Type": "application/json" },
        body: JSON.stringify({ file: "x" }),
    });
    assert.equal(json.status, 400);
    assert.equal((await json.json()).error.code, "VALIDATION_FAILED");

    assert.equal(await importJobModel.count({ where: { userId: user.id } }), 0);
    assert.deepEqual(tempFilesLeft(), []);
});

test("upload and history require an authenticated user", async () => {
    const noUser = await upload(undefined, uniqueCsv());
    assert.equal(noUser.status, 401);
    assert.equal((await noUser.json()).error.code, "UNAUTHENTICATED");

    const unknownUser = await upload(999999, uniqueCsv());
    assert.equal(unknownUser.status, 401);

    const history = await fetch(`${baseUrl}/api/imports`);
    assert.equal(history.status, 401);
});

test("protected imports reject signed tokens whose account does not exist", async () => {
    const response = await listImports(999999);
    assert.equal(response.status, 401);
});

test("GET /api/imports lists only the caller's own jobs, newest first, paginated", async () => {
    const user = await createUser();
    const other = await createUser();
    const ids = [];
    for (let i = 0; i < 3; i++) {
        ids.push((await (await upload(user.id, uniqueCsv())).json()).id);
    }
    await upload(other.id, uniqueCsv());

    const firstPage = await listImports(user.id, "?page=1&pageSize=2");
    assert.equal(firstPage.status, 200);
    const body = await firstPage.json();
    assert.deepEqual(body.pagination, { page: 1, pageSize: 2, total: 3, totalPages: 2 });
    assert.deepEqual(body.data.map((job) => job.id), [ids[2], ids[1]]);
    assert.ok(body.data.every((job) => job.userId === user.id));
    assert.deepEqual(Object.keys(body.data[0]).sort(), [
        "createdAt", "errorRowCount", "fileHash", "id", "importedRowCount",
        "originalFilename", "status", "totalRows", "updatedAt", "userId",
    ]);

    const secondPage = await (await listImports(user.id, "?page=2&pageSize=2")).json();
    assert.deepEqual(secondPage.data.map((job) => job.id), [ids[0]]);
});

test("GET /api/imports rejects invalid pagination parameters with 400", async () => {
    const user = await createUser();
    for (const query of ["?page=0", "?page=abc", "?pageSize=0", "?pageSize=101"]) {
        const response = await listImports(user.id, query);
        assert.equal(response.status, 400, query);
        assert.equal((await response.json()).error.code, "VALIDATION_FAILED");
    }
});
