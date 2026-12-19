const notImplemented = require("../utils/notImplemented");

// Contract: docs/architecture.md §4.4
const reportController = {
    getAggregates: async (req, res) => {
        return notImplemented(res, "M3.2");
    },
    exportReport: async (req, res) => {
        return notImplemented(res, "M3.2");
    },
}

module.exports = reportController;
