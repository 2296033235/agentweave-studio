import type Database from 'better-sqlite3';
import type { ServerConfig } from './config';
import type { SecretBox } from './crypto';
import type { DB } from './db/client';

export interface AppContext {
  db: DB;
  sqlite: Database.Database;
  secrets: SecretBox;
  config: ServerConfig;
}
