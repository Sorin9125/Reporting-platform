const {Sequelize} = require("sequelize");
const dotenv = require("dotenv");
dotenv.config();

const db = new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASSWORD, {
    dialect: "sqlite",
    storage: process.env.DB_STORAGE,
});

module.exports = db;