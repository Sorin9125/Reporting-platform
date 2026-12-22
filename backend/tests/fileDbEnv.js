import os from "node:os";
import path from "node:path";

// Imported right after testEnv.js by tests that need a database file. With
// ":memory:" every query shares one connection, so locks between a transaction
// and other queries would never show up.
process.env.DB_STORAGE = path.join(os.tmpdir(), `reporting-platform-test-${process.pid}.sqlite`);
