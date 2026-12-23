import fs from "node:fs";
import path from "node:path";
import db from "../config/db.js";
import uploadConfig from "../config/upload.js";
import { importJobModel, importedRecordModel, rowErrorModel } from "../models/index.js";
import enrichBatch, { EnrichmentError } from "./enrichment.js";

const BATCH_SIZE = Math.min(1000, Number(process.env.WORKER_BATCH_SIZE ?? 1000));
const POLL_MS = Math.max(100, Number(process.env.WORKER_POLL_MS ?? 1000));
const MAX_ERROR_RATE = Number(process.env.MAX_ERROR_RATE ?? 0.1);
const REQUIRED_HEADERS = ["externalId", "date", "category", "amount", "currency"];
if (!Number.isInteger(BATCH_SIZE) || BATCH_SIZE < 1) throw new Error("WORKER_BATCH_SIZE must be a positive integer");
if (!Number.isInteger(POLL_MS) || POLL_MS < 100) throw new Error("WORKER_POLL_MS must be at least 100");
if (!Number.isFinite(MAX_ERROR_RATE) || MAX_ERROR_RATE < 0 || MAX_ERROR_RATE > 1) {
    throw new Error("MAX_ERROR_RATE must be between 0 and 1");
}

async function* readCsvRecords(filePath) {
    const stream = fs.createReadStream(filePath, { encoding: "utf8" });
    let fields = [];
    let field = "";
    let quoted = false;
    let afterQuote = false;
    let firstCharacter = true;

    const pushRecord = () => {
        fields.push(field);
        const record = fields;
        fields = [];
        field = "";
        afterQuote = false;
        return record;
    };

    for await (const chunk of stream) {
        for (const character of chunk) {
            if (firstCharacter) {
                firstCharacter = false;
                if (character === "\uFEFF") continue;
            }
            if (quoted) {
                if (character === '"') {
                    quoted = false;
                    afterQuote = true;
                } else {
                    field += character;
                }
                continue;
            }
            if (afterQuote && character === '"') {
                field += '"';
                quoted = true;
                afterQuote = false;
            } else if (character === '"' && field.length === 0) {
                quoted = true;
            } else if (character === ",") {
                fields.push(field);
                field = "";
                afterQuote = false;
            } else if (character === "\n") {
                yield pushRecord();
            } else if (character !== "\r") {
                field += character;
                afterQuote = false;
            }
        }
    }
    if (quoted) throw new Error("CSV contains an unterminated quoted field");
    if (field.length || fields.length) yield pushRecord();
}

const issue = (field, code, message, value) => ({ field, code, message, value });
const parseRow = (values, headers, sourceRowNumber) => {
    const input = Object.fromEntries(headers.map((header, i) => [header, values[i] ?? ""]));
    const issues = [];
    if (values.length !== headers.length) {
        issues.push(issue("row", "INVALID_COLUMN_COUNT", "row does not match the CSV header", values.join(",")));
    }
    const externalId = input.externalId.trim();
    const date = input.date.trim();
    const category = input.category.trim();
    const amount = Number(input.amount);
    const currency = input.currency.trim().toUpperCase();
    if (!externalId || externalId.length > 64) issues.push(issue("externalId", "INVALID_EXTERNAL_ID", "externalId must contain 1 to 64 characters", input.externalId));
    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date) {
        issues.push(issue("date", "INVALID_DATE", "date must be a valid YYYY-MM-DD date", input.date));
    }
    if (!category || category.length > 50) issues.push(issue("category", "INVALID_CATEGORY", "category must contain 1 to 50 characters", input.category));
    if (!/^-?\d+(?:\.\d+)?$/.test(input.amount.trim()) || !Number.isFinite(amount)) {
        issues.push(issue("amount", "NOT_A_NUMBER", "amount must be numeric", input.amount));
    }
    if (!/^[A-Z]{3}$/.test(currency)) issues.push(issue("currency", "INVALID_CURRENCY", "currency must be a three-letter code", input.currency));
    if ((input.description ?? "").length > 255) issues.push(issue("description", "TOO_LONG", "description must be at most 255 characters", input.description));
    return issues.length
        ? { sourceRowNumber, issues }
        : { sourceRowNumber, input: { ...input, externalId, date, category, amount, currency } };
};

