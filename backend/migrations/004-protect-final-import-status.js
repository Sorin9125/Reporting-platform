// M2.5: completed, partial and failed are final (docs/architecture.md §5), so a
// failed job can never be turned into a completed one.
export default {
    async up({ sequelize, transaction }) {
        await sequelize.query(`
            CREATE TRIGGER IF NOT EXISTS import_jobs_final_status_update
            BEFORE UPDATE OF status ON import_jobs
            WHEN OLD.status IN ('completed', 'partial', 'failed') AND NEW.status != OLD.status
            BEGIN
                SELECT RAISE(ABORT, 'the status of a finished import job cannot change');
            END
        `, { transaction });
    },
};
