const express = require("express");
const router = express.Router();
const { importController } = require("../controllers");

router.post("", importController.uploadImport);
router.get("", importController.getAllImports);
router.get("/:id", importController.getImportById);
router.get("/:id/records", importController.getImportRecords);
router.get("/:id/errors", importController.getImportErrors);

module.exports = router;