async function processBatch(job, rows) {
    const validRows = rows.filter((row) => row.input).map((row) => ({
        rowNumber: row.sourceRowNumber,
        category: row.input.category,
        amount: row.input.amount,
        currency: row.input.currency,
        date: row.input.date,
    }));
    const enriched = validRows.length
        ? await enrichBatch({ jobId: job.id, batchNumber: Math.ceil(rows.at(-1).sourceRowNumber / BATCH_SIZE), rows: validRows })
        : [];
    const byRow = new Map(enriched.map((result) => [result.rowNumber, result]));
    const records = [];
    const errors = [];
    for (const row of rows) {
        if (!row.input) {
            errors.push({ importJobId: job.id, sourceRowNumber: row.sourceRowNumber, issues: row.issues });
            continue;
        }
        const result = byRow.get(row.sourceRowNumber);
        if (result.status === "rejected") {
            errors.push({ importJobId: job.id, sourceRowNumber: row.sourceRowNumber, issues: [
                issue("currency", "ENRICHMENT_REJECTED", result.reason, row.input.currency),
            ] });
        } else {
            records.push({
                importJobId: job.id,
                sourceRowNumber: row.sourceRowNumber,
                payload: { ...row.input, category: result.category, amountEur: result.amountEur },
            });
        }
    }
    await db.transaction(async (transaction) => {
        if (records.length) await importedRecordModel.bulkCreate(records, { transaction });
        if (errors.length) await rowErrorModel.bulkCreate(errors, { transaction });
        await job.increment({
            totalRows: rows.length,
            importedRowCount: records.length,
            errorRowCount: errors.length,
        }, { transaction });
    });
}

async function processJob(job) {
    const filePath = path.join(uploadConfig.uploadDir, `${job.fileHash}.csv`);
    try {
        const iterator = readCsvRecords(filePath)[Symbol.asyncIterator]();
        const header = await iterator.next();
        const headers = header.value?.map((value) => value.trim());
        const validHeader = headers && REQUIRED_HEADERS.every((name, i) => headers[i] === name) &&
            headers.length >= REQUIRED_HEADERS.length && headers.length <= REQUIRED_HEADERS.length + 1 &&
            (headers.length === REQUIRED_HEADERS.length || headers[5] === "description");
        if (!validHeader) throw new Error("INVALID_HEADER");

        let batch = [];
        let sourceRowNumber = 0;
        for (;;) {
            const next = await iterator.next();
            if (next.done) break;
            if (next.value.length === 1 && next.value[0] === "") continue;
            sourceRowNumber += 1;
            batch.push(parseRow(next.value, headers, sourceRowNumber));
            if (batch.length >= BATCH_SIZE) {
                await processBatch(job, batch);
                batch = [];
            }
        }
        if (batch.length) await processBatch(job, batch);
        await job.reload();
        const finalStatus = job.totalRows === 0 ? "completed"
            : job.errorRowCount === 0 ? "completed"
                : job.errorRowCount / job.totalRows <= MAX_ERROR_RATE ? "partial" : "failed";
        await job.update({ status: finalStatus });
    } catch (error) {
        await job.update({ status: "failed" });
        if (!(error instanceof EnrichmentError) && error.message !== "INVALID_HEADER") {
            console.error(`Import job ${job.id} failed:`, error);
        }
    }
}

let polling = false;
export async function pollImports() {
    if (polling) return;
    polling = true;
    try {
        const job = await importJobModel.findOne({ where: { status: "queued" }, order: [["id", "ASC"]] });
        if (!job) return;
        const [claimed] = await importJobModel.update({ status: "processing" }, { where: { id: job.id, status: "queued" } });
        if (claimed) await processJob(job);
    } finally {
        polling = false;
    }
}

export function startImportWorker() {
    const poll = () => void pollImports().catch((error) => console.error("Import worker poll failed:", error));
    poll();
    const timer = setInterval(poll, POLL_MS);
    timer.unref();
}
