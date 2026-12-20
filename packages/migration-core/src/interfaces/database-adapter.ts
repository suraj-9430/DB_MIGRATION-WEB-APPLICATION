export type Row = Record<string, unknown>;

export interface SchemaInfo {
  readonly name: string;
  readonly isDefault?: boolean;
}

export type TableType = 'BASE TABLE' | 'PARTITIONED TABLE' | 'VIEW' | 'FOREIGN TABLE';

export interface TableMetadata {
  readonly schema: string;
  readonly name: string;
  readonly tableType?: TableType;
  readonly estimatedRows?: string;
}

export interface ColumnMetadata {
  readonly name: string;
  readonly ordinalPosition: number;
  readonly dataType: string;
  readonly udtName?: string;
  readonly length?: number;
  readonly precision?: number;
  readonly scale?: number;
  readonly nullable: boolean;
  readonly isUnsigned?: boolean;
  readonly defaultValue?: string;
  readonly isIdentity?: boolean;
  readonly isGenerated?: boolean;
}

export interface IndexMetadata {
  readonly name: string;
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly isUnique: boolean;
  readonly isPrimary: boolean;
  readonly accessMethod?: string;
  readonly predicate?: string;
}

export type ConstraintType = 'PRIMARY_KEY' | 'FOREIGN_KEY' | 'UNIQUE' | 'CHECK';

export interface ConstraintMetadata {
  readonly name: string;
  readonly schema: string;
  readonly table: string;
  readonly type: ConstraintType;
  readonly columns: readonly string[];
  readonly referencedSchema?: string;
  readonly referencedTable?: string;
  readonly referencedColumns?: readonly string[];
  readonly onUpdate?: string;
  readonly onDelete?: string;
  readonly expression?: string;
}

export interface ReadOptions {
  readonly batchSize: number;
  readonly orderByColumns?: readonly string[];
  readonly startAfterKey?: Record<string, unknown>;
}

export interface TargetSchema {
  readonly name: string;
}

export interface TargetColumn {
  readonly name: string;
  readonly dataType: string;
  readonly nullable: boolean;
  readonly defaultExpression?: string;
  readonly isIdentity?: boolean;
}

export interface TargetTable {
  readonly schema: string;
  readonly name: string;
  readonly columns: readonly TargetColumn[];
}

export interface SourceDatabaseAdapter {
  connect(): Promise<void>;
  testConnection(): Promise<boolean>;
  discoverSchemas(): Promise<SchemaInfo[]>;
  discoverTables(schema: string): Promise<TableMetadata[]>;
  discoverColumns(schema: string, table: string): Promise<ColumnMetadata[]>;
  discoverIndexes(schema: string, table: string): Promise<IndexMetadata[]>;
  discoverConstraints(schema: string, table: string): Promise<ConstraintMetadata[]>;
  streamRows(schema: string, table: string, options: ReadOptions): AsyncIterable<Row>;
  close(): Promise<void>;
}

export interface TargetDatabaseAdapter {
  connect(): Promise<void>;
  testConnection(): Promise<boolean>;
  createSchema(schema: TargetSchema): Promise<void>;
  createTable(table: TargetTable): Promise<void>;
  insertBatch(table: string, rows: Row[]): Promise<number>;
  createIndexes(indexes: IndexMetadata[]): Promise<void>;
  createConstraints(items: ConstraintMetadata[]): Promise<void>;
  executeDDL(sql: string): Promise<void>;
  close(): Promise<void>;
}
