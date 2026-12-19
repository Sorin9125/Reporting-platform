// Sends an error in the shared format from docs/architecture.md §3.3:
// { error: { code, message, details? } }
const sendError = (res, status, code, message, details) => {
    const error = { code, message };
    if (details !== undefined) error.details = details;
    return res.status(status).json({ error });
};

export default sendError;
