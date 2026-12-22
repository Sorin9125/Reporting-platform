import express from "express";
import sendError from "../utils/sendError.js";

const MODES = ["ok", "timeout", "error", "rate_limit", "duplicate", "flaky"];
const MAX_ROWS = 1000;

// Fixed rates to EUR, so the same input always gives the same output.
const RATES_TO_EUR = new Map([
    ["EUR", 1],
    ["RON", 0.201],
    ["USD", 0.92],
    ["GBP", 1.17],
    ["CHF", 1.05],
    ["PLN", 0.23],
    ["HUF", 0.0025],
]);

const isValidRow = (row) =>
    Number.isInteger(row?.rowNumber) && row.rowNumber > 0 &&
    typeof row.category === "string" &&
    Number.isFinite(row.amount) &&
    typeof row.currency === "string";

const enrichRow = ({ rowNumber, category, amount, currency }) => {
    const rate = RATES_TO_EUR.get(currency);
    if (rate === undefined) return { rowNumber, status: "rejected", reason: "UNKNOWN_CURRENCY" };
    return {
        rowNumber,
        status: "ok",
        category: category.trim().replaceAll(/\s+/g, " ").toLowerCase(),
        amountEur: Math.round(amount * rate * 100) / 100,
        rate,
    };
};

// Local stand-in for the external enrichment service (docs/architecture.md §6.1).
// "mode" applies to every call unless the X-Simulate header overrides it. In
// "flaky" mode the first "seed" calls for each Idempotency-Key fail with 500.
const createSimulator = ({ mode = "ok", seed = 1 } = {}) => {
    if (!MODES.includes(mode)) throw new Error(`ENRICHMENT_MODE must be one of: ${MODES.join(", ")}`);
    if (!Number.isInteger(seed) || seed < 0) throw new Error("ENRICHMENT_SEED must be zero or a positive integer");

    const callsPerKey = new Map();
    const app = express();
    app.disable("x-powered-by");
    // The default limit (100 KB) is too small for a batch of 1,000 rows.
    app.use(express.json({ limit: "2mb" }));

    app.post("/v1/enrich", (req, res) => {
        const activeMode = req.get("X-Simulate") ?? mode;
        const idempotencyKey = req.get("Idempotency-Key");
        const rows = req.body?.rows;

        if (!MODES.includes(activeMode)) {
            return sendError(res, 400, "VALIDATION_FAILED", `X-Simulate must be one of: ${MODES.join(", ")}`);
        }
        if (!idempotencyKey) {
            return sendError(res, 400, "VALIDATION_FAILED", "Idempotency-Key header is required");
        }
        if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS || !rows.every(isValidRow)) {
            return sendError(res, 400, "VALIDATION_FAILED", `rows must contain 1 to ${MAX_ROWS} valid rows`);
        }

        const calls = (callsPerKey.get(idempotencyKey) ?? 0) + 1;
        callsPerKey.set(idempotencyKey, calls);

        if (activeMode === "timeout") return undefined; // never answers
        if (activeMode === "error" || (activeMode === "flaky" && calls <= seed)) {
            return sendError(res, 500, "INTERNAL_ERROR", "Simulated service error");
        }
        if (activeMode === "rate_limit") {
            res.set("Retry-After", "1");
            return sendError(res, 429, "RATE_LIMITED", "Simulated rate limit");
        }

        const results = rows.map(enrichRow);
        if (activeMode === "duplicate") results.push(...results.slice(0, 3));
        return res.status(200).json({ results });
    });

    return app;
};

export default createSimulator;
