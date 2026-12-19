import { userModel } from "../models/index.js";
import sendError from "../utils/sendError.js";

// TEMPORARY stand-in until M2.1 (JWT auth) is merged.
// The caller picks a user with the "X-Dev-User-Id" header. It is refused when
// NODE_ENV=production. M2.1 replaces this file with real token checks that set
// the same req.user = { id, role } shape, so controllers do not change.
const authenticate = async (req, res, next) => {
    if (process.env.NODE_ENV === "production") {
        return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
    }

    const rawUserId = req.get("X-Dev-User-Id");
    if (!rawUserId || !/^[1-9]\d*$/.test(rawUserId)) {
        return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
    }

    try {
        const user = await userModel.findByPk(Number(rawUserId), { attributes: ["id", "role"] });
        if (!user) {
            return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
        }
        req.user = { id: user.id, role: user.role };
        return next();
    } catch (error) {
        console.error("Dev authentication failed:", error);
        return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
    }
};

export default authenticate;
