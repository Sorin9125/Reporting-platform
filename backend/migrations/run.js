const fs = require("node:fs");
const path = require("node:path");
const { DataTypes, QueryTypes } = require("sequelize");
const db = require("../config/db");

const migrationsDirectory = __dirname;
const metadataTable = "SequelizeMeta";

async function runMigrations() {
    const queryInterface = db.getQueryInterface();
    const tables = await queryInterface.showAllTables();
    if (!tables.includes(metadataTable)) {
        await queryInterface.createTable(metadataTable, {
            name: { type: DataTypes.STRING, allowNull: false, primaryKey: true },
        });
    }

    const appliedRows = await db.query(`SELECT name FROM "${metadataTable}"`, { type: QueryTypes.SELECT });
    const applied = new Set(appliedRows.map((row) => row.name));
    const migrationFiles = fs.readdirSync(migrationsDirectory)
        .filter((file) => /^\d+-.+\.js$/.test(file))
        .sort();

    for (const migrationFile of migrationFiles) {
        if (applied.has(migrationFile)) continue;

        const migration = require(path.join(migrationsDirectory, migrationFile));
        await db.transaction(async (transaction) => {
            await migration.up({ sequelize: db, transaction });
            await queryInterface.insert(null, metadataTable, { name: migrationFile }, { transaction });
        });
        console.log(`Applied migration: ${migrationFile}`);
    }
}

runMigrations()
    .catch((error) => {
        console.error(`Database migration failed: ${error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        await db.close();
    });
