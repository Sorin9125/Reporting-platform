import "./testEnv.js";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import db from "../config/db.js";
import router from "../routes/index.js";

db.options.logging = false;

// Endpoints from docs/architecture.md §4.1 that are still placeholders.
const placeholderEndpoints = [
    { method: "POST", path: "/api/auth/register", task: "M2.1" },
    { method: "POST", path: "/api/auth/login", task: "M2.1" },
    { method: "GET", path: "/api/auth/me", task: "M2.1" },
    { method: "GET", path: "/api/imports/42", task: "M2.4" },
    { method: "GET", path: "/api/imports/42/records", task: "M3.1" },
    { method: "GET", path: "/api/imports/42/errors", task: "M2.5" },
    { method: "GET", path: "/api/reports/aggregates", task: "M3.2" },
    { method: "GET", path: "/api/reports/export", task: "M3.2" },
];

let server;
let baseUrl;

before(async () => {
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
});

for (const endpoint of placeholderEndpoints) {
    test(`${endpoint.method} ${endpoint.path} is routed and answers 501 (${endpoint.task})`, async () => {
        const response = await fetch(baseUrl + endpoint.path, { method: endpoint.method });
        assert.equal(response.status, 501);
        assert.deepEqual(await response.json(), {
            error: {
                code: "NOT_IMPLEMENTED",
                message: "This endpoint is not implemented yet",
                details: { task: endpoint.task },
            },
        });
    });
}

test("Unknown API paths are not matched by the placeholder routes", async () => {
    const response = await fetch(`${baseUrl}/api/imports/42/unknown`);
    assert.equal(response.status, 404);
});
