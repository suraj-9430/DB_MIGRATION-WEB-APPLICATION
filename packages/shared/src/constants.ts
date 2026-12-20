export const API_BASE_PATH = '/api/v1' as const;

export const SUPPORTED_SOURCE_DATABASES = ['postgresql', 'mysql'] as const;
export const SUPPORTED_TARGET_DATABASES = ['oracle'] as const;

/**
 * Server-enforced migration lifecycle state transitions.
 * Neither the browser nor the agent may set arbitrary job statuses.
 */
export const ALLOWED_MIGRATION_TRANSITIONS = {
  DRAFT: ['ANALYZING', 'CANCELLED'],
  ANALYZING: ['READY', 'FAILED', 'CANCELLED'],
  READY: ['QUEUED', 'ANALYZING', 'CANCELLED'],
  QUEUED: ['RUNNING', 'CANCELLED'],
  RUNNING: ['PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED'],
  PAUSED: ['RUNNING', 'CANCELLED'],
  COMPLETED: [],
  FAILED: ['QUEUED', 'CANCELLED'],
  CANCELLED: [],
} as const;

export const PLATFORM_NAME = 'DataBridge' as const;
export const PLATFORM_VERSION = '0.1.0' as const;
