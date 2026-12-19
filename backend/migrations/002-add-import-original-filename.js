// M2.2: keep the uploaded file's name so the import history can show it
// (docs/architecture.md §2.2). Nullable because jobs created before this
// migration have no name.
export default {
    async up({ sequelize, transaction }) {
        const columns = await sequelize.getQueryInterface().describeTable("import_jobs", { transaction });
        if (columns.originalFilename) return;

        await sequelize.query(`
            ALTER TABLE import_jobs
            ADD COLUMN originalFilename VARCHAR(255)
                CHECK (originalFilename IS NULL OR length(originalFilename) BETWEEN 1 AND 255)
        `, { transaction });
    },
};
