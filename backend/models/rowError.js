const {DataTypes} = require("sequelize");
const db = require("../config/db");

const rowErrorModel = db.define("row_errors", {
    id: { primaryKey: true, type: DataTypes.INTEGER, autoIncrement: true },
    importJobId: { type: DataTypes.INTEGER, allowNull: false },
    sourceRowNumber: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1 } },
    issues: {
        type: DataTypes.JSON,
        allowNull: false,
        validate: {
            isNonEmptyArray(value) {
                if (!Array.isArray(value) || value.length === 0) {
                    throw new Error("issues must be a non-empty array");
                }
            },
        },
    },
}, {
    freezeTableName: true,
    indexes: [{ unique: true, fields: ["importJobId", "sourceRowNumber"] }],
});

module.exports = rowErrorModel;
