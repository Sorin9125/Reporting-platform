import express from "express";
import dotenv from "dotenv";
import router from "./routes/index.js";

dotenv.config();

const app = express();
app.disable("x-powered-by");
app.use(express.json());
app.use("/api", router);

export default app;
