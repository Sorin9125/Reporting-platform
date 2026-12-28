import { DataTypes } from "sequelize";
import db from "../config/db.js";

const importJobModel = db.define("import_jobs", {
    id: { primaryKey: true, type: DataTypes.INTEGER, autoIncrement: true },
    userId: { type: DataTypes.INTEGER, allowNull: false },
    fileHash: {
        type: DataTypes.STRING(64),
        allowNull: false,
        validate: { is: /^[a-f0-9]{64}$/ },
    },
    originalFilename: {
        type: DataTypes.STRING(255),
        allowNull: true,
        validate: { len: [1, 255] },
    },
    status: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: "queued",
        validate: { isIn: [["queued", "processing", "completed", "partial", "failed"]] },
    },
    totalRows: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, validate: { min: 0 } },
    importedRowCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, validate: { min: 0 } },
    errorRowCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, validate: { min: 0 } },
    failureReason: { type: DataTypes.STRING(64), allowNull: true },
    startedAt: { type: DataTypes.DATE, allowNull: true },
    finishedAt: { type: DataTypes.DATE, allowNull: true },
    lockedBy: { type: DataTypes.STRING(64), allowNull: true },
    lockedUntil: { type: DataTypes.DATE, allowNull: true },
    heartbeatAt: { type: DataTypes.DATE, allowNull: true },
    attemptCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, validate: { min: 0 } },
    lastCommittedRow: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0, validate: { min: 0 } },
}, {
    freezeTableName: true,
    indexes: [
        { unique: true, fields: ["userId", "fileHash"] },
        { fields: ["userId", "status"] },
    ],
});

export default importJobModel;
