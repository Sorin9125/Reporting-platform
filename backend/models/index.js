import userModel from "./user.js";
import importJobModel from "./importJob.js";
import importedRecordModel from "./importedRecord.js";
import rowErrorModel from "./rowError.js";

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

export {
    userModel,
    importJobModel,
    importedRecordModel,
    rowErrorModel,
}
