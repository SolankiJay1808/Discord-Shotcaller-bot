import { config } from '../config.js';
import { AppDatabase } from './sqlite.js';

const db = new AppDatabase(config.dbPath);
const bots = db.listBots();
const profiles = db.listProfiles();
const users = db.listUsers();

console.log(
  `[DB Init] SQLite initialized at ${config.dbPath} (bots=${bots.length}, profiles=${profiles.length}, users=${users.length})`,
);
db.close();
