import fs from "node:fs";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// CSV format: docs/architecture.md §2.1, dataset: docs/capacity.md
const HEADER = ["externalId", "date", "category", "amount", "currency", "description"];
const CATEGORIES = [
    "Groceries", "Transport", "Utilities", "Rent", "Health",
    "Education", "Entertainment", "Travel", "Clothing", "Electronics",
];
// Every currency the enrichment simulator accepts.
const CURRENCIES = ["RON", "EUR", "USD", "GBP", "CHF", "PLN", "HUF"];
// The empty one leaves the optional column out; the comma needs quoting.
const DESCRIPTIONS = ["", "weekly shopping", "monthly payment", "bread, milk and eggs", 'paid for "Office" supplies'];
const FIRST_DAY = Date.UTC(2025, 0, 1);
const DAY_COUNT = 730;
const DAY_MS = 24 * 60 * 60 * 1000;

// One way to break a row for every error code in docs/architecture.md §2.1, plus
// a row with two problems. Invalid rows take turns, so each kind is used.
const INVALID_ROWS = [
    { codes: ["MISSING_VALUE"], change: { category: "" } },
    { codes: ["TOO_LONG"], change: { category: "x".repeat(51) } },
    { codes: ["INVALID_DATE"], change: { date: "2026-02-30" } },
    { codes: ["NOT_A_NUMBER"], change: { amount: "12,5" } },
    { codes: ["INVALID_CURRENCY"], change: { currency: "ron" } },
    { codes: ["WRONG_FIELD_COUNT"], dropLastField: true },
    { codes: ["ENRICHMENT_REJECTED"], change: { currency: "JPY" } },
    { codes: ["INVALID_DATE", "NOT_A_NUMBER"], change: { date: "03.11.2026", amount: "n/a" } },
];

// Mulberry32: a small random number generator (0 <= n < 1) that, unlike
// Math.random, can be seeded. Do not change it: every dataset would change.
const createRandom = (seed) => {
    let state = seed;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
};

const toCsvLine = (fields) =>
    `${fields.map((field) => (/[",\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field)).join(",")}\n`;

const countInvalidRows = ({ rows, errorRate }) => Math.round(rows * errorRate);

const checkOptions = ({ rows, errorRate, seed }) => {
    if (!Number.isInteger(rows) || rows <= 0) throw new Error("rows must be a positive integer");
    if (!Number.isFinite(errorRate) || errorRate < 0 || errorRate > 1) throw new Error("errorRate must be between 0 and 1");
    if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) throw new Error("seed must be an integer between 0 and 4294967295");
};

// Yields the lines of a CSV file. The same options always give the same lines.
// Exactly round(rows * errorRate) rows are invalid, spread over the whole file.
function* generateCsvLines({ rows, errorRate = 0, seed = 1 }) {
    checkOptions({ rows, errorRate, seed });
    const random = createRandom(seed);
    const pick = (values) => values[Math.floor(random() * values.length)];
    const invalidRows = countInvalidRows({ rows, errorRate });
    let invalidSoFar = 0;

    yield toCsvLine(HEADER);
    for (let i = 0; i < rows; i++) {
        const row = {
            externalId: `TX-${seed}-${String(i + 1).padStart(6, "0")}`,
            date: new Date(FIRST_DAY + Math.floor(random() * DAY_COUNT) * DAY_MS).toISOString().slice(0, 10),
            category: pick(CATEGORIES),
            amount: ((100 + Math.floor(random() * 50_000)) / 100).toFixed(2),
            currency: pick(CURRENCIES),
            description: pick(DESCRIPTIONS),
        };
        // Selection sampling: the chance follows what is still needed, so the
        // number of invalid rows is exact and not just close to the rate.
        const isInvalid = random() * (rows - i) < invalidRows - invalidSoFar;
        const problem = isInvalid ? INVALID_ROWS[invalidSoFar++ % INVALID_ROWS.length] : {};
        const fields = Object.values({ ...row, ...problem.change });
        yield toCsvLine(problem.dropLastField ? fields.slice(0, -1) : fields);
    }
}

// Streams a generated CSV to disk, so its size does not matter for memory.
const writeCsvFile = async (filePath, options) => {
    const hash = createHash("sha256");
    let size = 0;
    const lines = function* () {
        for (const line of generateCsvLines(options)) {
            hash.update(line);
            size += Buffer.byteLength(line);
            yield line;
        }
    };
    await pipeline(Readable.from(lines()), fs.createWriteStream(filePath));
    return { fileHash: hash.digest("hex"), size, invalidRows: countInvalidRows({ errorRate: 0, ...options }) };
};

export { INVALID_ROWS, checkOptions, generateCsvLines };
export default writeCsvFile;
