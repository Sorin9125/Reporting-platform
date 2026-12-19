const notImplemented = require("../utils/notImplemented");

// Contract: docs/architecture.md §4.3
const importController = {
    uploadImport: async (req, res) => {
        return notImplemented(res, "M2.2");
    },
    getAllImports: async (req, res) => {
        return notImplemented(res, "M2.2");
    },
    getImportById: async (req, res) => {
        return notImplemented(res, "M2.4");
    },
    getImportRecords: async (req, res) => {
        return notImplemented(res, "M3.1");
    },
    getImportErrors: async (req, res) => {
        return notImplemented(res, "M2.5");
    },
}

module.exports = importController;
