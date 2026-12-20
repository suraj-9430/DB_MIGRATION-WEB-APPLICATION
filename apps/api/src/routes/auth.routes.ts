import type { ApiErrorResponse, ApiResponse } from '@databridge/shared';
import express, { type Response, type Router } from 'express';
import { extractSessionToken } from '../middleware/auth.js';
import { getAuthContext, requireAuth } from '../middleware/rbac.js';
import { AuthError, type AuthService } from '../services/auth-service.js';

function sendAuthError(res: Response, correlationId: string, err: unknown): void {
  if (err instanceof AuthError) {
    const body: ApiErrorResponse = {
      success: false,
      error: { code: err.code, message: err.message },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  const body: ApiErrorResponse = {
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Unexpected authentication error.' },
    meta: { correlationId, timestamp: new Date().toISOString() },
  };
  res.status(500).json(body);
}

export function createAuthRouter(authService: AuthService): Router {
  const router = express.Router();

  router.post('/register', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const body = req.body as {
        email?: string;
        password?: string;
        fullName?: string;
        organizationName?: string;
      };
      const result = await authService.register({
        email: body.email ?? '',
        password: body.password ?? '',
        fullName: body.fullName ?? '',
        ...(body.organizationName ? { organizationName: body.organizationName } : {}),
      });
      const response: ApiResponse<typeof result> = {
        success: true,
        data: result,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(201).json(response);
    } catch (err) {
      sendAuthError(res, correlationId, err);
    }
  });

  router.post('/login', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const body = req.body as { email?: string; password?: string };
      const result = await authService.login({
        email: body.email ?? '',
        password: body.password ?? '',
      });
      const response: ApiResponse<typeof result> = {
        success: true,
        data: result,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(response);
    } catch (err) {
      sendAuthError(res, correlationId, err);
    }
  });

  router.post('/logout', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const token =
      extractSessionToken(req.header('authorization')) ?? req.header('x-session-token')?.trim();
    if (token) {
      await authService.logout(token);
    }
    const response: ApiResponse<{ loggedOut: true }> = {
      success: true,
      data: { loggedOut: true },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  router.get('/me', requireAuth(), (_req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const ctx = getAuthContext(res.locals);
    const response: ApiResponse<typeof ctx> = {
      success: true,
      data: ctx,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  return router;
}
