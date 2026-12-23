import "./testEnv.js";
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import enrichBatch, { EnrichmentError } from "../services/enrichment.js";
import createSimulator from "../simulator/app.js";

let simulatorServer;
let scriptedServer;
let simulatorUrl;
let scriptedUrl;
let sequence = 0;

// Every call the client made, in both servers.
let calls = [];
// Handlers of the scripted server, one per call; the last one is repeated.
let script = [];

const listen = (app) => new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
});
const urlOf = (server) => `http://127.0.0.1:${server.address().port}`;
const close = (server) => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
});

const row = (rowNumber, overrides = {}) =>
    ({ rowNumber, category: "Groceries ", amount: 42.5, currency: "RON", date: "2026-11-03", ...overrides });
const okResult = (rowNumber, overrides = {}) =>
    ({ rowNumber, status: "ok", category: "groceries", amountEur: 8.54, rate: 0.201, ...overrides });
const answer = (...results) => (req, res) => res.json({ results });

const batch = (rows) => ({ jobId: 42, batchNumber: ++sequence, rows });
const simulate = (mode, rows, options = {}) => enrichBatch(batch(rows), {
    baseUrl: simulatorUrl, baseDelayMs: 1, headers: { "X-Simulate": mode }, ...options,
});
const runScript = (rows, options = {}) => enrichBatch(batch(rows), {
    baseUrl: scriptedUrl, baseDelayMs: 1, ...options,
});

const isUnavailable = (error) => {
    assert.ok(error instanceof EnrichmentError);
    assert.equal(error.code, "ENRICHMENT_UNAVAILABLE");
    return true;
};

before(async () => {
    const recordCall = (req, res, next) => {
        calls.push({ key: req.get("Idempotency-Key"), at: performance.now() });
        next();
    };

    const simulator = express();
    simulator.use(recordCall, createSimulator({ seed: 2 }));
    simulatorServer = await listen(simulator);
    simulatorUrl = urlOf(simulatorServer);

    const scripted = express();
    scripted.use(recordCall);
    scripted.post("/v1/enrich", (req, res) => script[Math.min(calls.length, script.length) - 1](req, res));
    scriptedServer = await listen(scripted);
    scriptedUrl = urlOf(scriptedServer);
});

beforeEach(() => {
    calls = [];
    script = [];
});

after(async () => {
    await close(simulatorServer);
    await close(scriptedServer);
});

test("ok: categories are normalized and amounts converted to EUR", async () => {
    const results = await simulate("ok", [row(1), row(2, { category: " Public  Transport", amount: 10, currency: "EUR" })]);
    assert.deepEqual(results, [
        { rowNumber: 1, status: "ok", category: "groceries", amountEur: 8.54, rate: 0.201 },
        { rowNumber: 2, status: "ok", category: "public transport", amountEur: 10, rate: 1 },
    ]);
    assert.equal(calls.length, 1);
});

test("a row with an unknown currency is rejected without failing the batch", async () => {
    const results = await simulate("ok", [row(1, { currency: "XYZ" }), row(2)]);
    assert.deepEqual(results[0], { rowNumber: 1, status: "rejected", reason: "UNKNOWN_CURRENCY" });
    assert.equal(results[1].status, "ok");
});

test("a full batch of 1,000 large rows is accepted", async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => row(i + 1, { category: "c".repeat(50) }));
    assert.ok(JSON.stringify({ rows }).length > 100 * 1024);
    assert.equal((await simulate("ok", rows)).length, 1000);
});

test("an empty batch does not call the service", async () => {
    assert.deepEqual(await simulate("ok", []), []);
    assert.equal(calls.length, 0);
});

test("error: 5xx is retried up to the limit, always with the same Idempotency-Key", async () => {
    await assert.rejects(() => simulate("error", [row(1)], { maxRetries: 3 }), isUnavailable);
    assert.equal(calls.length, 4);
    assert.deepEqual(new Set(calls.map((call) => call.key)), new Set([`job-42-batch-${sequence}`]));
});

