import { userModel } from "../models/index.js";
import sendError from "../utils/sendError.js";

const userController = {
    getAllUsers: async (req, res) => {
        const parsePositiveInt = (value, fallback) => {
            if (value === undefined) return fallback;
            return /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN;
        };
        const page = parsePositiveInt(req.query.page, 1);
        const pageSize = parsePositiveInt(req.query.pageSize, 20);
        const details = [];
        if (Number.isNaN(page)) details.push({ field: "page", message: "must be a positive integer" });
        if (Number.isNaN(pageSize) || pageSize > 100) {
            details.push({ field: "pageSize", message: "must be between 1 and 100" });
        }
        const role = req.query.role;
        if (role !== undefined && !["user", "admin"].includes(role)) {
            details.push({ field: "role", message: "must be user or admin" });
        }
        const sort = req.query.sort ?? "createdAt";
        if (!["createdAt", "email"].includes(sort)) {
            details.push({ field: "sort", message: "must be createdAt or email" });
        }
        if (details.length) return sendError(res, 400, "VALIDATION_FAILED", "Request validation failed", details);

        try {
            const { rows, count } = await userModel.findAndCountAll({
                where: role ? { role } : {},
                attributes: ["id", "firstName", "email", "role", "createdAt"],
                order: [[sort, "ASC"], ["id", "ASC"]],
                limit: pageSize,
                offset: (page - 1) * pageSize,
            });
            return res.status(200).json({
                data: rows,
                pagination: { page, pageSize, total: count, totalPages: Math.ceil(count / pageSize) },
            });
        } catch (error) {
            console.error("Listing users failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
};

export default userController;
