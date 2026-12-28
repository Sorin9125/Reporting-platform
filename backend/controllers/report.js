import { Op, Sequelize, Transaction, col, fn, literal } from "sequelize";
import db from "../config/db.js";
import { importJobModel, importedRecordModel } from "../models/index.js";
import sendError from "../utils/sendError.js";

const MAX_EXPORT_ROWS = 1_000_000;
const EXPORT_BATCH_SIZE = 1000;
const ELIGIBLE_STATUSES = ["completed", "partial"];
const GROUPS = new Set(["category", "currency", "day", "month", "status"]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RECORD_COLUMNS = [
    "id", "importJobId", "sourceRowNumber", "externalId", "date", "category",
    "amount", "currency", "description", "amountEur",
];

const positiveInt = (value) => typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value) : null;

const validDate = (value) => {
    if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
};

const parseFilters = (req) => {
    const { user } = req;
    const issues = [];
    if (req.query.userId !== undefined && user.role !== "admin") {
        return { forbidden: true };
    }

    const userId = req.query.userId === undefined
        ? (user.role === "admin" ? undefined : user.id)
        : positiveInt(req.query.userId);
    const importJobId = req.query.importJobId === undefined ? undefined : positiveInt(req.query.importJobId);
    if (userId === null) issues.push({ field: "userId", message: "must be a positive integer" });
    if (importJobId === null) issues.push({ field: "importJobId", message: "must be a positive integer" });

    for (const field of ["dateFrom", "dateTo"]) {
        if (req.query[field] !== undefined && !validDate(req.query[field])) {
            issues.push({ field, message: "must be a valid YYYY-MM-DD date" });
        }
    }
    if (req.query.dateFrom && req.query.dateTo && req.query.dateFrom > req.query.dateTo) {
        issues.push({ field: "dateFrom", message: "must not be after dateTo" });
    }
    for (const field of ["category", "currency"]) {
        if (req.query[field] !== undefined && (typeof req.query[field] !== "string" || req.query[field].length === 0 || req.query[field].length > 255)) {
            issues.push({ field, message: "must be a non-empty string of at most 255 characters" });
        }
    }
    return { userId, importJobId, dateFrom: req.query.dateFrom, dateTo: req.query.dateTo,
        category: req.query.category, currency: req.query.currency, issues };
};

const visibleJobId = async (filters, req) => {
    if (filters.importJobId === undefined) return { id: undefined };
    const job = await importJobModel.findByPk(filters.importJobId, { attributes: ["id", "userId", "status"] });
    if (!job || (req.user.role !== "admin" && job.userId !== req.user.id)) return { notFound: true };
    if (!ELIGIBLE_STATUSES.includes(job.status)) return { notReportable: true };
    return { id: job.id };
};

const recordWhere = (filters, upperId) => {
    const where = {};
    if (filters.importJobId !== undefined) where.importJobId = filters.importJobId;
    if (upperId !== undefined) where.id = { [Op.lte]: upperId };
    if (filters.dateFrom || filters.dateTo || filters.category || filters.currency) {
        const conditions = [];
        if (filters.dateFrom) conditions.push(Sequelize.where(literal(`json_extract("imported_records"."payload", '$.date')`), Op.gte, filters.dateFrom));
        if (filters.dateTo) conditions.push(Sequelize.where(literal(`json_extract("imported_records"."payload", '$.date')`), Op.lte, filters.dateTo));
        if (filters.category) conditions.push(Sequelize.where(literal(`json_extract("imported_records"."payload", '$.category')`), Op.eq, filters.category));
        if (filters.currency) conditions.push(Sequelize.where(literal(`json_extract("imported_records"."payload", '$.currency')`), Op.eq, filters.currency));
        where[Op.and] = conditions;
    }
    return where;
};

const recordInclude = (filters) => ({
    model: importJobModel,
    as: "importJob",
    attributes: [],
    required: true,
    where: { ...(filters.userId === undefined ? {} : { userId: filters.userId }), status: { [Op.in]: ELIGIBLE_STATUSES } },
});

