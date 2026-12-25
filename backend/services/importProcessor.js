import path from "node:path";
import { Transaction } from "sequelize";
import db from "../config/db.js";
import uploadConfig from "../config/upload.js";
import workerConfig from "../config/worker.js";
import { importJobModel, importedRecordModel, rowErrorModel } from "../models/index.js";
import ImportError from "../utils/importError.js";
import withWriteLock from "../utils/writeLock.js";
import readCsvRows from "./csvReader.js";
import enrichBatch, { EnrichmentError } from "./enrichment.js";
import parseImportRow, { shorten } from "./importRow.js";

// Database errors carry the whole INSERT statement, so logging the error object
// would write a batch of the user's rows to the log.
const describeUnexpected = (error) => `${error.parent?.message ?? error.message}\n${error.stack}`;

const countRows = async (filePath) => {
    let count = 0;
    for await (const row of readCsvRows(filePath)) {
        if (row) count++;
    }
    return count;
};

// Changes a job only while it is processing, so a final state is never overwritten.
const updateProcessingJob = (jobId, values) => withWriteLock(() => importJobModel.update(values, {
    where: { id: jobId, status: "processing" },
    logging: false,
}));

// Enriches the valid rows of a batch. A row the service rejects becomes invalid.
const enrichRows = async (jobId, batchNumber, rows) => {
    const results = await enrichBatch({
        jobId,
        batchNumber,
        rows: rows.map(({ rowNumber, payload: { category, amount, currency, date } }) =>
            ({ rowNumber, category, amount, currency, date })),
    });
    return rows.map(({ rowNumber, payload }, i) => {
        const { status, reason, category, amountEur } = results[i];
        if (status === "rejected") {
            const message = `rejected by the enrichment service: ${shorten(reason)}`;
            return { rowNumber, issues: [{ field: null, code: "ENRICHMENT_REJECTED", message }] };
        }
        return { rowNumber, payload: { ...payload, category, amountEur } };
    });
};

const toDatabaseRow = (jobId, { rowNumber, ...outcome }) =>
    ({ importJobId: jobId, sourceRowNumber: rowNumber, ...outcome });

// Saves a batch and moves the job's counters in one transaction, so the progress
// always matches the records and row errors in the database.
const saveBatch = (jobId, records, rowErrors) => withWriteLock(() =>
    db.transaction({ type: Transaction.TYPES.IMMEDIATE, logging: false }, async (transaction) => {
        await importedRecordModel.bulkCreate(records, { transaction, logging: false });
        await rowErrorModel.bulkCreate(rowErrors, { transaction, logging: false });
        await importJobModel.increment({ importedRowCount: records.length, errorRowCount: rowErrors.length }, {
            where: { id: jobId },
            transaction,
            logging: false,
        });
    }));

// Imports the rows of a file and returns the job's final state. A row that breaks
// the rules becomes a row error; too many of them fail the job.
const importFile = async (job, { batchSize, maxErrorRate }) => {
    const filePath = path.join(uploadConfig.uploadDir, `${job.fileHash}.csv`);

    // Counted first: progress needs the total, and the database does not accept
    // more imported rows than totalRows.
    const totalRows = await countRows(filePath);
    if (totalRows === 0) throw new ImportError("NO_DATA_ROWS", "The file has a header but no data rows");
    await updateProcessingJob(job.id, { totalRows });

    let errorRowCount = 0;
    let batchNumber = 0;
    let rows = [];
    const flush = async () => {
        // Enriched before the transaction opens: a slow service must not keep
        // the database locked (docs/architecture.md §6.1).
        const enriched = await enrichRows(job.id, ++batchNumber, rows.filter((row) => !row.issues));
        const records = enriched.filter((row) => !row.issues);
        const rowErrors = [...rows, ...enriched].filter((row) => row.issues);
        await saveBatch(
            job.id,
            records.map((row) => toDatabaseRow(job.id, row)),
            rowErrors.map((row) => toDatabaseRow(job.id, row)),
        );
        rows = [];

        // The total is known, so the remaining rows cannot bring the rate back down.
        errorRowCount += rowErrors.length;
        if (errorRowCount / totalRows > maxErrorRate) {
            throw new ImportError("ERROR_THRESHOLD_EXCEEDED", `${errorRowCount} of ${totalRows} rows are invalid`);
        }
    };
    for await (const row of readCsvRows(filePath)) {
        rows.push(parseImportRow(row));
        if (rows.length === batchSize) await flush();
    }
    if (rows.length > 0) await flush();
    return errorRowCount === 0 ? "completed" : "partial";
};

// Imports the file of a claimed (processing) job and moves the job to its final
// state. Too many invalid rows, or a problem with the file or the enrichment
// service, end the job as failed; the batches saved until then stay in the
// database for diagnosis.
const processImportJob = async (job, {
    batchSize = workerConfig.batchSize,
    maxErrorRate = workerConfig.maxErrorRate,
} = {}) => {
    try {
        const status = await importFile(job, { batchSize, maxErrorRate });
        await updateProcessingJob(job.id, { status, finishedAt: new Date() });
    } catch (error) {
        const isExpected = error instanceof ImportError || error instanceof EnrichmentError;
        console.error(`Import job ${job.id} failed: ${isExpected ? error.message : describeUnexpected(error)}`);
        await updateProcessingJob(job.id, {
            status: "failed",
            failureReason: isExpected ? error.code : "INTERNAL_ERROR",
            finishedAt: new Date(),
        });
    }
};

export default processImportJob;
