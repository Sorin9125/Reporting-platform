import express from "express";
import { importController } from "../controllers/index.js";
import authenticate from "../middleware/authenticate.js";
import loadImportAccess from "../middleware/loadImportAccess.js";
import csvUpload from "../middleware/csvUpload.js";

const router = express.Router();

router.use(authenticate);
router.post("", csvUpload, importController.uploadImport);
router.get("", importController.getAllImports);
router.get("/:id", loadImportAccess, importController.getImportById);
router.get("/:id/records", loadImportAccess, importController.getImportRecords);
router.get("/:id/errors", loadImportAccess, importController.getImportErrors);

export default router;