const jobWhere = (filters) => {
    const where = filters.userId === undefined ? {} : { userId: filters.userId };
    if (filters.importJobId !== undefined) where.id = filters.importJobId;
    if (filters.dateFrom || filters.dateTo) {
        where.createdAt = {};
        if (filters.dateFrom) where.createdAt[Op.gte] = new Date(`${filters.dateFrom}T00:00:00.000Z`);
        if (filters.dateTo) where.createdAt[Op.lt] = new Date(`${filters.dateTo}T00:00:00.000Z`);
        if (filters.dateTo) where.createdAt[Op.lt] = new Date(new Date(`${filters.dateTo}T00:00:00.000Z`).valueOf() + 86_400_000);
    }
    return where;
};

const GROUP_EXPRESSION = {
    category: `json_extract("imported_records"."payload", '$.category')`,
    currency: `json_extract("imported_records"."payload", '$.currency')`,
    day: `substr(json_extract("imported_records"."payload", '$.date'), 1, 10)`,
    month: `substr(json_extract("imported_records"."payload", '$.date'), 1, 7)`,
};

const validateRequest = async (req, res, requireGroupBy) => {
    const filters = parseFilters(req);
    if (filters.forbidden) {
        sendError(res, 403, "FORBIDDEN", "Only admins may filter reports by user");
        return null;
    }
    if (filters.issues?.length) {
        sendError(res, 400, "VALIDATION_FAILED", "Request validation failed", filters.issues);
        return null;
    }
    if (requireGroupBy && (typeof req.query.groupBy !== "string" || !GROUPS.has(req.query.groupBy))) {
        sendError(res, 400, "VALIDATION_FAILED", "groupBy must be category, currency, day, month, or status", [
            { field: "groupBy", message: "is required and must be a supported value" },
        ]);
        return null;
    }
    if (req.query.groupBy === "status" && (filters.category !== undefined || filters.currency !== undefined || filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo)) {
        sendError(res, 400, "VALIDATION_FAILED", "Record filters cannot be used with groupBy=status");
        return null;
    }
    const visible = await visibleJobId(filters, req);
    if (visible.notFound) {
        sendError(res, 404, "NOT_FOUND", "Import not found");
        return null;
    }
    if (visible.notReportable) {
        sendError(res, 409, "IMPORT_NOT_REPORTABLE", "Reports are available only for completed or partial imports");
        return null;
    }
    return filters;
};

const aggregateRecords = async (filters) => {
    const expression = GROUP_EXPRESSION[filters.groupBy];
    const rows = await importedRecordModel.findAll({
        attributes: [
            [literal(expression), "key"],
            [fn("COUNT", col("imported_records.id")), "count"],
            [literal(`SUM(CAST(json_extract("imported_records"."payload", '$.amountEur') AS REAL))`), "sumAmountEur"],
            [literal(`AVG(CAST(json_extract("imported_records"."payload", '$.amountEur') AS REAL))`), "avgAmountEur"],
        ],
        where: recordWhere(filters),
        include: [recordInclude(filters)],
        group: [literal(expression)],
        order: [[literal("key"), "ASC"]],
        raw: true,
    });
    return rows.map((row) => ({ ...row, count: Number(row.count),
        sumAmountEur: Number(row.sumAmountEur ?? 0), avgAmountEur: Number(row.avgAmountEur ?? 0) }));
};

const aggregateStatuses = async (filters) => {
    const rows = await importJobModel.findAll({
        attributes: ["status", [fn("COUNT", col("id")), "count"]],
        where: jobWhere(filters),
        group: ["status"],
        order: [["status", "ASC"]],
        raw: true,
    });
    return rows.map(({ status, count }) => ({ key: status, count: Number(count) }));
};

const exportRow = (record) => {
    const payload = typeof record.payload === "string" ? JSON.parse(record.payload) : record.payload;
    return {
        id: record.id,
        importJobId: record.importJobId,
        sourceRowNumber: record.sourceRowNumber,
        externalId: payload.externalId ?? "",
        date: payload.date ?? "",
        category: payload.category ?? "",
        amount: payload.amount ?? "",
        currency: payload.currency ?? "",
        description: payload.description ?? "",
        amountEur: payload.amountEur ?? "",
    };
};

