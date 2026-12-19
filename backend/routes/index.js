const express = require("express");
const router = express.Router();
const userRouter = require("./user");
const authRouter = require("./auth");
const importRouter = require("./import");
const reportRouter = require("./report");

router.use("/user", userRouter);
router.use("/auth", authRouter);
router.use("/imports", importRouter);
router.use("/reports", reportRouter);

module.exports = router;
