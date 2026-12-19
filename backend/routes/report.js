const express = require("express");
const router = express.Router();
const { reportController } = require("../controllers");

router.get("/aggregates", reportController.getAggregates);
router.get("/export", reportController.exportReport);

module.exports = router;
