import "./seedEnv.js";
import db from "../config/db.js";
import seedDatabase, { SEED_PASSWORD, USERS } from "./seedDatabase.js";

db.options.logging = false;

const run = async () => {
    // The seeded accounts have a public password.
    if (process.env.NODE_ENV === "production") throw new Error("the seed must not run in production");

    const jobs = await seedDatabase();
    for (const { id, originalFilename, status, totalRows, importedRowCount, errorRowCount } of jobs) {
        console.log(`Job ${id} ${originalFilename}: ${status}, ${totalRows} rows, ${importedRowCount} imported, ${errorRowCount} errors`);
    }
    console.log(`Users: ${USERS.map(({ email }) => email).join(", ")} (password: ${SEED_PASSWORD})`);
};

run()
    .catch((error) => {
        console.error(`Seeding failed: ${error.message}`);
        console.error("To start over, delete backend/seed.sqlite and run the command again.");
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.close();
    });
