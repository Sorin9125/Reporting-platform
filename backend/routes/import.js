import express from "express";
import { importController } from "../controllers/index.js";
import authenticate from "../middleware/devAuth.js";
import csvUpload from "../middleware/csvUpload.js";

const router = express.Router();

router.post("", authenticate, csvUpload, importController.uploadImport);
router.get("", authenticate, importController.getAllImports);
router.get("/:id", importController.getImportById);
router.get("/:id/records", importController.getImportRecords);
router.get("/:id/errors", importController.getImportErrors);

export default router;
