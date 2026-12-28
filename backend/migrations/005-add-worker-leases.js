const COLUMNS = {
    lockedBy: "VARCHAR(64)",
    lockedUntil: "DATETIME",
    heartbeatAt: "DATETIME",
    attemptCount: "INTEGER NOT NULL DEFAULT 0 CHECK (attemptCount >= 0)",
    lastCommittedRow: "INTEGER NOT NULL DEFAULT 0 CHECK (lastCommittedRow >= 0)",
};

export default {
    async up({ sequelize, transaction }) {
        const existing = await sequelize.getQueryInterface().describeTable("import_jobs", { transaction });
        for (const [name, definition] of Object.entries(COLUMNS)) {
            if (!existing[name]) {
                await sequelize.query(`ALTER TABLE import_jobs ADD COLUMN ${name} ${definition}`, { transaction });
            }
        }
        await sequelize.query(
            "CREATE INDEX IF NOT EXISTS import_jobs_expired_lease_idx ON import_jobs(status, lockedUntil)",
            { transaction },
        );
    },
};
