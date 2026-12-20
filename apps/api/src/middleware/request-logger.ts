import type { RequestHandler } from 'express';

/**
 * Structured JSON request logging with correlation ID.
 * Never logs Authorization headers, cookies, request bodies, or passwords.
 */
export const requestLoggerMiddleware: RequestHandler = (req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const entry = {
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      event: 'http_request',
      correlationId: String(res.locals['correlationId'] ?? ''),
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    };
    if (process.env['NODE_ENV'] !== 'test') {
      console.log(JSON.stringify(entry));
    }
  });
  next();
};
