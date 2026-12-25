import fs from "node:fs";
import path from "node:path";
import { UniqueConstraintError } from "sequelize";
import { importJobModel } from "../models/index.js";
import uploadConfig from "../config/upload.js";
import notImplemented from "../utils/notImplemented.js";
import sendError from "../utils/sendError.js";
import withWriteLock from "../utils/writeLock.js";

const JOB_LIST_ATTRIBUTES = [
    "id", "userId", "fileHash", "originalFilename", "status",
    "totalRows", "importedRowCount", "errorRowCount", "createdAt", "updatedAt",
];
const JOB_DETAIL_ATTRIBUTES = [...JOB_LIST_ATTRIBUTES, "failureReason", "startedAt", "finishedAt"];

// Moves the temporary upload to <UPLOAD_DIR>/<sha256>.csv. Identical content
// always has the same name, so if the file is already there (same user
// re-uploading, or another user with the same file) the temporary copy is
// simply dropped. The stored file is never deleted here: an existing job may
// still need it.
const storeUploadedFile = async (tempPath, sha256) => {
    const finalPath = path.join(uploadConfig.uploadDir, `${sha256}.csv`);
    if (fs.existsSync(finalPath)) {
        await fs.promises.rm(tempPath, { force: true });
        return;
    }
    try {
        await fs.promises.rename(tempPath, finalPath);
    } catch (error) {
        // A parallel upload of the same content may have created it first
        // (on Windows the rename then fails because the file is in use).
        if (!fs.existsSync(finalPath)) throw error;
        await fs.promises.rm(tempPath, { force: true });
    }
};

const sendDuplicateImport = async (res, userId, fileHash) => {
    try {
        const existing = await importJobModel.findOne({
            where: { userId, fileHash },
            attributes: ["id", "status"],
        });
        return sendError(res, 409, "DUPLICATE_IMPORT", "This file was already imported", {
            existingJobId: existing?.id ?? null,
            status: existing?.status ?? null,
        });
    } catch (error) {
        console.error("Loading duplicate import failed:", error);
        return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
    }
};

const parsePositiveInt = (value, defaultValue) => {
    if (value === undefined) return defaultValue;
    return /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN;
};

// Share of processed rows, from 0 to 1. Rounded down, so 1 means every row.
const calculateProgress = ({ totalRows, importedRowCount, errorRowCount }) =>
    totalRows === 0 ? 0 : Math.floor(((importedRowCount + errorRowCount) / totalRows) * 10000) / 10000;

// Contract: docs/architecture.md §4.3
const importController = {
    uploadImport: async (req, res) => {
        const { tempPath, sha256, originalFilename } = req.upload;
        try {
            await storeUploadedFile(tempPath, sha256);
            // UNIQUE(userId, fileHash) in the database decides whether this is a
            // duplicate, so two simultaneous uploads cannot both create a job.
            // The write lock makes the insert take turns with the worker's batches.
            const job = await withWriteLock(() => importJobModel.create({
                userId: req.user.id,
                fileHash: sha256,
                originalFilename,
            }));
            res.location(`/api/imports/${job.id}`);
            return res.status(202).json({
                id: job.id,
                status: job.status,
                fileHash: job.fileHash,
                originalFilename: job.originalFilename,
                createdAt: job.createdAt,
            });
        } catch (error) {
            if (error instanceof UniqueConstraintError) {
                return sendDuplicateImport(res, req.user.id, sha256);
            }
            await fs.promises.rm(tempPath, { force: true }).catch(() => {});
            console.error("Creating import job failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
    // Basic history of the caller's own imports, newest first. Filters, sorting
    // and the admin-only userId parameter are added in M3.1.
    getAllImports: async (req, res) => {
        const page = parsePositiveInt(req.query.page, 1);
        const pageSize = parsePositiveInt(req.query.pageSize, 20);
        const details = [];
        if (Number.isNaN(page)) details.push({ field: "page", message: "must be a positive integer" });
        if (Number.isNaN(pageSize) || pageSize > 100) details.push({ field: "pageSize", message: "must be between 1 and 100" });
        if (details.length > 0) {
            return sendError(res, 400, "VALIDATION_FAILED", "Request validation failed", details);
        }

        if (req.query.userId !== undefined && req.user.role !== "admin") {
            return sendError(res, 403, "FORBIDDEN", "Only admins may filter imports by user");
        }
        const requestedUserId = req.query.userId === undefined ? undefined : parsePositiveInt(req.query.userId);
        if (req.query.userId !== undefined && Number.isNaN(requestedUserId)) {
            return sendError(res, 400, "VALIDATION_FAILED", "Request validation failed", [
                { field: "userId", message: "must be a positive integer" },
            ]);
        }

        try {
            const { rows, count } = await importJobModel.findAndCountAll({
                where: req.user.role === "admin"
                    ? (requestedUserId === undefined ? {} : { userId: requestedUserId })
                    : { userId: req.user.id },
                attributes: JOB_LIST_ATTRIBUTES,
                order: [["createdAt", "DESC"], ["id", "DESC"]],
                limit: pageSize,
                offset: (page - 1) * pageSize,
            });
            return res.status(200).json({
                data: rows,
                pagination: { page, pageSize, total: count, totalPages: Math.ceil(count / pageSize) },
            });
        } catch (error) {
            console.error("Listing imports failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
    getImportById: async (req, res) => {
        if (!/^[1-9]\d*$/.test(req.params.id)) {
            return sendError(res, 404, "NOT_FOUND", "Import not found");
        }

        try {
            const job = await importJobModel.findByPk(req.params.id, { attributes: JOB_DETAIL_ATTRIBUTES });
            // Someone else's job looks the same as a job that does not exist.
            if (!job || (job.userId !== req.user.id && req.user.role !== "admin")) {
                return sendError(res, 404, "NOT_FOUND", "Import not found");
            }
            return res.status(200).json({ ...job.toJSON(), progress: calculateProgress(job) });
        } catch (error) {
            console.error("Loading import failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
    getImportRecords: async (req, res) => {
        return notImplemented(res, "M3.1");
    },
    getImportErrors: async (req, res) => {
        return notImplemented(res, "M2.5");
    },
}

export default importController;
