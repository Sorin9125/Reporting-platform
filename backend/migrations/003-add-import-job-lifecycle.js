// M2.4: why a job failed and when the worker started and finished it
// (docs/architecture.md §2.2). Nullable: a queued job has none of them yet.
const COLUMNS = {
    failureReason: "VARCHAR(64) CHECK (failureReason IS NULL OR status = 'failed')",
    startedAt: "DATETIME",
    finishedAt: "DATETIME",
};

export default {
    async up({ sequelize, transaction }) {
        const existing = await sequelize.getQueryInterface().describeTable("import_jobs", { transaction });
        for (const [name, definition] of Object.entries(COLUMNS)) {
            if (existing[name]) continue;
            await sequelize.query(`ALTER TABLE import_jobs ADD COLUMN ${name} ${definition}`, { transaction });
        }
    },
};
