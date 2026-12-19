import express from "express";
import { authController } from "../controllers/index.js";

const router = express.Router();

router.post("/register", authController.register);
router.post("/login", authController.login);
router.get("/me", authController.getMe);

export default router;
