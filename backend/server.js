import express from "express";
import dotenv from "dotenv";
import router from "./routes/index.js";

dotenv.config();
const app = express();
app.disable("x-powered-by");

const port = process.env.PORT;


app.use("/api", router);

app.listen(port, () => {
    console.log(`Server started on http://localhost:${port}`);
});
