import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePagination, pickSortField } from '../../utils/pagination.js';
import { AuthError, AuthService, hashPassword, verifyPassword } from '../auth-service.js';
import { ConnectionRegistryService } from '../connection-registry.js';
import { TenantService, TenantServiceError } from '../tenant-service.js';

describe('Platform enterprise foundation', () => {
  it('hashes and verifies passwords with scrypt', () => {
    const hash = hashPassword('StrongPass!2026');
    assert.equal(hash.includes('StrongPass!2026'), false);
    assert.equal(verifyPassword('StrongPass!2026', hash), true);
    assert.equal(verifyPassword('WrongPass', hash), false);
  });

  it('registers, logs in, verifies session, and logs out cleanly', async () => {
    let nowMs = Date.parse('2026-12-19T12:00:00.000Z');
    const auth = new AuthService({ getDb: () => null, now: () => new Date(nowMs) });

    const reg = await auth.register({
      email: 'Owner@Example.com ',
      password: 'Password123!',
      fullName: 'Alice Owner',
      organizationName: 'Acme Corp',
    });
    assert.equal(reg.user.email, 'owner@example.com');
    assert.equal(reg.role, 'OWNER');
    assert.ok(reg.sessionToken.startsWith('dbses_'));

    const ctx = await auth.verifySession(reg.sessionToken);
    assert.equal(ctx.userId, reg.user.userId);
    assert.equal(ctx.role, 'OWNER');

    await assert.rejects(
      () => auth.login({ email: 'owner@example.com', password: 'wrong' }),
      (err: unknown) => err instanceof AuthError && err.code === 'INVALID_CREDENTIALS',
    );

    const login = await auth.login({ email: 'OWNER@example.com', password: 'Password123!' });
    assert.ok(login.sessionToken.startsWith('dbses_'));

    // Logout revokes session immediately.
    await auth.logout(login.sessionToken);
    await assert.rejects(
      () => auth.verifySession(login.sessionToken),
      (err: unknown) => err instanceof AuthError && err.code === 'UNAUTHORIZED',
    );

    // Expired session rejected.
    nowMs += 25 * 60 * 60 * 1000;
    await assert.rejects(
      () => auth.verifySession(reg.sessionToken),
      (err: unknown) => err instanceof AuthError && err.code === 'SESSION_EXPIRED',
    );
  });

  it('enforces tenant isolation on projects, memberships, and audit logs', async () => {
    const tenants = new TenantService({ getDb: () => null });
    const c1 = await tenants.createClient('Client One', 'u1', 'corr-1');
    const c2 = await tenants.createClient('Client Two', 'u2', 'corr-2');

    const p1 = await tenants.createProject({ clientId: c1.clientId, name: 'IAM' }, 'u1', 'corr-3');
    await tenants.createProject({ clientId: c2.clientId, name: 'Ledger' }, 'u2', 'corr-4');

    const c1Projects = await tenants.listProjects(c1.clientId);
    assert.equal(c1Projects.length, 1);
    assert.equal(c1Projects[0]?.name, 'IAM');

    await assert.rejects(
      () => tenants.archiveProject(p1.projectId, 'u2', 'corr-5', c2.clientId),
      (err: unknown) => err instanceof TenantServiceError && err.code === 'FORBIDDEN',
    );

    const archived = await tenants.archiveProject(p1.projectId, 'u1', 'corr-6', c1.clientId);
    assert.equal(archived.status, 'ARCHIVED');

    const c1Audits = await tenants.listAuditLogs({ clientId: c1.clientId });
    assert.ok(c1Audits.every((a) => a.clientId === c1.clientId));
  });

  it('supports Step 3 client/project CRUD, optimistic concurrency, IDOR checks, and last-OWNER protection', async () => {
    const tenants = new TenantService({ getDb: () => null });
    const client = await tenants.createClient('Acme Bank', 'u1', 'corr-1');
    const otherClient = await tenants.createClient('Other Corp', 'u2', 'corr-2');

    // Update client + optimistic concurrency version conflict
    const updatedClient = await tenants.updateClient(
      client.clientId,
      { name: 'Acme Global Bank', expectedVersion: 1 },
      'u1',
      'corr-3',
      client.clientId,
    );
    assert.equal(updatedClient.name, 'Acme Global Bank');
    assert.equal(updatedClient.version, 2);
    await assert.rejects(
      () =>
        tenants.updateClient(
          client.clientId,
          { name: 'Stale Name', expectedVersion: 1 },
          'u1',
          'corr-4',
          client.clientId,
        ),
      (err: unknown) =>
        err instanceof TenantServiceError &&
        err.code === 'VERSION_CONFLICT' &&
        err.statusCode === 409,
    );

    // Search & status filtering
    const searched = await tenants.listClients(null, { search: 'global', status: 'ACTIVE' });
    assert.equal(searched.length, 1);

    // Membership duplicate + last-OWNER protection on demotion and removal
    await tenants.addMembership(client.clientId, 'u1', 'OWNER', 'u1', 'corr-5');
    await assert.rejects(
      () => tenants.addMembership(client.clientId, 'u1', 'ADMIN', 'u1', 'corr-6'),
      (err: unknown) =>
        err instanceof TenantServiceError && err.code === 'CONFLICT' && err.statusCode === 409,
    );
    await assert.rejects(
      () => tenants.updateMembershipRole(client.clientId, 'u1', 'VIEWER', 'u1', 'corr-7'),
      (err: unknown) =>
        err instanceof TenantServiceError &&
        err.code === 'LAST_ADMIN_PROTECTION' &&
        err.statusCode === 409,
    );
    await assert.rejects(
      () => tenants.revokeMembership(client.clientId, 'u1', 'u1', 'corr-8'),
      (err: unknown) =>
        err instanceof TenantServiceError &&
        err.code === 'LAST_ADMIN_PROTECTION' &&
        err.statusCode === 409,
    );

    // Adding a second OWNER allows demoting/removing the first
    await tenants.addMembership(client.clientId, 'u2', 'OWNER', 'u1', 'corr-9');
    const changed = await tenants.updateMembershipRole(
      client.clientId,
      'u1',
      'ADMIN',
      'u2',
      'corr-10',
    );
    assert.equal(changed.role, 'ADMIN');

    // Project CRUD + IDOR protection
    const proj = await tenants.createProject(
      { clientId: client.clientId, name: 'Core Migration', description: 'Phase 1' },
      'u1',
      'corr-11',
    );
    await assert.rejects(
      () => tenants.getProject(proj.projectId, otherClient.clientId),
      (err: unknown) =>
        err instanceof TenantServiceError && err.code === 'FORBIDDEN' && err.statusCode === 403,
    );
    const updatedProj = await tenants.updateProject(
      proj.projectId,
      { name: 'Core Migration v2', expectedVersion: 1 },
      'u1',
      'corr-12',
      client.clientId,
    );
    assert.equal(updatedProj.version, 2);

    // Soft-archive retains records
    const archivedClient = await tenants.archiveClient(
      client.clientId,
      'u1',
      'corr-13',
      client.clientId,
    );
    assert.equal(archivedClient.status, 'ARCHIVED');

    const actions = (await tenants.listAuditLogs({ clientId: client.clientId })).map(
      (a) => a.action,
    );
    for (const expected of [
      'CLIENT_CREATED',
      'CLIENT_UPDATED',
      'CLIENT_ARCHIVED',
      'MEMBERSHIP_CREATED',
      'MEMBERSHIP_ROLE_CHANGED',
      'PROJECT_CREATED',
      'PROJECT_UPDATED',
    ]) {
      assert.ok(actions.includes(expected), `Expected audit action ${expected}`);
    }
  });

  it('stores connection metadata without plaintext passwords', async () => {
    const registry = new ConnectionRegistryService({ getDb: () => null });
    const saved = await registry.createConnection(
      {
        name: 'Primary MySQL',
        projectId: 'proj-1',
        agentId: 'agent-1',
        databaseType: 'mysql',
        role: 'SOURCE',
        config: {
          host: 'localhost',
          port: 3306,
          databaseName: 'company_db',
          username: 'reader',
          sslMode: 'disable',
        },
        secret: { password: 'TopSecretPassword123' },
      },
      'client-1',
      'user-1',
      'corr-1',
    );

    assert.equal(JSON.stringify(saved).includes('TopSecretPassword123'), false);
    assert.equal(saved.secretConfigured, true);
    assert.equal('secretRef' in saved, false);

    const listed = await registry.listConnections('proj-1');
    assert.equal(listed.length, 1);
    assert.equal(JSON.stringify(listed).includes('TopSecretPassword123'), false);
  });

  it('bounds pagination and allowlists sort fields', () => {
    assert.deepEqual(parsePagination({ page: '0', pageSize: '500' }), {
      page: 1,
      pageSize: 100,
      skip: 0,
    });
    assert.deepEqual(parsePagination({ page: '3', pageSize: '10' }), {
      page: 3,
      pageSize: 10,
      skip: 20,
    });
    assert.equal(pickSortField('name', ['name', 'createdAt'], 'createdAt'), 'name');
    assert.equal(pickSortField('$where', ['name', 'createdAt'], 'createdAt'), 'createdAt');
  });
});
