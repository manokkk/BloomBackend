import { Pool, types } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

// Return PostgreSQL DATE (OID 1082) columns as YYYY-MM-DD strings instead of JS Date objects
types.setTypeParser(1082, (val: string) => val);

const databaseUrl = process.env.DATABASE_URL || '';

export const isDatabaseConfigured = Boolean(
  databaseUrl &&
  !databaseUrl.includes('placeholder') &&
  !databaseUrl.includes('your-neon-') &&
  !databaseUrl.includes('user:password@')
);

const isLocalhost =
  databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');

export const pool = new Pool({
  connectionString: databaseUrl || undefined,
  ssl: isLocalhost ? false : { rejectUnauthorized: false },
});
