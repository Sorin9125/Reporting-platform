import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const backendDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportDirectory = path.join(backendDirectory, "coverage");
const reportPath = path.join(reportDirectory, "coverage-report.txt");

fs.mkdirSync(reportDirectory, { recursive: true });
const result = spawnSync(process.execPath, [
    "--experimental-test-coverage",
    "--test-coverage-lines=70",
    "--test-coverage-branches=60",
    "--test",
], {
    cwd: backendDirectory,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
});

const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
fs.writeFileSync(reportPath, output, "utf8");
process.stdout.write(output);
process.stdout.write(`\nCoverage report saved to ${path.relative(backendDirectory, reportPath)}\n`);

if (result.error) {
    process.stderr.write(`${result.error.message}\n`);
    process.exitCode = 1;
} else {
    process.exitCode = result.status ?? 1;
}
