import { importJobModel } from "../models/index.js";
import sendError from "../utils/sendError.js";

const loadImportAccess = async (req, res, next) => {
    const rawId = req.params.id;
    if (!/^[1-9]\d*$/.test(rawId)) {
        return sendError(res, 404, "NOT_FOUND", "Import not found");
    }

    try {
        const job = await importJobModel.findByPk(Number(rawId));
        if (!job || (req.user.role !== "admin" && job.userId !== req.user.id)) {
            return sendError(res, 404, "NOT_FOUND", "Import not found");
        }
        req.importJob = job;
        return next();
    } catch (error) {
        console.error("Loading import access failed:", error);
        return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
    }
};

export default loadImportAccess;
