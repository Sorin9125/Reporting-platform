const userModel = require("./user");
const importJobModel = require("./importJob");
const importedRecordModel = require("./importedRecord");
const rowErrorModel = require("./rowError");

userModel.hasMany(importJobModel, {
    as: "importJobs",
    foreignKey: { name: "userId", allowNull: false },
    onDelete: "CASCADE",
});
importJobModel.belongsTo(userModel, {
    as: "user",
    foreignKey: { name: "userId", allowNull: false },
});
importJobModel.hasMany(importedRecordModel, {
    as: "records",
    foreignKey: { name: "importJobId", allowNull: false },
    onDelete: "CASCADE",
});
importedRecordModel.belongsTo(importJobModel, {
    as: "importJob",
    foreignKey: { name: "importJobId", allowNull: false },
});
importJobModel.hasMany(rowErrorModel, {
    as: "rowErrors",
    foreignKey: { name: "importJobId", allowNull: false },
    onDelete: "CASCADE",
});
rowErrorModel.belongsTo(importJobModel, {
    as: "importJob",
    foreignKey: { name: "importJobId", allowNull: false },
});

module.exports = {
    userModel,
    importJobModel,
    importedRecordModel,
    rowErrorModel,
}
