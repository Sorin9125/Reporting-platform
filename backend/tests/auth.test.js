import "./testEnv.js";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import db from "../config/db.js";
import router from "../routes/index.js";
import { userModel, importJobModel } from "../models/index.js";
import migration from "../migrations/001-create-import-schema.js";
import addOriginalFilename from "../migrations/002-add-import-original-filename.js";
import addJobLifecycle from "../migrations/003-add-import-job-lifecycle.js";
import protectFinalStatus from "../migrations/004-protect-final-import-status.js";
import addWorkerLeases from "../migrations/005-add-worker-leases.js";

db.options.logging = false;
let server;
let baseUrl;
let sequence = 0;

const tokenFor = (id, role = "user", expiresIn = "1h", algorithm = "HS256") => jwt.sign(
    { role }, process.env.JWT_SECRET, { algorithm, subject: String(id), expiresIn },
);
const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });
const jsonOptions = (body, token) => ({
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? authHeaders(token) : {}) },
    body: JSON.stringify(body),
});

async function createUser(role = "user") {
    const n = ++sequence;
    return userModel.create({
        firstName: `Test ${n}`,
        email: `auth-${n}@example.test`,
        passwordHash: "not-used-for-auth-test",
        role,
    });
}

before(async () => {
    await db.transaction(async (transaction) => {
        await migration.up({ sequelize: db, transaction });
        await addOriginalFilename.up({ sequelize: db, transaction });
        await addJobLifecycle.up({ sequelize: db, transaction });
        await protectFinalStatus.up({ sequelize: db, transaction });
        await addWorkerLeases.up({ sequelize: db, transaction });
    });
    const app = express();
    app.use(express.json());
    app.use("/api", router);
    await new Promise((resolve) => { server = app.listen(0, resolve); });
    baseUrl = `http://localhost:${server.address().port}`;
});

after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
});

test("registration hashes passwords, ignores requested role and returns only safe profile fields", async () => {
    const response = await fetch(`${baseUrl}/api/auth/register`, jsonOptions({
        firstName: " Ana ", email: "ANA@example.test", password: "secure-password-1", role: "admin",
    }));
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["email", "firstName", "id", "role"]);
    assert.equal(body.role, "user");
    assert.equal(body.firstName, "Ana");
    assert.equal(body.email, "ana@example.test");
    const stored = await userModel.findByPk(body.id);
    assert.notEqual(stored.passwordHash, "secure-password-1");
    assert.match(stored.passwordHash, /^\$2[aby]\$/);
});

test("registration validates input and rejects duplicate email consistently", async () => {
    const invalid = await fetch(`${baseUrl}/api/auth/register`, jsonOptions({ firstName: "", email: "bad", password: "short" }));
    assert.equal(invalid.status, 400);
    const payload = { firstName: "Ana", email: "duplicate@example.test", password: "secure-password-1" };
    assert.equal((await fetch(`${baseUrl}/api/auth/register`, jsonOptions(payload))).status, 201);
    const duplicate = await fetch(`${baseUrl}/api/auth/register`, jsonOptions({ ...payload, email: "DUPLICATE@example.test" }));
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).error.code, "EMAIL_TAKEN");
});

test("login uses a generic credential error and /me returns a safe profile", async () => {
    const registration = await fetch(`${baseUrl}/api/auth/register`, jsonOptions({
        firstName: "Mina", email: "mina@example.test", password: "a-secure-password",
    }));
    const profile = await registration.json();
    const unknown = await fetch(`${baseUrl}/api/auth/login`, jsonOptions({ email: "unknown@example.test", password: "wrong-password" }));
    const wrong = await fetch(`${baseUrl}/api/auth/login`, jsonOptions({ email: profile.email, password: "wrong-password" }));
    assert.equal(unknown.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal((await unknown.json()).error.message, (await wrong.json()).error.message);

    const login = await fetch(`${baseUrl}/api/auth/login`, jsonOptions({ email: profile.email, password: "a-secure-password" }));
    assert.equal(login.status, 200);
    const body = await login.json();
    assert.ok(body.token);
    assert.deepEqual(Object.keys(body.user).sort(), ["email", "firstName", "id", "role"]);
    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders(body.token) });
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), body.user);
});

