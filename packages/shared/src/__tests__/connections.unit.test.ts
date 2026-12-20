import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_DATABASE_PORTS,
  isCompatibleConnectionRole,
  toConnectionResponseDto,
  validateCreateConnectionRequest,
  validateUpdateConnectionRequest,
  type StoredConnectionRecord,
} from '../connections.js';

const validCreatePayload = {
  name: '  Local PostgreSQL  ',
  projectId: 'proj-1',
  databaseType: 'postgresql',
  role: 'SOURCE',
  agentId: 'agent-1',
  config: {
    host: 'localhost',
    port: DEFAULT_DATABASE_PORTS.postgresql,
    databaseName: 'company_db',
    username: 'databridge_reader',
    sslMode: 'disable',
  },
  secret: {
    password: 'transient-secret-value',
  },
};

describe('shared connection contracts', () => {
  it('accepts a valid create request and trims string fields', () => {
    const result = validateCreateConnectionRequest(validCreatePayload);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.name, 'Local PostgreSQL');
      assert.equal(result.value.config.port, 5432);
      assert.equal(result.value.config.sslMode, 'disable');
    }
  });

  it('validates databaseType and role compatibility', () => {
    assert.equal(isCompatibleConnectionRole('postgresql', 'SOURCE'), true);
    assert.equal(isCompatibleConnectionRole('postgresql', 'TARGET'), true);
    assert.equal(isCompatibleConnectionRole('mysql', 'SOURCE'), true);
    assert.equal(isCompatibleConnectionRole('mysql', 'TARGET'), true);
    assert.equal(isCompatibleConnectionRole('oracle', 'SOURCE'), false);
    assert.equal(isCompatibleConnectionRole('oracle', 'TARGET'), true);

    const invalid = validateCreateConnectionRequest({
      ...validCreatePayload,
      databaseType: 'oracle',
      role: 'SOURCE',
    });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.ok(invalid.errors['role']);
    }
  });

  it('rejects malformed host, invalid port, control characters and missing password', () => {
    const invalid = validateCreateConnectionRequest({
      ...validCreatePayload,
      config: {
        host: 'postgresql://localhost',
        port: 70000,
        databaseName: 'bad\ndb',
        username: '',
        sslMode: 'invalid',
      },
      secret: { password: '' },
    });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.ok(invalid.errors['config.host']);
      assert.ok(invalid.errors['config.port']);
      assert.ok(invalid.errors['config.databaseName']);
      assert.ok(invalid.errors['config.username']);
      assert.ok(invalid.errors['config.sslMode']);
      assert.ok(invalid.errors['secret.password']);
    }
  });

  it('supports metadata-only updates and explicit password rotation', () => {
    const metadataOnly = validateUpdateConnectionRequest({
      name: 'Primary PG',
      config: { port: 5433 },
    });
    assert.equal(metadataOnly.ok, true);
    if (metadataOnly.ok) {
      assert.equal(metadataOnly.value.secret, undefined);
      assert.equal(metadataOnly.value.config?.port, 5433);
    }

    const withRotation = validateUpdateConnectionRequest({
      secret: { password: 'new-secret-password' },
    });
    assert.equal(withRotation.ok, true);

    const empty = validateUpdateConnectionRequest({});
    assert.equal(empty.ok, false);

    const badRotation = validateUpdateConnectionRequest({ secret: { password: '' } });
    assert.equal(badRotation.ok, false);
  });

  it('projects StoredConnectionRecord to safe ConnectionResponseDto without secret fields', () => {
    const stored: StoredConnectionRecord = {
      id: 'conn-1',
      clientId: 'client-1',
      projectId: 'proj-1',
      agentId: 'agent-1',
      name: 'Local PostgreSQL',
      databaseType: 'postgresql',
      role: 'SOURCE',
      host: 'localhost',
      port: 5432,
      databaseName: 'company_db',
      username: 'databridge_reader',
      sslMode: 'disable',
      secretProvider: 'vault',
      secretRef: 'vault://databridge/proj-1/conn-1',
      status: 'NOT_TESTED',
      lastTestedAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      createdBy: 'user-1',
      createdAt: '2026-12-19T05:00:00.000Z',
      updatedAt: '2026-12-19T05:00:00.000Z',
    };

    const dto = toConnectionResponseDto(stored);
    assert.equal(dto.secretConfigured, true);
    assert.equal('secretRef' in dto, false);
    assert.equal('secretProvider' in dto, false);
    assert.equal('password' in dto, false);
    assert.equal(JSON.stringify(dto).includes(stored.secretRef), false);
  });
});
