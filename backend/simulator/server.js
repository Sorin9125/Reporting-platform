import enrichmentConfig from "../config/enrichment.js";
import createSimulator from "./app.js";

const mode = process.env.ENRICHMENT_MODE ?? "ok";
const seed = Number(process.env.ENRICHMENT_SEED ?? 1);
// Listens on the port the client calls, so there is only one setting to change.
const port = Number(new URL(enrichmentConfig.baseUrl).port || 80);
const host = "127.0.0.1";

createSimulator({ mode, seed }).listen(port, host, (error) => {
    if (error) throw error;
    console.log(`Enrichment simulator (mode: ${mode}) listening at http://${host}:${port}`);
});
