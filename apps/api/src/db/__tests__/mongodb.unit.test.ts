import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadMongoConfigFromEnv, sanitizeMongoErrorMessage } from '../mongodb.js';

describe('MongoDB configuration and error sanitization', () => {
  it('returns null when MONGODB_URI is unset or blank', () => {
    assert.equal(loadMongoConfigFromEnv({}), null);
    assert.equal(loadMongoConfigFromEnv({ MONGODB_URI: '   ' }), null);
  });

  it('parses valid mongodb:// and mongodb+srv:// URIs with default database', () => {
    const local = loadMongoConfigFromEnv({
      MONGODB_URI: 'mongodb://127.0.0.1:27017',
    });
    assert.deepEqual(local, {
      uri: 'mongodb://127.0.0.1:27017',
      database: 'databridge_platform',
      maxPoolSize: 10,
      serverSelectionTimeoutMs: 5_000,
      connectTimeoutMs: 5_000,
    });

    const atlas = loadMongoConfigFromEnv({
      MONGODB_URI: 'mongodb+srv://cluster0.example.mongodb.net/databridge_platform',
      MONGODB_DATABASE: 'custom_meta_db',
    });
    assert.equal(atlas?.uri, 'mongodb+srv://cluster0.example.mongodb.net/databridge_platform');
    assert.equal(atlas?.database, 'custom_meta_db');
  });

  it('rejects invalid URI protocols', () => {
    assert.throws(
      () =>
        loadMongoConfigFromEnv({
          MONGODB_URI: 'postgresql://user:pass@localhost:5432/db',
        }),
      /must start with mongodb:\/\/ or mongodb\+srv:\/\//,
    );
  });

  it('rejects forbidden characters in MONGODB_DATABASE', () => {
    assert.throws(
      () =>
        loadMongoConfigFromEnv({
          MONGODB_URI: 'mongodb://127.0.0.1:27017',
          MONGODB_DATABASE: 'bad/db.name',
        }),
      /forbidden database name characters/,
    );
  });

  it('redacts MongoDB credentials from error messages', () => {
    const fakeUser = 'test-user';
    const fakePass = 'test-placeholder';
    const fakeSrvUri = `mongodb+srv://${fakeUser}:${fakePass}@example.invalid/databridge?retryWrites=true`;
    const sanitized = sanitizeMongoErrorMessage(
      new Error(`Failed connecting to ${fakeSrvUri}`),
    );
    assert.equal(sanitized.includes(fakePass), false);
    assert.equal(sanitized.includes(`${fakeUser}:`), false);
    assert.equal(sanitized.includes('mongodb://[REDACTED]'), true);

    const plainUser = 'local-user';
    const plainPass = 'local-placeholder';
    const plainSanitized = sanitizeMongoErrorMessage(
      `Cannot reach mongodb://${plainUser}:${plainPass}@localhost:27017/meta`,
    );
    assert.equal(plainSanitized.includes(plainPass), false);
    assert.equal(plainSanitized.includes('mongodb://[REDACTED]'), true);
  });
});
