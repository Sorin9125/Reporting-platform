import express from "express";
import userRouter from "./user.js";
import authRouter from "./auth.js";
import importRouter from "./import.js";
import reportRouter from "./report.js";

const router = express.Router();

router.use("/users", userRouter);
router.use("/auth", authRouter);
router.use("/imports", importRouter);
router.use("/reports", reportRouter);

export default router;
