export default {
    async up({ sequelize, transaction }) {
        // The new covering keyset index replaces the old importJobId-only index.
        await sequelize.query("DROP INDEX IF EXISTS imported_records_job_idx", { transaction });
        await sequelize.query(`
            CREATE INDEX IF NOT EXISTS imported_records_job_id_cursor_idx
            ON imported_records(importJobId, id)
        `, { transaction });
        await sequelize.query(`
            CREATE INDEX IF NOT EXISTS import_jobs_user_created_status_idx
            ON import_jobs(userId, createdAt, status)
        `, { transaction });
        await sequelize.query(`
            CREATE INDEX IF NOT EXISTS imported_records_job_category_idx
            ON imported_records(importJobId, json_extract(payload, '$.category'), id)
        `, { transaction });
        await sequelize.query(`
            CREATE INDEX IF NOT EXISTS imported_records_job_currency_idx
            ON imported_records(importJobId, json_extract(payload, '$.currency'), id)
        `, { transaction });
        await sequelize.query(`
            CREATE INDEX IF NOT EXISTS imported_records_job_date_idx
            ON imported_records(importJobId, json_extract(payload, '$.date'), id)
        `, { transaction });
    },
};
