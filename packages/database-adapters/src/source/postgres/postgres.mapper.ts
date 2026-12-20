import type {
  ColumnMetadata,
  ConstraintMetadata,
  ConstraintType,
  IndexMetadata,
  SchemaInfo,
  TableMetadata,
  TableType,
} from '@databridge/migration-core';

export interface PgSchemaRow {
  readonly schema_name: string;
}

export interface PgTableRow {
  readonly schema_name: string;
  readonly table_name: string;
  readonly relation_kind: string;
  readonly estimated_rows: string | null;
}

export interface PgColumnRow {
  readonly column_name: string;
  readonly ordinal_position: number | string;
  readonly data_type: string;
  readonly udt_name: string;
  readonly char_length: number | string | null;
  readonly numeric_precision: number | string | null;
  readonly numeric_scale: number | string | null;
  readonly is_nullable: boolean;
  readonly column_default: string | null;
  readonly is_identity: boolean;
  readonly is_generated: boolean;
}

export interface PgIndexRow {
  readonly index_name: string;
  readonly schema_name: string;
  readonly table_name: string;
  readonly is_unique: boolean;
  readonly is_primary: boolean;
  readonly access_method: string | null;
  readonly predicate: string | null;
  readonly columns: readonly string[] | null;
}

export interface PgConstraintRow {
  readonly constraint_name: string;
  readonly schema_name: string;
  readonly table_name: string;
  readonly constraint_type: string;
  readonly columns: readonly string[] | null;
  readonly referenced_schema: string | null;
  readonly referenced_table: string | null;
  readonly referenced_columns: readonly string[] | null;
  readonly on_update_code: string | null;
  readonly on_delete_code: string | null;
  readonly check_expression: string | null;
}

function toOptionalNumber(value: number | string | null): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : undefined;
}

function mapRelationKind(kind: string): TableType | undefined {
  switch (kind) {
    case 'r':
      return 'BASE TABLE';
    case 'p':
      return 'PARTITIONED TABLE';
    case 'v':
      return 'VIEW';
    case 'f':
      return 'FOREIGN TABLE';
    default:
      return undefined;
  }
}

function mapConstraintType(code: string): ConstraintType | null {
  switch (code) {
    case 'p':
      return 'PRIMARY_KEY';
    case 'f':
      return 'FOREIGN_KEY';
    case 'u':
      return 'UNIQUE';
    case 'c':
      return 'CHECK';
    default:
      return null;
  }
}

function mapFkAction(code: string | null): string | undefined {
  switch (code) {
    case 'a':
      return 'NO ACTION';
    case 'r':
      return 'RESTRICT';
    case 'c':
      return 'CASCADE';
    case 'n':
      return 'SET NULL';
    case 'd':
      return 'SET DEFAULT';
    default:
      return undefined;
  }
}

export function mapSchemaRow(row: PgSchemaRow): SchemaInfo {
  return {
    name: row.schema_name,
    isDefault: row.schema_name === 'public',
  };
}

export function mapTableRow(row: PgTableRow): TableMetadata {
  const tableType = mapRelationKind(row.relation_kind);
  return {
    schema: row.schema_name,
    name: row.table_name,
    ...(tableType ? { tableType } : {}),
    ...(row.estimated_rows !== null ? { estimatedRows: row.estimated_rows } : {}),
  };
}

export function mapColumnRow(row: PgColumnRow): ColumnMetadata {
  const ordinalPosition =
    typeof row.ordinal_position === 'number'
      ? row.ordinal_position
      : Number.parseInt(row.ordinal_position, 10);
  const length = toOptionalNumber(row.char_length);
  const precision = toOptionalNumber(row.numeric_precision);
  const scale = toOptionalNumber(row.numeric_scale);

  return {
    name: row.column_name,
    ordinalPosition,
    dataType: row.data_type,
    udtName: row.udt_name,
    ...(length !== undefined ? { length } : {}),
    ...(precision !== undefined ? { precision } : {}),
    ...(scale !== undefined ? { scale } : {}),
    nullable: Boolean(row.is_nullable),
    ...(row.column_default !== null ? { defaultValue: row.column_default } : {}),
    isIdentity: Boolean(row.is_identity),
    isGenerated: Boolean(row.is_generated),
  };
}

export function mapIndexRow(row: PgIndexRow): IndexMetadata {
  return {
    name: row.index_name,
    schema: row.schema_name,
    table: row.table_name,
    columns: row.columns ? [...row.columns] : [],
    isUnique: Boolean(row.is_unique),
    isPrimary: Boolean(row.is_primary),
    ...(row.access_method ? { accessMethod: row.access_method } : {}),
    ...(row.predicate ? { predicate: row.predicate } : {}),
  };
}

export function mapConstraintRow(row: PgConstraintRow): ConstraintMetadata | null {
  const type = mapConstraintType(row.constraint_type);
  if (!type) {
    return null;
  }

  const onUpdate = type === 'FOREIGN_KEY' ? mapFkAction(row.on_update_code) : undefined;
  const onDelete = type === 'FOREIGN_KEY' ? mapFkAction(row.on_delete_code) : undefined;

  return {
    name: row.constraint_name,
    schema: row.schema_name,
    table: row.table_name,
    type,
    columns: row.columns ? [...row.columns] : [],
    ...(type === 'FOREIGN_KEY' && row.referenced_schema
      ? { referencedSchema: row.referenced_schema }
      : {}),
    ...(type === 'FOREIGN_KEY' && row.referenced_table
      ? { referencedTable: row.referenced_table }
      : {}),
    ...(type === 'FOREIGN_KEY' && row.referenced_columns
      ? { referencedColumns: [...row.referenced_columns] }
      : {}),
    ...(onUpdate ? { onUpdate } : {}),
    ...(onDelete ? { onDelete } : {}),
    ...(type === 'CHECK' && row.check_expression ? { expression: row.check_expression } : {}),
  };
}
