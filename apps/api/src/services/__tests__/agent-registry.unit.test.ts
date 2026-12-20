import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentRegistryError, AgentRegistryService } from '../agent-registry.js';

function createTestRegistry(initialIso = '2026-12-19T12:00:00.000Z') {
  let currentMs = Date.parse(initialIso);
  const service = new AgentRegistryService({
    getDb: () => null,
    now: () => new Date(currentMs),
  });
  return {
    service,
    advanceMs: (ms: number) => {
      currentMs += ms;
    },
  };
}

describe('AgentRegistryService — identity, enrollment & revocation', () => {
  it('enrolls an agent with single-use token and never exposes secrets in list/get', async () => {
    const { service } = createTestRegistry();
    const token = await service.createEnrollmentToken(
      {
        clientId: 'client-1',
        projectId: 'proj-alpha',
        role: 'SOURCE',
        ttlMinutes: 10,
      },
      'admin-1',
      'corr-1',
    );

    assert.ok(token.enrollmentToken.startsWith('dbenr_'));
    assert.deepEqual(token.allowedCapabilities, ['TEST_CONNECTION', 'DISCOVER_SCHEMA']);

    const enrolled = await service.enrollAgent(
      {
        enrollmentToken: token.enrollmentToken,
        projectId: 'proj-alpha',
        name: 'dc-source-agent-1',
        version: '0.1.0',
        capabilities: ['TEST_CONNECTION', 'DISCOVER_SCHEMA'],
      },
      'corr-2',
    );

    assert.ok(enrolled.agentId.startsWith('agt_'));
    assert.ok(enrolled.agentSecret.startsWith('dbsec_'));
    assert.equal(enrolled.role, 'SOURCE');
    assert.equal(enrolled.status, 'ONLINE');

    const listed = await service.listAgents('proj-alpha');
    assert.equal(listed.length, 1);
    const summary = listed[0];
    assert.ok(summary);
    assert.equal(summary.agentId, enrolled.agentId);
    assert.equal('secretHash' in summary, false);
    assert.equal('agentSecret' in summary, false);
  });

  it('rejects replayed / reused single-use enrollment tokens and logs audit event', async () => {
    const { service } = createTestRegistry();
    const token = await service.createEnrollmentToken(
      { clientId: 'client-1', projectId: 'proj-alpha', role: 'BOTH' },
      'admin-1',
      'corr-1',
    );

    await service.enrollAgent(
      {
        enrollmentToken: token.enrollmentToken,
        projectId: 'proj-alpha',
        name: 'agent-one',
        version: '0.1.0',
        capabilities: ['TEST_CONNECTION'],
      },
      'corr-2',
    );

    await assert.rejects(
      () =>
        service.enrollAgent(
          {
            enrollmentToken: token.enrollmentToken,
            projectId: 'proj-alpha',
            name: 'agent-replay',
            version: '0.1.0',
            capabilities: ['TEST_CONNECTION'],
          },
          'corr-3',
        ),
      (err: unknown) =>
        err instanceof AgentRegistryError &&
        err.code === 'ENROLLMENT_TOKEN_REUSED' &&
        err.statusCode === 409,
    );

    const audits = service.getInMemoryAuditLogs();
    assert.ok(
      audits.some(
        (a) =>
          a.action === 'AGENT_ENROLLMENT_REJECTED' &&
          a.metadata?.['reason'] === 'ENROLLMENT_TOKEN_REUSED',
      ),
    );
  });

  it('rejects expired enrollment tokens', async () => {
    const { service, advanceMs } = createTestRegistry();
    const token = await service.createEnrollmentToken(
      { clientId: 'client-1', projectId: 'proj-alpha', role: 'TARGET', ttlMinutes: 5 },
      'admin-1',
      'corr-1',
    );

    advanceMs(6 * 60_000);

    await assert.rejects(
      () =>
        service.enrollAgent(
          {
            enrollmentToken: token.enrollmentToken,
            projectId: 'proj-alpha',
            name: 'late-agent',
            version: '0.1.0',
            capabilities: ['TEST_CONNECTION'],
          },
          'corr-2',
        ),
      (err: unknown) =>
        err instanceof AgentRegistryError &&
        err.code === 'ENROLLMENT_TOKEN_EXPIRED' &&
        err.statusCode === 410,
    );
  });

  it('rejects cross-project enrollment and cross-project heartbeat authentication', async () => {
    const { service } = createTestRegistry();
    const token = await service.createEnrollmentToken(
      { clientId: 'client-1', projectId: 'proj-alpha', role: 'SOURCE' },
      'admin-1',
      'corr-1',
    );

    await assert.rejects(
      () =>
        service.enrollAgent(
          {
            enrollmentToken: token.enrollmentToken,
            projectId: 'proj-beta',
            name: 'wrong-project-agent',
            version: '0.1.0',
            capabilities: ['TEST_CONNECTION'],
          },
          'corr-2',
        ),
      (err: unknown) =>
        err instanceof AgentRegistryError &&
        err.code === 'ENROLLMENT_CROSS_PROJECT' &&
        err.statusCode === 403,
    );

    const enrolled = await service.enrollAgent(
      {
        enrollmentToken: token.enrollmentToken,
        projectId: 'proj-alpha',
        name: 'valid-alpha-agent',
        version: '0.1.0',
        capabilities: ['TEST_CONNECTION'],
      },
      'corr-3',
    );

    await assert.rejects(
      () =>
        service.recordHeartbeat(
          enrolled.agentId,
          enrolled.agentSecret,
          {
            projectId: 'proj-beta',
            version: '0.1.0',
            capabilities: ['TEST_CONNECTION'],
            health: 'HEALTHY',
          },
          'corr-4',
        ),
      (err: unknown) =>
        err instanceof AgentRegistryError &&
        err.code === 'AGENT_CROSS_PROJECT' &&
        err.statusCode === 403,
    );
  });

  it('rejects incompatible agent versions and unauthorized capabilities', async () => {
    const { service } = createTestRegistry();
    const token = await service.createEnrollmentToken(
      {
        clientId: 'client-1',
        projectId: 'proj-alpha',
        role: 'SOURCE',
        allowedCapabilities: ['TEST_CONNECTION'],
      },
      'admin-1',
      'corr-1',
    );

    await assert.rejects(
      () =>
        service.enrollAgent(
          {
            enrollmentToken: token.enrollmentToken,
            projectId: 'proj-alpha',
            name: 'future-agent',
            version: '2.0.0',
            capabilities: ['TEST_CONNECTION'],
          },
          'corr-2',
        ),
      (err: unknown) =>
        err instanceof AgentRegistryError && err.code === 'AGENT_VERSION_INCOMPATIBLE',
    );

    await assert.rejects(
      () =>
        service.enrollAgent(
          {
            enrollmentToken: token.enrollmentToken,
            projectId: 'proj-alpha',
            name: 'over-privileged-agent',
            version: '0.1.0',
            capabilities: ['EXECUTE_MIGRATION'],
          },
          'corr-3',
        ),
      (err: unknown) => err instanceof AgentRegistryError && err.code === 'AGENT_CAPABILITY_DENIED',
    );
  });

  it('rotates credentials cleanly and blocks revoked agents', async () => {
    const { service, advanceMs } = createTestRegistry();
    const token = await service.createEnrollmentToken(
      { clientId: 'client-1', projectId: 'proj-alpha', role: 'BOTH' },
      'admin-1',
      'corr-1',
    );
    const enrolled = await service.enrollAgent(
      {
        enrollmentToken: token.enrollmentToken,
        projectId: 'proj-alpha',
        name: 'rotatable-agent',
        version: '0.1.0',
        capabilities: ['TEST_CONNECTION', 'DISCOVER_SCHEMA'],
      },
      'corr-2',
    );

    const rotated = await service.rotateCredential(enrolled.agentId, 'admin-1', 'corr-3');
    assert.equal(rotated.credentialVersion, 2);
    assert.notEqual(rotated.agentSecret, enrolled.agentSecret);

    // Old secret must now fail.
    await assert.rejects(
      () => service.authenticateAgent(enrolled.agentId, enrolled.agentSecret, 'proj-alpha'),
      (err: unknown) => err instanceof AgentRegistryError && err.code === 'AGENT_UNAUTHORIZED',
    );

    // New secret succeeds on heartbeat.
    advanceMs(90_000);
    const offlineView = await service.getAgent(enrolled.agentId);
    assert.equal(offlineView?.status, 'OFFLINE');

    const hb = await service.recordHeartbeat(
      enrolled.agentId,
      rotated.agentSecret,
      {
        projectId: 'proj-alpha',
        version: '0.1.0',
        capabilities: ['TEST_CONNECTION', 'DISCOVER_SCHEMA'],
        health: 'HEALTHY',
      },
      'corr-4',
    );
    assert.equal(hb.status, 'ONLINE');

    // Revoke agent — heartbeat, auth, and rotation must all be rejected.
    const revoked = await service.revokeAgent(
      enrolled.agentId,
      'Host decommissioned',
      'admin-1',
      'corr-5',
    );
    assert.equal(revoked.status, 'REVOKED');
    assert.equal(revoked.revokedReason, 'Host decommissioned');

    await assert.rejects(
      () =>
        service.recordHeartbeat(
          enrolled.agentId,
          rotated.agentSecret,
          {
            projectId: 'proj-alpha',
            version: '0.1.0',
            capabilities: ['TEST_CONNECTION'],
            health: 'HEALTHY',
          },
          'corr-6',
        ),
      (err: unknown) => err instanceof AgentRegistryError && err.code === 'AGENT_REVOKED',
    );

    await assert.rejects(
      () => service.rotateCredential(enrolled.agentId, 'admin-1', 'corr-7'),
      (err: unknown) => err instanceof AgentRegistryError && err.code === 'AGENT_REVOKED',
    );
  });
});
