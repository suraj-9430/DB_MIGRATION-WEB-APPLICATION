import type { SourceDatabaseAdapter, TargetDatabaseAdapter } from '@databridge/migration-core';
import type { SourceDatabaseType, TargetDatabaseType } from '@databridge/shared';
import { MySQLAdapter } from './source/mysql/mysql.adapter.js';
import { PostgreSQLAdapter } from './source/postgres/postgresql.adapter.js';
import { OracleAdapter } from './target/oracle/oracle.adapter.js';

/**
 * Statically defined, allowlisted adapter registries.
 * Never dynamically load arbitrary modules or driver names supplied by users.
 */
export const sourceAdapters = {
  postgresql: PostgreSQLAdapter,
  mysql: MySQLAdapter,
} as const satisfies Record<SourceDatabaseType, new () => SourceDatabaseAdapter>;

export const targetAdapters = {
  oracle: OracleAdapter,
} as const satisfies Record<TargetDatabaseType, new () => TargetDatabaseAdapter>;

export * from './execution/migration-executor.js';
export * from './source/mysql/mysql.adapter.js';
export * from './source/mysql/mysql.config.js';
export * from './source/mysql/mysql.errors.js';
export * from './source/postgres/postgres.config.js';
export * from './source/postgres/postgres.errors.js';
export * from './source/postgres/postgres.mapper.js';
export * from './source/postgres/postgresql.adapter.js';
export * from './target/oracle/oracle.adapter.js';
export * from './target/oracle/oracle.config.js';
