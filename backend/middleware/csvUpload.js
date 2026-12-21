import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import busboy from "busboy";
import uploadConfig from "../config/upload.js";
import sendError from "../utils/sendError.js";

// Browsers (especially on Windows) send CSV files with several MIME types.
const CSV_MIME_TYPES = new Set([
    "text/csv",
    "application/csv",
    "text/plain",
    "application/vnd.ms-excel",
    "application/octet-stream",
]);

const isCsvFile = (filename, mimeType) =>
    path.extname(filename ?? "").toLowerCase() === ".csv" && CSV_MIME_TYPES.has((mimeType ?? "").toLowerCase());

const removeFile = async (filePath) => {
    if (!filePath) return;
    await fs.promises.rm(filePath, { force: true }).catch(() => {});
};

// Passes chunks through unchanged while feeding them to SHA-256 and counting bytes.
const createHashingStream = () => {
    const hash = createHash("sha256");
    let size = 0;
    const stream = new Transform({
        transform(chunk, encoding, callback) {
            hash.update(chunk);
            size += chunk.length;
            callback(null, chunk);
        },
    });
    return { stream, digest: () => hash.digest("hex"), size: () => size };
};

// Parses a multipart/form-data request with one CSV in the "file" field.
// The file is streamed to a temporary file in UPLOAD_DIR while its SHA-256 is
// computed, so it is never held in memory. On success it sets
// req.upload = { tempPath, sha256, size, originalFilename } and calls next().
// The response is only sent after the whole request body has been read.
const csvUpload = (req, res, next) => {
    if (!req.is("multipart/form-data")) {
        return sendError(res, 400, "VALIDATION_FAILED", "Request must be multipart/form-data", [
            { field: "file", message: "a CSV file is required" },
        ]);
    }

    let parser;
    try {
        parser = busboy({
            headers: req.headers,
            defParamCharset: "utf8",
            limits: { files: 1, fileSize: uploadConfig.maxUploadBytes, fields: 20, parts: 25 },
        });
    } catch {
        return sendError(res, 400, "VALIDATION_FAILED", "Malformed multipart request");
    }

    let failure = null; // [status, code, message, details]
    let upload = null;
    let tempPath = null;
    let fileWork = Promise.resolve();
    let finished = false;
    let clientGone = false;

    const fail = (...args) => {
        if (!failure) failure = args;
    };

    const finish = async () => {
        if (finished) return;
        finished = true;
        await fileWork;
        if (!failure && !upload) {
            fail(400, "VALIDATION_FAILED", "No file uploaded", [{ field: "file", message: "a CSV file is required" }]);
        }
        if (failure) {
            await removeFile(tempPath);
            return sendError(res, ...failure);
        }
        req.upload = upload;
        return next();
    };

    parser.on("file", (fieldName, fileStream, info) => {
        if (fieldName !== "file" || failure || upload || tempPath) {
            fileStream.resume();
            return;
        }
        if (!isCsvFile(info.filename, info.mimeType)) {
            fail(415, "UNSUPPORTED_FILE_TYPE", "Only .csv files are accepted");
            fileStream.resume();
            return;
        }

        const originalFilename = path.basename(info.filename).slice(0, 255);
        tempPath = path.join(uploadConfig.uploadDir, `.upload-${randomUUID()}.tmp`);
        const hashing = createHashingStream();

        fileWork = (async () => {
            try {
                await fs.promises.mkdir(uploadConfig.uploadDir, { recursive: true });
                await pipeline(fileStream, hashing.stream, fs.createWriteStream(tempPath));
            } catch (error) {
                if (!clientGone) console.error("Saving upload failed:", error);
                fileStream.resume();
                return fail(500, "INTERNAL_ERROR", "Unexpected server error");
            }
            if (fileStream.truncated) {
                return fail(413, "FILE_TOO_LARGE", `File exceeds the ${uploadConfig.maxUploadMb} MB limit`, {
                    maxUploadMb: uploadConfig.maxUploadMb,
                });
            }
            if (hashing.size() === 0) {
                return fail(400, "VALIDATION_FAILED", "Uploaded file is empty", [
                    { field: "file", message: "file must not be empty" },
                ]);
            }
            upload = { tempPath, sha256: hashing.digest(), size: hashing.size(), originalFilename };
        })();
    });

    parser.on("close", finish);
    parser.on("error", () => {
        fail(400, "VALIDATION_FAILED", "Malformed multipart request");
        req.unpipe(parser);
        req.resume();
        void finish();
    });
    req.on("close", () => {
        if (req.complete) return;
        // Client went away mid-upload: nothing to answer, just clean up.
        clientGone = true;
        finished = true;
        parser.destroy();
        void fileWork.finally(() => removeFile(tempPath));
    });

    req.pipe(parser);
};

export default csvUpload;
