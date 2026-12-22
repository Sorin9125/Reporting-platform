import express from "express";
import { reportController } from "../controllers/index.js";
import authenticate from "../middleware/authenticate.js";

const router = express.Router();

router.use(authenticate);
router.get("/aggregates", reportController.getAggregates);
router.get("/export", reportController.exportReport);

export default router;
