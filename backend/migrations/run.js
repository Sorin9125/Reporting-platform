import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DataTypes, QueryTypes } from "sequelize";
import db from "../config/db.js";

const migrationsDirectory = import.meta.dirname;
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

        const { default: migration } = await import(pathToFileURL(path.join(migrationsDirectory, migrationFile)).href);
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
