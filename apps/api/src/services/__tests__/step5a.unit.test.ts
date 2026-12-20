import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentCommandLedger, computeCommandRetryDelayMs } from '../agent-command-ledger.js';
import { AgentDispatcher } from '../agent-dispatcher.js';

describe('Step 5A — Durable dispatcher integration & retry backoff', () => {
  it('computes bounded exponential backoff delay with jitter', () => {
    const d0 = computeCommandRetryDelayMs(0, 500, 10_000, 0.2);
    const d1 = computeCommandRetryDelayMs(1, 500, 10_000, 0.2);
    const dMax = computeCommandRetryDelayMs(20, 500, 10_000, 0.2);

    assert.ok(d0 >= 500 && d0 <= 600);
    assert.ok(d1 >= 1000 && d1 <= 1200);
    assert.ok(dMax <= 10_000);
  });

  it('persists dispatched commands to AgentCommandLedger without exposing passwords', async () => {
    const ledger = new AgentCommandLedger({ getDb: () => null });
    const dispatcher = new AgentDispatcher('test-token', 15_000, 5_000, ledger);
    dispatcher.recordHeartbeat('agt-1', 'proj-1', '0.1.0');

    const pending = dispatcher.dispatchTestConnection(
      {
        name: 'MySQL Src',
        projectId: 'proj-1',
        agentId: 'agt-1',
        databaseType: 'mysql',
        role: 'SOURCE',
        config: {
          host: 'localhost',
          port: 3306,
          databaseName: 'app',
          username: 'reader',
          sslMode: 'disable',
        },
        secret: { password: 'SuperSecretDbPassword!' },
      },
      'corr-5a-1',
    );

    await new Promise((r) => setTimeout(r, 10));
    const commands = await ledger.listCommandsForAgent('agt-1');
    assert.equal(commands.length, 1);
    assert.equal(commands[0]?.commandType, 'TEST_CONNECTION');
    assert.equal(JSON.stringify(commands).includes('SuperSecretDbPassword!'), false);

    const polled = dispatcher.pollNextCommand('agt-1', 'proj-1');
    assert.ok(polled);
    dispatcher.completeCommand({
      commandId: polled.commandId,
      connectionId: 'draft-1',
      success: true,
      durationMs: 12,
      message: 'Connected',
      completedAt: new Date().toISOString(),
    });

    const result = await pending;
    assert.equal(result.success, true);
  });
});
