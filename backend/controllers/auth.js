import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { UniqueConstraintError } from "sequelize";
import { userModel } from "../models/index.js";
import sendError from "../utils/sendError.js";

const DUMMY_PASSWORD_HASH = bcrypt.hashSync("not-a-real-password", 12);

const profile = (user) => ({
    id: user.id,
    firstName: user.firstName,
    email: user.email,
    role: user.role,
});

function validateCredentials(body, { registration = false } = {}) {
    const details = [];
    const firstName = typeof body?.firstName === "string" ? body.firstName.trim() : "";
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";

    if (registration && (!firstName || firstName.length > 255)) {
        details.push({ field: "firstName", message: "must be between 1 and 255 characters" });
    }
    const atIndex = email.indexOf("@");
    const domain = atIndex >= 0 ? email.slice(atIndex + 1) : "";
    const domainDot = domain.indexOf(".");
    if (!email || email.length > 254 || /\s/.test(email) || atIndex <= 0 || atIndex !== email.lastIndexOf("@") || domainDot <= 0 || domainDot === domain.length - 1) {
        details.push({ field: "email", message: "must be a valid email address" });
    }
    if (registration && (password.length < 8 || Buffer.byteLength(password, "utf8") > 72)) {
        details.push({ field: "password", message: "must be at least 8 characters and no more than 72 UTF-8 bytes" });
    }
    if (!registration && !password) details.push({ field: "password", message: "is required" });
    return { details, firstName, email, password };
}

function signingOptions() {
    if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is not configured");
    return {
        secret: process.env.JWT_SECRET,
        expiresIn: process.env.JWT_EXPIRES_IN || "1h",
    };
}

const authController = {
    register: async (req, res) => {
        const fields = validateCredentials(req.body, { registration: true });
        if (fields.details.length) {
            return sendError(res, 400, "VALIDATION_FAILED", "Request validation failed", fields.details);
        }

        try {
            const user = await userModel.create({
                firstName: fields.firstName,
                email: fields.email,
                passwordHash: await bcrypt.hash(fields.password, 12),
                role: "user",
            });
            return res.status(201).json(profile(user));
        } catch (error) {
            if (error instanceof UniqueConstraintError) {
                return sendError(res, 409, "EMAIL_TAKEN", "An account with this email already exists");
            }
            if (error.name === "SequelizeValidationError") {
                return sendError(res, 400, "VALIDATION_FAILED", "Request validation failed", [
                    { field: "email", message: "must be a valid email address" },
                ]);
            }
            console.error("Registering user failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
    login: async (req, res) => {
        const fields = validateCredentials(req.body);
        if (fields.details.length) {
            return sendError(res, 400, "VALIDATION_FAILED", "Request validation failed", fields.details);
        }

        try {
            const user = await userModel.findOne({ where: { email: fields.email } });
            const passwordMatches = user
                ? await bcrypt.compare(fields.password, user.passwordHash)
                : await bcrypt.compare(fields.password, DUMMY_PASSWORD_HASH);
            if (!user || !passwordMatches) {
                return sendError(res, 401, "UNAUTHENTICATED", "Email or password is incorrect");
            }

            const { secret, expiresIn } = signingOptions();
            const token = jwt.sign({ role: user.role }, secret, {
                algorithm: "HS256",
                subject: String(user.id),
                expiresIn,
            });
            return res.status(200).json({ token, user: profile(user) });
        } catch (error) {
            console.error("Signing in failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
    getMe: async (req, res) => {
        try {
            const user = await userModel.findByPk(req.user.id, {
                attributes: ["id", "firstName", "email", "role"],
            });
            if (!user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication is required");
            return res.status(200).json(profile(user));
        } catch (error) {
            console.error("Loading current user failed:", error);
            return sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
        }
    },
};

export default authController;
