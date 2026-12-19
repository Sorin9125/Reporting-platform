import os from "node:os";
import path from "node:path";

// Imported first by every test file. ES module imports are evaluated in order,
// so these variables are set before config/db.js creates the Sequelize instance.
process.env.DB_NAME = "reporting_platform_test";
process.env.DB_USER = "";
process.env.DB_PASSWORD = "";
process.env.DB_STORAGE = ":memory:";
process.env.UPLOAD_DIR = path.join(os.tmpdir(), `reporting-platform-test-uploads-${process.pid}`);
process.env.MAX_UPLOAD_MB = "1";
delete process.env.NODE_ENV;
