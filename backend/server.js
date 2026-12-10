const express = require("express");
const dotenv = require("dotenv");
dotenv.config();
const app = express();
app.disable("x-powered-by");
const router = require("./routes");

const port = process.env.PORT;


app.use("/api", router);

app.listen(port, () => {
    console.log(`Server started on http://localhost:${port}`);
});
