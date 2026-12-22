const ALLOWED_METHODS = new Set(["GET", "POST", "OPTIONS"]);
const ALLOWED_HEADERS = new Set(["authorization", "content-type"]);

const cors = (req, res, next) => {
    const allowedOrigin = process.env.CORS_ORIGIN || "http://localhost:5173";
    const origin = req.get("Origin");
    res.vary("Origin");

    if (origin && origin === allowedOrigin) {
        res.set("Access-Control-Allow-Origin", allowedOrigin);
        res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
        res.set("Access-Control-Max-Age", "600");
    }

    if (req.method !== "OPTIONS") return next();
    if (!origin) return res.sendStatus(204);
    if (origin !== allowedOrigin) return res.sendStatus(403);

    const requestedMethod = req.get("Access-Control-Request-Method")?.toUpperCase();
    if (requestedMethod && !ALLOWED_METHODS.has(requestedMethod)) return res.sendStatus(403);

    const requestedHeaders = (req.get("Access-Control-Request-Headers") || "")
        .split(",")
        .map((header) => header.trim().toLowerCase())
        .filter(Boolean);
    if (requestedHeaders.some((header) => !ALLOWED_HEADERS.has(header))) return res.sendStatus(403);
    return res.sendStatus(204);
};

export default cors;
