import dotenv from "dotenv";
dotenv.config();

const timeoutMs = Number(process.env.ENRICHMENT_TIMEOUT_MS ?? 2000);
const maxRetries = Number(process.env.ENRICHMENT_MAX_RETRIES ?? 3);
const baseUrl = process.env.ENRICHMENT_BASE_URL ?? "http://127.0.0.1:4010";

if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("ENRICHMENT_TIMEOUT_MS must be a positive integer");
}
if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new Error("ENRICHMENT_MAX_RETRIES must be zero or a positive integer");
}
if (!/^https?:\/\//.test(baseUrl) || !URL.canParse(baseUrl)) {
    throw new Error("ENRICHMENT_BASE_URL must be an http(s) URL");
}

// Settings of the enrichment client (docs/architecture.md §6.1).
const enrichmentConfig = {
    baseUrl,
    timeoutMs,
    maxRetries,
    // Wait before the first retry; it doubles on every further retry.
    baseDelayMs: 200,
    // Upper limit for Retry-After, so the service cannot stall the worker.
    maxRetryAfterMs: 5000,
};

export default enrichmentConfig;