test("authentication rejects missing, malformed, expired, wrong-algorithm, and nonexistent-account tokens", async () => {
    const user = await createUser();
    const url = `${baseUrl}/api/auth/me`;
    const cases = [
        [undefined, "UNAUTHENTICATED"],
        ["not-a-token", "UNAUTHENTICATED"],
        [tokenFor(user.id, "user", "-1s"), "TOKEN_EXPIRED"],
        [tokenFor(user.id, "user", "1h", "HS384"), "UNAUTHENTICATED"],
        [tokenFor(999999), "UNAUTHENTICATED"],
    ];
    for (const [token, code] of cases) {
        const response = await fetch(url, { headers: token ? authHeaders(token) : {} });
        assert.equal(response.status, 401);
        assert.equal((await response.json()).error.code, code);
    }
});

test("regular user is forbidden from user listing and admin response excludes password hashes", async () => {
    const user = await createUser("user");
    const admin = await createUser("admin");
    const denied = await fetch(`${baseUrl}/api/users`, { headers: authHeaders(tokenFor(user.id)) });
    assert.equal(denied.status, 403);
    const allowed = await fetch(`${baseUrl}/api/users?page=1&pageSize=100`, { headers: authHeaders(tokenFor(admin.id)) });
    assert.equal(allowed.status, 200);
    const body = await allowed.json();
    assert.ok(body.data.some((item) => item.id === user.id));
    assert.ok(body.data.every((item) => !("passwordHash" in item)));
});

test("regular users cannot broaden import history and cannot discover another user's import", async () => {
    const owner = await createUser("user");
    const other = await createUser("user");
    const admin = await createUser("admin");
    const job = await importJobModel.create({ userId: owner.id, fileHash: `${String(++sequence).padStart(64, "0")}` });

    const foreign = await fetch(`${baseUrl}/api/imports/${job.id}`, { headers: authHeaders(tokenFor(other.id)) });
    assert.equal(foreign.status, 404);
    assert.equal((await foreign.json()).error.code, "NOT_FOUND");
    for (const suffix of ["/records", "/errors"]) {
        const hidden = await fetch(`${baseUrl}/api/imports/${job.id}${suffix}`, { headers: authHeaders(tokenFor(other.id)) });
        assert.equal(hidden.status, 404, suffix);
        assert.equal((await hidden.json()).error.code, "NOT_FOUND", suffix);
    }
    const own = await fetch(`${baseUrl}/api/imports/${job.id}`, { headers: authHeaders(tokenFor(owner.id)) });
    assert.equal(own.status, 200);
    for (const [suffix, status] of [["/records", 501], ["/errors", 200]]) {
        const readable = await fetch(`${baseUrl}/api/imports/${job.id}${suffix}`, { headers: authHeaders(tokenFor(owner.id)) });
        assert.equal(readable.status, status, suffix);
    }
    const adminRead = await fetch(`${baseUrl}/api/imports/${job.id}`, { headers: authHeaders(tokenFor(admin.id)) });
    assert.equal(adminRead.status, 200);

    const deniedFilter = await fetch(`${baseUrl}/api/imports?userId=${owner.id}`, { headers: authHeaders(tokenFor(other.id)) });
    assert.equal(deniedFilter.status, 403);
    const adminHistory = await fetch(`${baseUrl}/api/imports`, { headers: authHeaders(tokenFor(admin.id)) });
    assert.equal(adminHistory.status, 200);
    assert.ok((await adminHistory.json()).data.some((item) => item.id === job.id));

    await admin.update({ role: "user" });
    const demoted = await fetch(`${baseUrl}/api/users`, { headers: authHeaders(tokenFor(admin.id, "admin")) });
    assert.equal(demoted.status, 403);
});
