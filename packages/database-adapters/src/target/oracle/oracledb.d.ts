declare module 'oracledb' {
  export interface ConnectionAttributes {
    user: string;
    password: string;
    connectString: string;
    connectTimeout?: number;
  }

  export interface ExecuteOptions {
    autoCommit?: boolean;
  }

  export interface ExecuteManyOptions {
    autoCommit?: boolean;
  }

  export interface ExecuteManyResult {
    rowsAffected?: number;
  }

  export interface Connection {
    execute(sql: string, binds?: unknown, options?: ExecuteOptions): Promise<unknown>;
    executeMany(
      sql: string,
      binds: readonly Record<string, unknown>[],
      options?: ExecuteManyOptions,
    ): Promise<ExecuteManyResult>;
    commit(): Promise<void>;
    rollback(): Promise<void>;
    close(): Promise<void>;
  }

  const oracledb: {
    getConnection(options: ConnectionAttributes): Promise<Connection>;
  };

  export default oracledb;
}
