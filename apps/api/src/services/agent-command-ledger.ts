import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type AgentCommandLifecycleStatus,
  type MongoAgentCommandDoc,
} from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';

export const ALLOWED_LEDGER_COMMAND_TYPES = new Set([
  'TEST_CONNECTION',
  'DISCOVER_SCHEMA',
  'FETCH_AGENT_STATUS',
  'PREPARE_MIGRATION',
  'EXECUTE_APPROVED_PLAN',
  'PAUSE_MIGRATION',
  'RESUME_MIGRATION',
  'CANCEL_MIGRATION',
]);

export class AgentCommandError extends Error {
  readonly code:
    'VALIDATION_ERROR' | 'COMMAND_NOT_FOUND' | 'COMMAND_EXPIRED' | 'COMMAND_SCOPE_MISMATCH';
  readonly statusCode: number;

  constructor(code: AgentCommandError['code'], message: string, statusCode: number) {
    super(message);
    this.name = 'AgentCommandError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface AgentCommandSummary {
  readonly commandId: string;
  readonly commandType: string;
  readonly protocolVersion: string;
  readonly agentId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly correlationId: string;
  readonly status: AgentCommandLifecycleStatus;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly acknowledgedAt: string | null;
  readonly completedAt: string | null;
  readonly resultCode: string | null;
  readonly resultMessage: string | null;
}

export function computeCommandRetryDelayMs(
  attempt: number,
  baseMs = 500,
  maxMs = 30_000,
  jitterFactor = 0.2,
): number {
  const safeAttempt = Math.max(0, Math.trunc(attempt));
  const raw = Math.min(maxMs, baseMs * 2 ** safeAttempt);
  const jitter = raw * jitterFactor * Math.random();
  return Math.round(Math.min(maxMs, raw + jitter));
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function toSummary(doc: MongoAgentCommandDoc): AgentCommandSummary {
  return {
    commandId: doc.commandId,
    commandType: doc.commandType,
    protocolVersion: doc.protocolVersion,
    agentId: doc.agentId,
    clientId: doc.clientId,
    projectId: doc.projectId,
    correlationId: doc.correlationId,
    status: doc.status,
    issuedAt: doc.issuedAt.toISOString(),
    expiresAt: doc.expiresAt.toISOString(),
    acknowledgedAt: doc.acknowledgedAt ? doc.acknowledgedAt.toISOString() : null,
    completedAt: doc.completedAt ? doc.completedAt.toISOString() : null,
    resultCode: doc.resultCode,
    resultMessage: doc.resultMessage,
  };
}

/**
 * Durable versioned command ledger (`agent_commands`).
 * Stores metadata & sanitized outcomes ONLY — never plaintext credentials or customer rows.
 */
export class AgentCommandLedger {
  private readonly getDb: () => Db | null;
  private readonly now: () => Date;
  private readonly memCommands = new Map<string, MongoAgentCommandDoc>();

  constructor(options?: { getDb?: () => Db | null; now?: () => Date }) {
    this.getDb = options?.getDb ?? getMongoDb;
    this.now = options?.now ?? (() => new Date());
  }

  async createCommand(input: {
    commandType: string;
    agentId: string;
    clientId: string;
    projectId: string;
    correlationId: string;
    ttlMs?: number;
  }): Promise<AgentCommandSummary & { nonce: string }> {
    if (!ALLOWED_LEDGER_COMMAND_TYPES.has(input.commandType)) {
      throw new AgentCommandError(
        'VALIDATION_ERROR',
        `Command type "${input.commandType}" is not allowlisted.`,
        400,
      );
    }
    const now = this.now();
    const ttlMs = Math.max(5_000, Math.min(300_000, input.ttlMs ?? 60_000));
    const nonce = randomBytes(16).toString('base64url');
    const doc: MongoAgentCommandDoc = {
      commandId: `cmd_${randomUUID()}`,
      commandType: input.commandType,
      protocolVersion: '1.0',
      agentId: input.agentId,
      clientId: input.clientId,
      projectId: input.projectId,
      nonceHash: sha256(nonce),
      correlationId: input.correlationId,
      status: 'CREATED',
      issuedAt: now,
      expiresAt: new Date(now.getTime() + ttlMs),
      attempts: 0,
      nextAttemptAt: now,
      acknowledgedAt: null,
      completedAt: null,
      resultCode: null,
      resultMessage: null,
      createdAt: now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoAgentCommandDoc>(MONGO_COLLECTIONS.agentCommands).insertOne(doc);
    } else {
      this.memCommands.set(doc.commandId, doc);
    }

    return { ...toSummary(doc), nonce };
  }

  async acknowledgeCommand(
    commandId: string,
    agentId: string,
    projectId: string,
    status: 'RECEIVED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED',
    result?: { code?: string; message?: string },
  ): Promise<AgentCommandSummary> {
    const existing = await this.findDoc(commandId);
    if (!existing) {
      throw new AgentCommandError('COMMAND_NOT_FOUND', `Command "${commandId}" not found.`, 404);
    }
    if (existing.agentId !== agentId || existing.projectId !== projectId) {
      throw new AgentCommandError(
        'COMMAND_SCOPE_MISMATCH',
        'Command does not belong to this agent and project.',
        403,
      );
    }
    const now = this.now();
    if (existing.expiresAt <= now && existing.status === 'CREATED') {
      throw new AgentCommandError('COMMAND_EXPIRED', 'Command has expired.', 410);
    }

    // Idempotent if already in terminal state or same state
    if (
      existing.status === 'SUCCEEDED' ||
      existing.status === 'FAILED' ||
      existing.status === status
    ) {
      return toSummary(existing);
    }

    const isTerminal = status === 'SUCCEEDED' || status === 'FAILED';
    const updated: MongoAgentCommandDoc = {
      ...existing,
      status,
      acknowledgedAt: existing.acknowledgedAt ?? now,
      completedAt: isTerminal ? now : existing.completedAt,
      resultCode: result?.code ?? existing.resultCode,
      resultMessage: result?.message ?? existing.resultMessage,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoAgentCommandDoc>(MONGO_COLLECTIONS.agentCommands).updateOne(
        { commandId },
        {
          $set: {
            status: updated.status,
            acknowledgedAt: updated.acknowledgedAt,
            completedAt: updated.completedAt,
            resultCode: updated.resultCode,
            resultMessage: updated.resultMessage,
            updatedAt: now,
          },
        },
      );
    } else {
      this.memCommands.set(commandId, updated);
    }

    return toSummary(updated);
  }

  async listCommandsForAgent(agentId: string): Promise<readonly AgentCommandSummary[]> {
    const db = this.getDb();
    if (db) {
      const docs = await db
        .collection<MongoAgentCommandDoc>(MONGO_COLLECTIONS.agentCommands)
        .find({ agentId })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
      return docs.map(toSummary);
    }
    return [...this.memCommands.values()]
      .filter((c) => c.agentId === agentId)
      .reverse()
      .map(toSummary);
  }

  private async findDoc(commandId: string): Promise<MongoAgentCommandDoc | null> {
    const db = this.getDb();
    if (db) {
      return db
        .collection<MongoAgentCommandDoc>(MONGO_COLLECTIONS.agentCommands)
        .findOne({ commandId });
    }
    return this.memCommands.get(commandId) ?? null;
  }
}
