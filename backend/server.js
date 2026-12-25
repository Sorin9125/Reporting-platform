import app from "./app.js";
import startImportWorker from "./services/importWorker.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

app.listen(port, host, (error) => {
    if (error) throw error;
    console.log(`Reporting Platform API listening at http://${host}:${port}`);
    startImportWorker();
});
