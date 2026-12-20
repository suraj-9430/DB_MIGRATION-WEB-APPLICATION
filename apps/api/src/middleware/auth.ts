import type { ApiErrorResponse } from '@databridge/shared';
import type { RequestHandler } from 'express';
import { AuthError, type AuthService } from '../services/auth-service.js';

export function extractSessionToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Optionally resolves authenticated session context into res.locals['auth'] and res.locals['userId'].
 * Does not block unauthenticated requests (use requireAuth / requireRole for protected routes).
 */
export function attachAuthContext(authService: AuthService): RequestHandler {
  return async (req, res, next) => {
    const token =
      extractSessionToken(req.header('authorization')) ?? req.header('x-session-token')?.trim();
    if (!token || !token.startsWith('dbses_')) {
      next();
      return;
    }

    try {
      const ctx = await authService.verifySession(token);
      res.locals['auth'] = ctx;
      res.locals['userId'] = ctx.userId;
      res.locals['clientId'] = ctx.clientId;
      next();
    } catch (err) {
      const correlationId = String(res.locals['correlationId'] ?? '');
      const status = err instanceof AuthError ? err.statusCode : 401;
      const code = err instanceof AuthError ? err.code : 'UNAUTHORIZED';
      const message = err instanceof AuthError ? err.message : 'Invalid session.';
      const body: ApiErrorResponse = {
        success: false,
        error: { code, message },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(status).json(body);
    }
  };
}
