import { randomInt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import enrichmentConfig from "../config/enrichment.js";

// Thrown when a batch could not be enriched. The worker (M2.4) ends the job as
// failed with failureReason = error.code.
class EnrichmentError extends Error {
    constructor(message, { retryable = true, retryAfterMs = null, cause } = {}) {
        super(message, { cause });
        this.name = "EnrichmentError";
        this.code = "ENRICHMENT_UNAVAILABLE";
        this.retryable = retryable;
        this.retryAfterMs = retryAfterMs;
    }
}

const parseRetryAfter = (value, maxRetryAfterMs) =>
    /^\d+$/.test(value ?? "") ? Math.min(Number(value) * 1000, maxRetryAfterMs) : null;

// Exponential backoff (200, 400, 800 ms...) plus up to 20% jitter.
const backoffDelay = (attempt, baseDelayMs) => {
    const delay = baseDelayMs * 2 ** attempt;
    return delay + randomInt(Math.floor(delay * 0.2) + 1);
};

const isValidResult = (result) => {
    if (result?.status === "ok") {
        return typeof result.category === "string" && Number.isFinite(result.amountEur);
    }
    return result?.status === "rejected" && typeof result.reason === "string";
};

// Returns one result per requested row, in the order of the request. The first
// result for a rowNumber wins; results for rows that were not sent are ignored.
const matchResults = (rows, body) => {
    if (!Array.isArray(body?.results)) {
        throw new EnrichmentError("Enrichment response has no results array");
    }
    const byRowNumber = new Map();
    for (const result of body.results) {
        if (!byRowNumber.has(result?.rowNumber)) byRowNumber.set(result?.rowNumber, result);
    }
    return rows.map(({ rowNumber }) => {
        const result = byRowNumber.get(rowNumber);
        if (!isValidResult(result)) {
            throw new EnrichmentError(`Enrichment response has no valid result for row ${rowNumber}`);
        }
        return result;
    });
};

const readBody = async (response) => {
    try {
        return await response.json();
    } catch (error) {
        throw new EnrichmentError("Enrichment response could not be read", { cause: error });
    }
};

const callService = async (idempotencyKey, rows, settings) => {
    let response;
    try {
        response = await fetch(`${settings.baseUrl.replace(/\/$/, "")}/v1/enrich`, {
            method: "POST",
            headers: {
                ...settings.headers,
                "Content-Type": "application/json",
                "Idempotency-Key": idempotencyKey,
            },
            body: JSON.stringify({ rows }),
            // Covers the whole call, including reading the response body.
            signal: AbortSignal.timeout(settings.timeoutMs),
        });
    } catch (error) {
        const reason = error.name === "TimeoutError" ? "timed out" : "could not reach the service";
        throw new EnrichmentError(`Enrichment call ${reason}`, { cause: error });
    }

    if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new EnrichmentError(`Enrichment service answered ${response.status}`, {
            retryable: response.status === 429 || response.status >= 500,
            retryAfterMs: response.status === 429
                ? parseRetryAfter(response.headers.get("retry-after"), settings.maxRetryAfterMs)
                : null,
        });
    }
    return matchResults(rows, await readBody(response));
};

// Enriches one batch of valid rows: { rowNumber, category, amount, currency, date }.
// Resolves to one result per row, either { rowNumber, status: "ok", category,
// amountEur, rate } or { rowNumber, status: "rejected", reason }. Throws an
// EnrichmentError when the service stays unavailable; no partial result is returned.
// Call it before opening the batch transaction: with retries it can take several
// seconds, and SQLite allows only one writer at a time.
// Contract: docs/architecture.md §6.1
const enrichBatch = async ({ jobId, batchNumber, rows }, options = {}) => {
    if (rows.length === 0) return [];

    const settings = { ...enrichmentConfig, ...options };
    // The same key on every retry, so the service can recognise a repeated batch.
    const idempotencyKey = `job-${jobId}-batch-${batchNumber}`;

    for (let attempt = 0; ; attempt++) {
        try {
            return await callService(idempotencyKey, rows, settings);
        } catch (error) {
            if (!(error instanceof EnrichmentError)) throw error;
            if (!error.retryable || attempt >= settings.maxRetries) throw error;
            await sleep(error.retryAfterMs ?? backoffDelay(attempt, settings.baseDelayMs));
        }
    }
};

export { EnrichmentError };
export default enrichBatch;
