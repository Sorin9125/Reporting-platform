import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import writeCsvFile, { checkOptions } from "./csvGenerator.js";

// Usage: docs/testing.md, "Synthetic data"
const defaultOutput = path.resolve(import.meta.dirname, "..", "seed-data");

const generateFiles = async () => {
    const { values } = parseArgs({
        options: {
            rows: { type: "string", default: "100000" },
            "error-rate": { type: "string", default: "0" },
            seed: { type: "string", default: "1" },
            files: { type: "string", default: "1" },
            out: { type: "string", default: defaultOutput },
        },
    });
    const rows = Number(values.rows);
    const errorRate = Number(values["error-rate"]);
    const firstSeed = Number(values.seed);
    const files = Number(values.files);
    if (!Number.isInteger(files) || files <= 0) throw new Error("files must be a positive integer");
    // Every file has its own seed; the last one is the highest.
    checkOptions({ rows, errorRate, seed: firstSeed });
    checkOptions({ rows, errorRate, seed: firstSeed + files - 1 });

    fs.mkdirSync(values.out, { recursive: true });
    for (let seed = firstSeed; seed < firstSeed + files; seed++) {
        const percent = Number((errorRate * 100).toFixed(4));
        const filePath = path.join(values.out, `import-${rows}-rows-${percent}pct-seed-${seed}.csv`);
        const { fileHash, size, invalidRows } = await writeCsvFile(filePath, { rows, errorRate, seed });
        console.log(`${filePath}\n  ${rows} rows, ${invalidRows} invalid, ${size} bytes, sha256 ${fileHash}`);
    }
};

generateFiles().catch((error) => {
    console.error(`Generating CSV files failed: ${error.message}`);
    process.exitCode = 1;
});
