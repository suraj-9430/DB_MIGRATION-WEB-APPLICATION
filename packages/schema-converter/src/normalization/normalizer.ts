import type { DatabaseType, DiscoveredTableSummary } from '@databridge/shared';
import {
  IR_VERSION,
  type CanonicalColumn,
  type CanonicalSchemaSnapshot,
  type CanonicalTable,
  type CanonicalTypeFamily,
} from '../ir/schema-ir.js';

interface ParsedVendorType {
  readonly family: CanonicalTypeFamily;
  readonly length?: number;
  readonly precision?: number;
  readonly scale?: number;
  readonly signed: boolean;
}

function parseFirstTwoNumbers(raw: string): { first?: number; second?: number } {
  const match = /\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/.exec(raw);
  if (!match) return {};
  const first = match[1] ? Number.parseInt(match[1], 10) : undefined;
  const second = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return {
    ...(first !== undefined ? { first } : {}),
    ...(second !== undefined ? { second } : {}),
  };
}

export function parseVendorType(rawTypeName: string, dialect: DatabaseType): ParsedVendorType {
  const lower = rawTypeName.trim().toLowerCase();
  const signed = !lower.includes('unsigned');
  const base = lower
    .replace(/\([^)]*\)/g, '')
    .replace(/\bunsigned\b/g, '')
    .trim();
  const { first, second } = parseFirstTwoNumbers(lower);

  if (dialect === 'mysql' && /^tinyint\s*\(\s*1\s*\)/.test(lower)) {
    return { family: 'BOOLEAN', signed };
  }

  if (base.endsWith('[]') || base === 'array') {
    return { family: 'ARRAY', signed };
  }
  if (base === 'boolean' || base === 'bool') {
    return { family: 'BOOLEAN', signed };
  }
  if (base === 'tinyint' || base === 'smallint' || base === 'int2') {
    return { family: 'SMALLINT', signed };
  }
  if (
    base === 'mediumint' ||
    base === 'int' ||
    base === 'integer' ||
    base === 'int4' ||
    base === 'serial'
  ) {
    return { family: 'INTEGER', signed };
  }
  if (base === 'bigint' || base === 'int8' || base === 'bigserial') {
    return { family: 'BIGINT', signed };
  }
  if (base === 'decimal' || base === 'numeric' || base === 'number') {
    return {
      family: 'DECIMAL',
      ...(first !== undefined ? { precision: first } : {}),
      ...(second !== undefined ? { scale: second } : {}),
      signed,
    };
  }
  if (base === 'float' || base === 'real' || base === 'float4') {
    return { family: 'FLOAT', signed };
  }
  if (base === 'double' || base === 'double precision' || base === 'float8') {
    return { family: 'DOUBLE', signed };
  }
  if (base === 'char' || base === 'character' || base === 'nchar') {
    return {
      family: 'CHAR',
      ...(first !== undefined ? { length: first } : {}),
      signed,
    };
  }
  if (
    base === 'varchar' ||
    base === 'character varying' ||
    base === 'varchar2' ||
    base === 'nvarchar' ||
    base === 'nvarchar2'
  ) {
    return {
      family: 'VARCHAR',
      ...(first !== undefined ? { length: first } : {}),
      signed,
    };
  }
  if (
    base === 'text' ||
    base === 'tinytext' ||
    base === 'mediumtext' ||
    base === 'longtext' ||
    base === 'clob' ||
    base === 'nclob'
  ) {
    return { family: 'TEXT', signed };
  }
  if (base === 'date') {
    return { family: 'DATE', signed };
  }
  if (base === 'time' || base === 'time without time zone') {
    return { family: 'TIME', signed };
  }
  if (base === 'timestamp with time zone' || base === 'timestamptz') {
    return { family: 'TIMESTAMPTZ', signed };
  }
  if (base === 'datetime' || base === 'timestamp' || base === 'timestamp without time zone') {
    return { family: 'TIMESTAMP', signed };
  }
  if (base === 'binary' || base === 'raw') {
    return {
      family: 'BINARY',
      ...(first !== undefined ? { length: first } : {}),
      signed,
    };
  }
  if (base === 'varbinary') {
    return {
      family: 'VARBINARY',
      ...(first !== undefined ? { length: first } : {}),
      signed,
    };
  }
  if (
    base === 'bytea' ||
    base === 'blob' ||
    base === 'tinyblob' ||
    base === 'mediumblob' ||
    base === 'longblob'
  ) {
    return { family: 'BLOB', signed };
  }
  if (base === 'uuid') {
    return { family: 'UUID', signed };
  }
  if (base === 'json' || base === 'jsonb') {
    return { family: 'JSON', signed };
  }
  if (base === 'enum' || base === 'set') {
    return { family: 'ENUM', signed };
  }

  return { family: 'UNKNOWN', signed };
}

export function normalizeDiscoveredTables(
  sourceDialect: DatabaseType,
  sourceVersion: string,
  tables: readonly DiscoveredTableSummary[],
): CanonicalSchemaSnapshot {
  const canonicalTables: CanonicalTable[] = tables.map((t) => {
    const columns: CanonicalColumn[] = t.columns.map((c, idx) => {
      const parsed = parseVendorType(c.dataType, sourceDialect);
      return {
        name: c.name,
        ordinal: idx + 1,
        rawTypeName: c.dataType,
        normalizedType: parsed.family,
        ...(parsed.length !== undefined ? { length: parsed.length } : {}),
        ...(parsed.precision !== undefined ? { precision: parsed.precision } : {}),
        ...(parsed.scale !== undefined ? { scale: parsed.scale } : {}),
        signed: parsed.signed,
        nullable: c.nullable,
        isPrimaryKey: c.isPrimaryKey,
      };
    });

    return {
      id: `${t.schema}.${t.name}`,
      schemaName: t.schema,
      name: t.name,
      ...(t.estimatedRows !== undefined ? { estimatedRows: t.estimatedRows } : {}),
      columns,
      primaryKey: [...t.primaryKeys],
      foreignKeys: t.foreignKeys.map((fk) => ({
        name: fk.name,
        columns: [...fk.columns],
        referencedSchema: fk.referencedSchema,
        referencedTable: fk.referencedTable,
        referencedColumns: [...fk.referencedColumns],
      })),
    };
  });

  // Sort deterministically by schema-qualified table id.
  canonicalTables.sort((a, b) => a.id.localeCompare(b.id));

  return {
    irVersion: IR_VERSION,
    sourceDialect,
    sourceVersion: sourceVersion.trim() || 'unknown',
    tables: canonicalTables,
  };
}
