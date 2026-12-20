import type { ApiErrorResponse, ClientRole } from '@databridge/shared';
import type { RequestHandler } from 'express';
import type { AuthContext } from '../services/auth-service.js';

export function getAuthContext(locals: Record<string, unknown>): AuthContext | null {
  const value = locals['auth'];
  if (value && typeof value === 'object' && 'userId' in value) {
    return value as AuthContext;
  }
  return null;
}

export function requireAuth(): RequestHandler {
  return (_req, res, next) => {
    const ctx = getAuthContext(res.locals);
    if (!ctx) {
      const correlationId = String(res.locals['correlationId'] ?? '');
      const body: ApiErrorResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(401).json(body);
      return;
    }
    next();
  };
}

export function requireRole(...allowedRoles: readonly ClientRole[]): RequestHandler {
  const allowed = new Set<ClientRole>(allowedRoles);
  return (_req, res, next) => {
    const ctx = getAuthContext(res.locals);
    if (!ctx) {
      const correlationId = String(res.locals['correlationId'] ?? '');
      const body: ApiErrorResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(401).json(body);
      return;
    }
    if (!ctx.role || !allowed.has(ctx.role)) {
      const correlationId = String(res.locals['correlationId'] ?? '');
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: `Insufficient permissions. Required role: ${allowedRoles.join(' or ')}.`,
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(403).json(body);
      return;
    }
    next();
  };
}
