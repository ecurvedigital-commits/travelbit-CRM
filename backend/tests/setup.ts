import 'dotenv/config';

process.env.NODE_ENV = 'test';
process.env.JOBS_ENABLED = 'false';
process.env.LOG_LEVEL = 'silent';
// Integration tests run against a separate database: TEST_DATABASE_URL, or the dev URL with _test suffix.
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
else if (process.env.DATABASE_URL) process.env.DATABASE_URL = process.env.DATABASE_URL.replace(/\/([^/?]+)(\?|$)/, (_m, db, q) => `/${db.endsWith('_test') ? db : db + '_test'}${q}`);
process.env.JWT_ACCESS_SECRET ||= 'test-access-secret-test-access-secret-0001';
process.env.JWT_REFRESH_SECRET ||= 'test-refresh-secret-test-refresh-secret-01';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