const safeCsvText = (value) => {
    const text = String(value ?? "");
    return /^[\s]*[=+@-]/.test(text) ? `'${text}` : text;
};
const csvCell = (value, { text = false } = {}) => `"${(text ? safeCsvText(value) : String(value ?? "")).replaceAll('"', '""')}"`;
const toCsv = (row) => RECORD_COLUMNS.map((column) => csvCell(row[column], {
    text: ["externalId", "date", "category", "currency", "description"].includes(column),
})).join(",") + "\r\n";

const writeChunk = async (res, chunk) => {
    if (res.destroyed) throw new Error("Client disconnected");
    if (!res.write(chunk)) {
        await new Promise((resolve, reject) => {
            const cleanup = () => {
                res.off("drain", onDrain);
                res.off("close", onClose);
            };
            const onDrain = () => { cleanup(); resolve(); };
            const onClose = () => { cleanup(); reject(new Error("Client disconnected")); };
            res.once("drain", onDrain);
            res.once("close", onClose);
            if (res.destroyed) onClose();
        });
    }
};

const reportController = {
    getAggregates: async (req, res) => {
        try {
            const filters = await validateRequest(req, res, true);
            if (!filters) return;
            filters.groupBy = req.query.groupBy;
            const data = filters.groupBy === "status"
                ? await aggregateStatuses(filters)
                : await aggregateRecords(filters);
            return res.status(200).json({ groupBy: filters.groupBy, data });
        } catch (error) {
            console.error("Loading report aggregates failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
    exportReport: async (req, res) => {
        try {
            const filters = await validateRequest(req, res, false);
            if (!filters) return;
            const format = req.query.format ?? "csv";
            if (format !== "csv" && format !== "json") {
                return sendError(res, 400, "VALIDATION_FAILED", "format must be csv or json", [
                    { field: "format", message: "must be csv or json" },
                ]);
            }
            await db.transaction({ type: Transaction.TYPES.DEFERRED }, async (transaction) => {
                const summary = await importedRecordModel.findOne({
                    attributes: [[fn("COUNT", col("imported_records.id")), "count"], [fn("MAX", col("imported_records.id")), "maxId"]],
                    where: recordWhere(filters), include: [recordInclude(filters)], raw: true, transaction,
                });
                const total = Number(summary?.count ?? 0);
                if (total > MAX_EXPORT_ROWS) {
                    sendError(res, 413, "EXPORT_LIMIT_EXCEEDED", `Exports are limited to ${MAX_EXPORT_ROWS} rows`);
                    return;
                }
                const upperId = summary?.maxId === null ? 0 : Number(summary.maxId);
                const filename = `report-${new Date().toISOString().slice(0, 10)}.${format}`;
                res.status(200);
                res.set({
                    "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
                    "Content-Disposition": `attachment; filename="${filename}"`,
                    "Cache-Control": "no-store",
                });
                if (format === "csv") await writeChunk(res, `\uFEFF${RECORD_COLUMNS.join(",")}\r\n`);
                else await writeChunk(res, "[");

                let lastId = 0;
                let first = true;
                while (lastId < upperId && !res.destroyed) {
                    const records = await importedRecordModel.findAll({
                        attributes: ["id", "importJobId", "sourceRowNumber", "payload"],
                        where: { ...recordWhere(filters, upperId), id: { [Op.gt]: lastId, [Op.lte]: upperId } },
                        include: [recordInclude(filters)],
                        order: [["id", "ASC"]], limit: EXPORT_BATCH_SIZE, raw: true, transaction,
                    });
                    if (records.length === 0) break;
                    for (const record of records) {
                        const row = exportRow(record);
                        if (format === "csv") await writeChunk(res, toCsv(row));
                        else {
                            await writeChunk(res, `${first ? "" : ","}${JSON.stringify(row)}`);
                            first = false;
                        }
                    }
                    lastId = records.at(-1).id;
                }
                if (!res.destroyed) res.end(format === "json" ? "]" : undefined);
            });
            return undefined;
        } catch (error) {
            if (res.headersSent || res.destroyed) {
                if (!res.destroyed) res.destroy(error);
                return undefined;
            }
            console.error("Exporting report failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
};

export { csvCell, exportRow };
export default reportController;
