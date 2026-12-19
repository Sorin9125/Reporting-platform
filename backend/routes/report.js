import express from "express";
import { reportController } from "../controllers/index.js";

const router = express.Router();

router.get("/aggregates", reportController.getAggregates);
router.get("/export", reportController.exportReport);

export default router;
