import express from "express";
import { userController } from "../controllers/index.js";
import authenticate from "../middleware/authenticate.js";
import requireRole from "../middleware/requireRole.js";

const router = express.Router();

router.get("", authenticate, requireRole("admin"), userController.getAllUsers);

export default router;
