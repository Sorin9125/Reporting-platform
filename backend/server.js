const express = require("express");
const dotenv = require("dotenv");
dotenv.config();
const app = express();
const router = require("./routes");
const db = require("./config/db");

const port = process.env.PORT;


app.get("/reset", async (req, res) => {
    try {
        await db.sync({ alter: true});
        return res.status(200).json({
            message: "Reset successful",
        })
    } catch (error) {
        return res.status(500).json({
            error: error,
        })
    }
})

app.use("/api", router);

app.listen(port, () => {
    console.log(`Server started on http://localhost:${port}`);
});
