import path from "node:path";
import dotenv from "dotenv";
dotenv.config();

const backendRoot = path.resolve(import.meta.dirname, "..");
const maxUploadMb = Number(process.env.MAX_UPLOAD_MB ?? 50);

if (!Number.isFinite(maxUploadMb) || maxUploadMb <= 0) {
    throw new Error("MAX_UPLOAD_MB must be a positive number");
}

// Uploaded CSVs are kept on disk as <UPLOAD_DIR>/<sha256>.csv (docs/architecture.md §1).
// A relative UPLOAD_DIR is resolved from the backend folder, not the shell's cwd.
const uploadConfig = {
    uploadDir: path.resolve(backendRoot, process.env.UPLOAD_DIR ?? "uploads"),
    maxUploadBytes: Math.floor(maxUploadMb * 1024 * 1024),
    maxUploadMb,
};

export default uploadConfig;
