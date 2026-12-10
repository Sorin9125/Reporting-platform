const { QueryTypes } = require("sequelize");

const TABLES = {
    users: "users",
};

async function tableExists(sequelize, tableName, transaction) {
    const tables = await sequelize.query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = :tableName",
        { replacements: { tableName }, type: QueryTypes.SELECT, transaction },
    );
    return tables.length > 0;
}

async function createTables(sequelize, transaction) {
    await sequelize.query(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            firstName VARCHAR(255) NOT NULL,
            email VARCHAR(254) COLLATE NOCASE NOT NULL UNIQUE,
            passwordHash VARCHAR(255) NOT NULL,
            role VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
            createdAt DATETIME NOT NULL,
            updatedAt DATETIME NOT NULL
        )
    `, { transaction });

    await sequelize.query(`
        CREATE TABLE IF NOT EXISTS import_jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            fileHash CHAR(64) NOT NULL
                CHECK (length(fileHash) = 64 AND fileHash NOT GLOB '*[^a-f0-9]*'),
            status VARCHAR(16) NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'processing', 'completed', 'partial', 'failed')),
            totalRows INTEGER NOT NULL DEFAULT 0 CHECK (totalRows >= 0),
            importedRowCount INTEGER NOT NULL DEFAULT 0 CHECK (importedRowCount >= 0),
            errorRowCount INTEGER NOT NULL DEFAULT 0 CHECK (errorRowCount >= 0),
            createdAt DATETIME NOT NULL,
            updatedAt DATETIME NOT NULL,
            CHECK (importedRowCount + errorRowCount <= totalRows),
            CHECK (status != 'completed' OR (errorRowCount = 0 AND importedRowCount = totalRows)),
            CHECK (status != 'partial' OR (errorRowCount > 0 AND importedRowCount + errorRowCount = totalRows)),
            UNIQUE (userId, fileHash)
        )
    `, { transaction });

    await sequelize.query(`
        CREATE TABLE IF NOT EXISTS imported_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            importJobId INTEGER NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
            sourceRowNumber INTEGER NOT NULL CHECK (sourceRowNumber > 0),
            payload JSON NOT NULL
                CHECK (json_valid(payload) AND json_type(payload) = 'object'),
            createdAt DATETIME NOT NULL,
            updatedAt DATETIME NOT NULL,
            UNIQUE (importJobId, sourceRowNumber)
        )
    `, { transaction });

    await sequelize.query(`
        CREATE TABLE IF NOT EXISTS row_errors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            importJobId INTEGER NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
            sourceRowNumber INTEGER NOT NULL CHECK (sourceRowNumber > 0),
            issues JSON NOT NULL
                CHECK (json_valid(issues) AND json_type(issues) = 'array' AND json_array_length(issues) > 0),
            createdAt DATETIME NOT NULL,
            updatedAt DATETIME NOT NULL,
            UNIQUE (importJobId, sourceRowNumber)
        )
    `, { transaction });

    await sequelize.query(`CREATE INDEX IF NOT EXISTS import_jobs_user_status_idx ON import_jobs(userId, status)`, { transaction });
    await sequelize.query(`CREATE INDEX IF NOT EXISTS imported_records_job_idx ON imported_records(importJobId)`, { transaction });
    await sequelize.query(`CREATE INDEX IF NOT EXISTS row_errors_job_idx ON row_errors(importJobId)`, { transaction });

    await sequelize.query(`
        CREATE TRIGGER IF NOT EXISTS imported_records_no_row_error_insert
        BEFORE INSERT ON imported_records
        WHEN EXISTS (
            SELECT 1 FROM row_errors
            WHERE importJobId = NEW.importJobId AND sourceRowNumber = NEW.sourceRowNumber
        )
        BEGIN
            SELECT RAISE(ABORT, 'source row already has a validation error');
        END
    `, { transaction });
    await sequelize.query(`
        CREATE TRIGGER IF NOT EXISTS imported_records_no_row_error_update
        BEFORE UPDATE OF importJobId, sourceRowNumber ON imported_records
        WHEN EXISTS (
            SELECT 1 FROM row_errors
            WHERE importJobId = NEW.importJobId AND sourceRowNumber = NEW.sourceRowNumber
        )
        BEGIN
            SELECT RAISE(ABORT, 'source row already has a validation error');
        END
    `, { transaction });
    await sequelize.query(`
        CREATE TRIGGER IF NOT EXISTS row_errors_no_imported_record_insert
        BEFORE INSERT ON row_errors
        WHEN EXISTS (
            SELECT 1 FROM imported_records
            WHERE importJobId = NEW.importJobId AND sourceRowNumber = NEW.sourceRowNumber
        )
        BEGIN
            SELECT RAISE(ABORT, 'source row already has an imported record');
        END
    `, { transaction });
    await sequelize.query(`
        CREATE TRIGGER IF NOT EXISTS row_errors_no_imported_record_update
        BEFORE UPDATE OF importJobId, sourceRowNumber ON row_errors
        WHEN EXISTS (
            SELECT 1 FROM imported_records
            WHERE importJobId = NEW.importJobId AND sourceRowNumber = NEW.sourceRowNumber
        )
        BEGIN
            SELECT RAISE(ABORT, 'source row already has an imported record');
        END
    `, { transaction });
}

module.exports = {
    async up({ sequelize, transaction }) {
        if (await tableExists(sequelize, TABLES.users, transaction)) {
            const columns = await sequelize.getQueryInterface().describeTable(TABLES.users, { transaction });
            const requiredColumns = ["email", "passwordHash", "role"];
            const isLegacySchema = requiredColumns.some((column) => !columns[column]);

            if (isLegacySchema) {
                const [result] = await sequelize.query("SELECT COUNT(*) AS count FROM users", { transaction });
                if (Number(result[0].count) > 0) {
                    throw new Error(
                        "Cannot migrate legacy users: existing accounts need real email addresses and password hashes before the new required columns can be added.",
                    );
                }
                await sequelize.query("DROP TABLE users", { transaction });
            }
        }

        await createTables(sequelize, transaction);
    },
};
