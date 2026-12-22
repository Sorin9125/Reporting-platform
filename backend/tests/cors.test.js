import "./testEnv.js";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import app from "../app.js";

let server;
let baseUrl;

before(async () => {
    await new Promise((resolve) => { server = app.listen(0, resolve); });
    baseUrl = `http://localhost:${server.address().port}`;
});

after(async () => {
    await new Promise((resolve) => server.close(resolve));
});

test("allowed SPA origin can preflight bearer-token JSON requests", async () => {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: "OPTIONS",
        headers: {
            Origin: process.env.CORS_ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), process.env.CORS_ORIGIN);
    assert.equal(response.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
    assert.equal(response.headers.get("access-control-allow-headers"), "Authorization, Content-Type");
    assert.match(response.headers.get("vary"), /Origin/i);
});

test("unconfigured origins cannot read API responses or pass preflight", async () => {
    const preflight = await fetch(`${baseUrl}/api/auth/login`, {
        method: "OPTIONS",
        headers: {
            Origin: "http://untrusted.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers.get("access-control-allow-origin"), null);

    const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { Origin: "http://untrusted.example", "Content-Type": "application/json" },
        body: JSON.stringify({ email: "", password: "" }),
    });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
});
