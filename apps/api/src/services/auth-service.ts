import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { ClientRole } from '@databridge/shared';
import type { Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type MongoClientTenantDoc,
  type MongoMembershipDoc,
  type MongoUserDoc,
  type MongoUserSessionDoc,
} from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';
import { normalizeEmail } from '../utils/pagination.js';

export type AuthErrorCode =
  | 'VALIDATION_ERROR'
  | 'EMAIL_EXISTS'
  | 'INVALID_CREDENTIALS'
  | 'UNAUTHORIZED'
  | 'USER_DISABLED'
  | 'SESSION_EXPIRED';

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  readonly statusCode: number;

  constructor(code: AuthErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface AuthContext {
  readonly userId: string;
  readonly email: string;
  readonly fullName: string;
  readonly sessionId: string;
  readonly clientId: string | null;
  readonly role: ClientRole | null;
}

export interface AuthSessionResult {
  readonly sessionToken: string;
  readonly expiresAt: string;
  readonly user: {
    readonly userId: string;
    readonly email: string;
    readonly fullName: string;
    readonly status: 'ACTIVE' | 'DISABLED';
  };
  readonly activeClientId: string | null;
  readonly role: ClientRole | null;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return timingSafeEqual(keyBuf, derived);
}

export interface AuthServiceOptions {
  readonly getDb?: () => Db | null;
  readonly now?: () => Date;
}

export class AuthService {
  private readonly getDb: () => Db | null;
  private readonly now: () => Date;

  private readonly memUsersByEmail = new Map<string, MongoUserDoc>();
  private readonly memUsersById = new Map<string, MongoUserDoc>();
  private readonly memSessionsByHash = new Map<string, MongoUserSessionDoc>();
  private readonly memMemberships: MongoMembershipDoc[] = [];
  private readonly memClients = new Map<string, MongoClientTenantDoc>();

  constructor(options?: AuthServiceOptions) {
    this.getDb = options?.getDb ?? getMongoDb;
    this.now = options?.now ?? (() => new Date());
  }

  async register(input: {
    email: string;
    password: string;
    fullName: string;
    organizationName?: string;
  }): Promise<AuthSessionResult> {
    const email = input.email?.trim() ?? '';
    const normalizedEmail = normalizeEmail(email);
    const fullName = input.fullName?.trim() ?? '';
    const password = input.password ?? '';

    if (!normalizedEmail.includes('@') || fullName.length < 2 || password.length < 8) {
      throw new AuthError(
        'VALIDATION_ERROR',
        'Valid email, fullName (min 2 chars), and password (min 8 chars) are required.',
        400,
      );
    }

    const db = this.getDb();
    const existing = db
      ? await db
          .collection<MongoUserDoc>(MONGO_COLLECTIONS.users)
          .findOne({ email: normalizedEmail })
      : this.memUsersByEmail.get(normalizedEmail);
    if (existing) {
      throw new AuthError('EMAIL_EXISTS', 'An account with this email already exists.', 409);
    }

    const now = this.now();
    const userId = `usr_${randomUUID()}`;
    const userDoc: MongoUserDoc = {
      userId,
      email: normalizedEmail,
      normalizedEmail,
      fullName,
      passwordHash: hashPassword(password),
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    };

    const clientId = `cli_${randomUUID()}`;
    const orgName = input.organizationName?.trim() || `${fullName}'s Organization`;
    const clientDoc: MongoClientTenantDoc = {
      clientId,
      name: orgName,
      status: 'ACTIVE',
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    };

    const membershipDoc: MongoMembershipDoc = {
      clientId,
      userId,
      role: 'OWNER',
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    };

    if (db) {
      await db.collection<MongoUserDoc>(MONGO_COLLECTIONS.users).insertOne(userDoc);
      await db
        .collection<MongoClientTenantDoc>(MONGO_COLLECTIONS.clients)
        .insertOne(clientDoc)
        .catch(() => {});
      await db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .insertOne(membershipDoc);
    } else {
      this.memUsersByEmail.set(normalizedEmail, userDoc);
      this.memUsersById.set(userId, userDoc);
      this.memClients.set(clientId, clientDoc);
      this.memMemberships.push(membershipDoc);
    }

    return this.createSession(userDoc, clientId, 'OWNER');
  }

  async login(input: { email: string; password: string }): Promise<AuthSessionResult> {
    const normalizedEmail = normalizeEmail(input.email ?? '');
    const password = input.password ?? '';
    if (!normalizedEmail || !password) {
      throw new AuthError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }

    const db = this.getDb();
    const user = db
      ? await db
          .collection<MongoUserDoc>(MONGO_COLLECTIONS.users)
          .findOne({ email: normalizedEmail })
      : (this.memUsersByEmail.get(normalizedEmail) ?? null);

    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new AuthError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }
    if (user.status !== 'ACTIVE') {
      throw new AuthError('USER_DISABLED', 'This account has been disabled.', 403);
    }

    const membership = await this.findPrimaryMembership(user.userId);
    return this.createSession(user, membership?.clientId ?? null, membership?.role ?? null);
  }

  async verifySession(rawToken: string): Promise<AuthContext> {
    const tokenHash = hashToken(rawToken);
    const now = this.now();
    const db = this.getDb();

    const session = db
      ? await db
          .collection<MongoUserSessionDoc>(MONGO_COLLECTIONS.userSessions)
          .findOne({ tokenHash })
      : (this.memSessionsByHash.get(tokenHash) ?? null);

    if (!session || session.revokedAt) {
      throw new AuthError('UNAUTHORIZED', 'Invalid or revoked session token.', 401);
    }
    if (session.expiresAt <= now) {
      throw new AuthError('SESSION_EXPIRED', 'Session expired. Please sign in again.', 401);
    }

    const user = db
      ? await db
          .collection<MongoUserDoc>(MONGO_COLLECTIONS.users)
          .findOne({ userId: session.userId })
      : (this.memUsersById.get(session.userId) ?? null);
    if (!user || user.status !== 'ACTIVE') {
      throw new AuthError('UNAUTHORIZED', 'Account is unavailable.', 401);
    }

    const membership = session.activeClientId
      ? await this.findMembership(session.activeClientId, user.userId)
      : await this.findPrimaryMembership(user.userId);

    return {
      userId: user.userId,
      email: user.email,
      fullName: user.fullName,
      sessionId: session.sessionId,
      clientId: membership?.clientId ?? null,
      role: membership?.role ?? null,
    };
  }

  async logout(rawToken: string): Promise<void> {
    const tokenHash = hashToken(rawToken);
    const now = this.now();
    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoUserSessionDoc>(MONGO_COLLECTIONS.userSessions)
        .updateOne({ tokenHash }, { $set: { revokedAt: now } });
    } else {
      const existing = this.memSessionsByHash.get(tokenHash);
      if (existing) {
        this.memSessionsByHash.set(tokenHash, { ...existing, revokedAt: now });
      }
    }
  }

  private async createSession(
    user: MongoUserDoc,
    activeClientId: string | null,
    role: ClientRole | null,
  ): Promise<AuthSessionResult> {
    const now = this.now();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    const sessionId = `ses_${randomUUID()}`;
    const rawToken = `dbses_${randomBytes(24).toString('base64url')}`;
    const doc: MongoUserSessionDoc = {
      sessionId,
      tokenHash: hashToken(rawToken),
      userId: user.userId,
      activeClientId,
      expiresAt,
      revokedAt: null,
      createdAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoUserSessionDoc>(MONGO_COLLECTIONS.userSessions).insertOne(doc);
    } else {
      this.memSessionsByHash.set(doc.tokenHash, doc);
    }

    return {
      sessionToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      user: {
        userId: user.userId,
        email: user.email,
        fullName: user.fullName,
        status: user.status,
      },
      activeClientId,
      role,
    };
  }

  private async findPrimaryMembership(userId: string): Promise<MongoMembershipDoc | null> {
    const db = this.getDb();
    if (db) {
      return db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .findOne({ userId, status: 'ACTIVE' });
    }
    return this.memMemberships.find((m) => m.userId === userId && m.status === 'ACTIVE') ?? null;
  }

  private async findMembership(
    clientId: string,
    userId: string,
  ): Promise<MongoMembershipDoc | null> {
    const db = this.getDb();
    if (db) {
      return db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .findOne({ clientId, userId, status: 'ACTIVE' });
    }
    return (
      this.memMemberships.find(
        (m) => m.clientId === clientId && m.userId === userId && m.status === 'ACTIVE',
      ) ?? null
    );
  }
}
