const {DataTypes} = require("sequelize");
const db = require("../config/db");

const importedRecordModel = db.define("imported_records", {
    id: { primaryKey: true, type: DataTypes.INTEGER, autoIncrement: true },
    importJobId: { type: DataTypes.INTEGER, allowNull: false },
    sourceRowNumber: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1 } },
    payload: {
        type: DataTypes.JSON,
        allowNull: false,
        validate: {
            isObject(value) {
                if (value === null || typeof value !== "object" || Array.isArray(value)) {
                    throw new Error("payload must be a JSON object");
                }
            },
        },
    },
}, {
    freezeTableName: true,
    indexes: [{ unique: true, fields: ["importJobId", "sourceRowNumber"] }],
});

module.exports = importedRecordModel;
