import type { NextFunction, Request, Response } from 'express';
import type { ApiErrorResponse } from '@databridge/shared';

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const correlationId =
    typeof res.locals['correlationId'] === 'string' ? res.locals['correlationId'] : 'unknown';

  const message = err instanceof Error ? err.message : 'Internal server error';

  const payload: ApiErrorResponse = {
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message,
    },
    meta: {
      correlationId,
      timestamp: new Date().toISOString(),
    },
  };

  res.status(500).json(payload);
}
