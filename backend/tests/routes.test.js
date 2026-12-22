import "./testEnv.js";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import db from "../config/db.js";
import router from "../routes/index.js";

db.options.logging = false;

const protectedPaths = [
    ["GET", "/api/auth/me"],
    ["GET", "/api/imports/42"],
    ["GET", "/api/imports/42/records"],
    ["GET", "/api/imports/42/errors"],
    ["GET", "/api/reports/aggregates"],
    ["GET", "/api/reports/export"],
    ["GET", "/api/users"],
];

let server;
let baseUrl;

before(async () => {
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

for (const [method, path] of protectedPaths) {
    test(`${method} ${path} requires authentication`, async () => {
        const response = await fetch(baseUrl + path, { method });
        assert.equal(response.status, 401);
        assert.equal((await response.json()).error.code, "UNAUTHENTICATED");
    });
}

test("register and login are public", async () => {
    const register = await fetch(`${baseUrl}/api/auth/register`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstName: "X", email: "", password: "" }),
    });
    assert.equal(register.status, 400);
    const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "not-an-email", password: "" }),
    });
    assert.equal(login.status, 400);
});

test("unknown API paths are not matched by the routes", async () => {
    const response = await fetch(`${baseUrl}/api/unknown`);
    assert.equal(response.status, 404);
});