test("timeout: a call that never answers is aborted and retried", async () => {
    await assert.rejects(() => simulate("timeout", [row(1)], { timeoutMs: 50, maxRetries: 1 }), (error) => {
        assert.match(error.message, /timed out/);
        return isUnavailable(error);
    });
    assert.equal(calls.length, 2);
});

test("the timeout also covers a response body that never ends", async () => {
    script = [(req, res) => {
        res.type("json").write('{"results":[');
    }];
    await assert.rejects(() => runScript([row(1)], { timeoutMs: 50, maxRetries: 0 }), isUnavailable);
});

test("flaky: the batch succeeds once the service recovers", async () => {
    const results = await simulate("flaky", [row(1)], { maxRetries: 3 });
    assert.equal(results[0].status, "ok");
    assert.equal(calls.length, 3);
});

test("rate_limit: a permanent 429 ends as unavailable", async () => {
    await assert.rejects(() => simulate("rate_limit", [row(1)], { maxRetries: 1, maxRetryAfterMs: 10 }), isUnavailable);
    assert.equal(calls.length, 2);
});

test("429 waits for Retry-After before retrying", async () => {
    script = [(req, res) => res.set("Retry-After", "1").sendStatus(429), answer(okResult(1))];
    await runScript([row(1)]);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].at - calls[0].at >= 950);
});

test("429 with a very long Retry-After waits only up to the cap", async () => {
    script = [(req, res) => res.set("Retry-After", "3600").sendStatus(429), answer(okResult(1))];
    await runScript([row(1)], { maxRetryAfterMs: 20 });
    assert.equal(calls.length, 2);
});

test("other 4xx answers are not retried", async () => {
    script = [(req, res) => res.sendStatus(422)];
    await assert.rejects(() => runScript([row(1)]), isUnavailable);
    assert.equal(calls.length, 1);
});

test("an unreachable service ends as unavailable", async () => {
    const closed = await listen(express());
    const baseUrl = urlOf(closed);
    await close(closed);
    await assert.rejects(
        () => enrichBatch(batch([row(1)]), { baseUrl, baseDelayMs: 1, maxRetries: 1 }),
        isUnavailable,
    );
});

test("duplicate: repeated results still give one result per row", async () => {
    const results = await simulate("duplicate", [row(1), row(2)]);
    assert.deepEqual(results.map((result) => result.rowNumber), [1, 2]);
});

test("the first result wins, extra rows are ignored and request order is kept", async () => {
    script = [answer(okResult(2), okResult(99), okResult(1), okResult(1, { amountEur: 999 }))];
    assert.deepEqual(await runScript([row(1), row(2)]), [okResult(1), okResult(2)]);
});

test("missing, malformed and unreadable results are retried", async () => {
    script = [
        answer(okResult(1)),
        answer(okResult(1), okResult(2, { amountEur: "8.54" })),
        (req, res) => res.type("json").send("not json"),
        answer(okResult(1), okResult(2)),
    ];
    assert.equal((await runScript([row(1), row(2)], { maxRetries: 3 })).length, 2);
    assert.equal(calls.length, 4);
});

test("the simulator refuses unknown modes and invalid requests", async () => {
    assert.throws(() => createSimulator({ mode: "chaos" }), /ENRICHMENT_MODE/);
    assert.throws(() => createSimulator({ seed: -1 }), /ENRICHMENT_SEED/);

    const post = (headers, body) => fetch(`${simulatorUrl}/v1/enrich`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
    });
    const key = { "Idempotency-Key": "job-1-batch-1" };
    assert.equal((await post({ ...key, "X-Simulate": "chaos" }, { rows: [row(1)] })).status, 400);
    assert.equal((await post({}, { rows: [row(1)] })).status, 400);
    assert.equal((await post(key, { rows: [] })).status, 400);
    assert.equal((await post(key, { rows: [row(1, { amount: "42.5" })] })).status, 400);
});
