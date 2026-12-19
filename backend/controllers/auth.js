const notImplemented = require("../utils/notImplemented");

// Contract: docs/architecture.md §4.2
const authController = {
    register: async (req, res) => {
        return notImplemented(res, "M2.1");
    },
    login: async (req, res) => {
        return notImplemented(res, "M2.1");
    },
    getMe: async (req, res) => {
        return notImplemented(res, "M2.1");
    },
}

module.exports = authController;
