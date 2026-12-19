// Placeholder response for endpoints defined in docs/architecture.md (M1.3)
// whose implementation belongs to a later task. Uses the documented error format.
const notImplemented = (res, task) => {
    return res.status(501).json({
        error: {
            code: "NOT_IMPLEMENTED",
            message: "This endpoint is not implemented yet",
            details: { task },
        },
    });
};

module.exports = notImplemented;
