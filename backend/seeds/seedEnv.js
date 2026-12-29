// Loaded before the other modules by "npm run seed:db", so migrations and seed
// use their own database file and never the one from .env.
process.env.DB_STORAGE = "seed.sqlite";
