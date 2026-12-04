// Environment for end-to-end tests: a dedicated database and Redis database that tests may wipe.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://lms:lms@127.0.0.1:5432/lms_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379/15';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.CORS_ORIGINS = 'http://localhost:5173';
process.env.STORAGE_DIR = require('node:path').join(require('node:os').tmpdir(), 'lms-test-storage');
process.env.OTP_DEV_ECHO = 'true';
process.env.DEMO_MODE = 'true';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'Admin-Password-123';
// Generous by default so busy test files are not throttled; the rate-limit tests set their own low limit.
process.env.RATE_LIMIT_GLOBAL_PER_MIN = process.env.RATE_LIMIT_GLOBAL_PER_MIN || '100000';
