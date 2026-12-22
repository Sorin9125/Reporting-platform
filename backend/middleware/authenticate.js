import jwt from "jsonwebtoken";
import { userModel } from "../models/index.js";
import sendError from "../utils/sendError.js";

const authenticate = async (req, res, next) => {
    const header = req.get("Authorization");
    const match = typeof header === "string" && /^Bearer\s+([^\s]+)$/i.exec(header);
    if (!match) {
        return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
        console.error("JWT_SECRET is not configured");
        return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
    }

    let claims;
    try {
        claims = jwt.verify(match[1], secret, { algorithms: ["HS256"] });
    } catch (error) {
        if (error instanceof jwt.TokenExpiredError) {
            return sendError(res, 401, "TOKEN_EXPIRED", "Authentication token has expired");
        }
        return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
    }

    const id = Number(claims.sub);
    if (!Number.isSafeInteger(id) || id < 1 || !["user", "admin"].includes(claims.role)) {
        return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
    }
    try {
        const account = await userModel.findByPk(id, { attributes: ["id", "role"] });
        if (!account) return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
        req.user = { id: account.id, role: account.role };
        return next();
    } catch (error) {
        console.error("Loading authenticated account failed:", error);
        return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
    }
};

export default authenticate;
