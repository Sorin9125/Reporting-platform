import sendError from "../utils/sendError.js";

const requireRole = (...roles) => (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
        return sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action");
    }
    return next();
};

export default requireRole;
