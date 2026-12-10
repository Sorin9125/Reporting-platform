const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { ValidationError, UniqueConstraintError } = require("sequelize");

process.env.DB_NAME = "reporting_platform_test";
process.env.DB_USER = "";
process.env.DB_PASSWORD = "";
process.env.DB_STORAGE = ":memory:";

const db = require("../config/db");
db.options.logging = false;
const {
    userModel,
    importJobModel,
    importedRecordModel,
    rowErrorModel,
} = require("../models");
const migration = require("../migrations/001-create-import-schema");

let sequence = 0;
const nextKey = () => `test-${++sequence}`;

async function createUser(overrides = {}) {
    const key = nextKey();
    return userModel.create({
        firstName: "Test",
        email: `${key}@example.test`,
        passwordHash: "test-password-hash",
        ...overrides,
    });
}

async function createJob(userId, overrides = {}, options = {}) {
    return importJobModel.create({
        userId,
        fileHash: ("a".repeat(64 - sequence.toString().length)) + sequence,
        ...overrides,
    }, options);
}

const isDatabaseConstraintError = (error) =>
    error.name === "SequelizeUniqueConstraintError" ||
    error.name === "SequelizeDatabaseError" ||
    error.name === "SequelizeForeignKeyConstraintError";

before(async () => {
    await db.transaction((transaction) => migration.up({ sequelize: db, transaction }));
});

after(async () => {
    await db.close();
});

test("Users require a valid email, password hash, and supported role", async () => {
    const user = userModel.build({
        firstName: "Test",
        email: "valid@example.test",
        passwordHash: "hashed-value",
    });
    await user.validate();
    assert.equal(user.role, "user");

    await assert.rejects(
        () => userModel.build({
            firstName: "Test",
            email: "not-an-email",
            passwordHash: "hashed-value",
            role: "owner",
        }).validate(),
        ValidationError,
    );
});

test("ImportJobs validate SHA-256 hashes and lifecycle states", async () => {
    await importJobModel.build({
        userId: 1,
        fileHash: "a".repeat(64),
    }).validate();

    await assert.rejects(
        () => importJobModel.build({ userId: 1, fileHash: "not-a-hash", status: "done" }).validate(),
        ValidationError,
    );
});

test("ImportedRecords and RowErrors validate their row payloads", async () => {
    await importedRecordModel.build({
        importJobId: 1,
        sourceRowNumber: 1,
        payload: { amount: "10" },
    }).validate();
    await rowErrorModel.build({
        importJobId: 1,
        sourceRowNumber: 1,
        issues: [{ field: "amount", message: "Must be numeric" }],
    }).validate();

    await assert.rejects(
        () => importedRecordModel.build({ importJobId: 1, sourceRowNumber: 0, payload: [] }).validate(),
        ValidationError,
    );
    await assert.rejects(
        () => rowErrorModel.build({ importJobId: 1, sourceRowNumber: 1, issues: [] }).validate(),
        ValidationError,
    );
});

test("database enforces case-insensitive unique user email", async () => {
    const email = `${nextKey()}@example.test`;
    await createUser({ email });
    await assert.rejects(() => createUser({ email: email.toUpperCase() }), UniqueConstraintError);
});

test("database enforces per-user file idempotency", async () => {
    const user = await createUser();
    const fileHash = "b".repeat(64);
    await createJob(user.id, { fileHash });
    await assert.rejects(() => createJob(user.id, { fileHash }), UniqueConstraintError);
});

test("database rejects invalid terminal job counts and unknown states", async () => {
    const user = await createUser();
    await assert.rejects(() => createJob(user.id, {
        status: "completed",
        totalRows: 2,
        importedRowCount: 1,
    }), isDatabaseConstraintError);
    await assert.rejects(
        () => createJob(user.id, { status: "unknown" }, { validate: false }),
        isDatabaseConstraintError,
    );
});

test("database requires a real user for each import job", async () => {
    await assert.rejects(() => createJob(999999, {}), isDatabaseConstraintError);
});

test("database prevents a source row from being both imported and rejected", async () => {
    const user = await createUser();
    const job = await createJob(user.id, { totalRows: 1 });
    await importedRecordModel.create({
        importJobId: job.id,
        sourceRowNumber: 1,
        payload: { amount: "10" },
    });

    await assert.rejects(() => rowErrorModel.create({
        importJobId: job.id,
        sourceRowNumber: 1,
        issues: [{ field: "amount", message: "Invalid" }],
    }), isDatabaseConstraintError);
});

test("database cascades import job deletion to its records and row errors", async () => {
    const user = await createUser();
    const job = await createJob(user.id, { totalRows: 2 });
    await importedRecordModel.create({
        importJobId: job.id,
        sourceRowNumber: 1,
        payload: { amount: "10" },
    });
    await rowErrorModel.create({
        importJobId: job.id,
        sourceRowNumber: 2,
        issues: [{ field: "amount", message: "Invalid" }],
    });

    await job.destroy();
    assert.equal(await importedRecordModel.count({ where: { importJobId: job.id } }), 0);
    assert.equal(await rowErrorModel.count({ where: { importJobId: job.id } }), 0);
});
