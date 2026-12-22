import path from "node:path";
import { Transaction } from "sequelize";
import db from "../config/db.js";
import uploadConfig from "../config/upload.js";
import workerConfig from "../config/worker.js";
import { importJobModel, importedRecordModel } from "../models/index.js";
import ImportError from "../utils/importError.js";
import withWriteLock from "../utils/writeLock.js";
import readCsvRows from "./csvReader.js";
import enrichBatch, { EnrichmentError } from "./enrichment.js";
import parseImportRow from "./importRow.js";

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

const enrichRows = async (jobId, batchNumber, rows) => {
    const results = await enrichBatch({
        jobId,
        batchNumber,
        rows: rows.map(({ rowNumber, payload: { category, amount, currency, date } }) =>
            ({ rowNumber, category, amount, currency, date })),
    });
    return rows.map(({ rowNumber, payload }, i) => {
        const { status, reason, category, amountEur } = results[i];
        // TEMPORARY until M2.5, which stores a rejected row in row_errors.
        if (status === "rejected") {
            throw new ImportError("ENRICHMENT_REJECTED", `Row ${rowNumber} was rejected: ${reason}`);
        }
        return { importJobId: jobId, sourceRowNumber: rowNumber, payload: { ...payload, category, amountEur } };
    });
};

// Saves a batch and moves the job's counter in one transaction, so the progress
// always matches the records in the database.
const saveBatch = (jobId, records) => withWriteLock(() =>
    db.transaction({ type: Transaction.TYPES.IMMEDIATE, logging: false }, async (transaction) => {
        await importedRecordModel.bulkCreate(records, { transaction, logging: false });
        await importJobModel.increment({ importedRowCount: records.length }, {
            where: { id: jobId },
            transaction,
            logging: false,
        });
    }));

const importFile = async (job, batchSize) => {
    const filePath = path.join(uploadConfig.uploadDir, `${job.fileHash}.csv`);

    // Counted first: progress needs the total, and the database does not accept
    // more imported rows than totalRows.
    const totalRows = await countRows(filePath);
    if (totalRows === 0) throw new ImportError("NO_DATA_ROWS", "The file has a header but no data rows");
    await updateProcessingJob(job.id, { totalRows });

    let batchNumber = 0;
    let rows = [];
    const flush = async () => {
        // Enriched before the transaction opens: a slow service must not keep
        // the database locked (docs/architecture.md §6.1).
        const records = await enrichRows(job.id, ++batchNumber, rows);
        await saveBatch(job.id, records);
        rows = [];
    };
    for await (const row of readCsvRows(filePath)) {
        rows.push({ rowNumber: row.rowNumber, payload: parseImportRow(row) });
        if (rows.length === batchSize) await flush();
    }
    if (rows.length > 0) await flush();
};

// Imports the file of a claimed (processing) job and moves the job to its final
// state. Problems with the file or the enrichment service end the job as failed;
// batches saved before the problem stay in the database for diagnosis.
const processImportJob = async (job, { batchSize = workerConfig.batchSize } = {}) => {
    try {
        await importFile(job, batchSize);
        await updateProcessingJob(job.id, { status: "completed", finishedAt: new Date() });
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
