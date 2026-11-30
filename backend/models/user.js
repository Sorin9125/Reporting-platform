const {DataTypes} = require("sequelize");
const db = require("../config/db");

const userModel = db.define("users", {
    id: {
        primaryKey: true,
        type: DataTypes.BIGINT,
        autoIncrement: true,
    },
    firstName: {
        type: DataTypes.STRING,
        allowNull: false,
    }
}, {
    freezeTableName: true,
});

module.exports = userModel;