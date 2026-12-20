import { quoteIdentifier, type TargetCapabilityProfile } from '../capabilities/profiles.js';
import type {
  CanonicalTable,
  DdlStatement,
  DependencyResolutionResult,
  MappingDecision,
} from '../ir/schema-ir.js';

function emitTableDdl(
  table: CanonicalTable,
  mappingsByCol: Map<string, MappingDecision>,
  target: TargetCapabilityProfile,
): string {
  const q = (id: string) => quoteIdentifier(target.dialect, id);
  const lines: string[] = [];

  for (const col of table.columns) {
    const decision = mappingsByCol.get(col.name);
    const colType = decision?.targetType ?? `/* UNSUPPORTED: ${col.rawTypeName} */`;
    const nullClause = col.nullable ? '' : ' NOT NULL';
    lines.push(`  ${q(col.name)} ${colType}${nullClause}`);
  }

  if (table.primaryKey.length > 0) {
    const pkCols = table.primaryKey.map(q).join(', ');
    lines.push(`  PRIMARY KEY (${pkCols})`);
  }

  return `CREATE TABLE ${q(table.name)} (\n${lines.join(',\n')}\n);`;
}

function emitForeignKeyDdl(
  table: CanonicalTable,
  target: TargetCapabilityProfile,
  selectedIds: Set<string>,
): DdlStatement[] {
  const q = (id: string) => quoteIdentifier(target.dialect, id);
  const statements: DdlStatement[] = [];

  for (const fk of table.foreignKeys) {
    const refId = `${fk.referencedSchema}.${fk.referencedTable}`;
    if (!selectedIds.has(refId)) {
      statements.push({
        stage: 'ADD_FOREIGN_KEY',
        tableId: table.id,
        dialect: target.dialect,
        sql: `-- SKIPPED (${fk.name}): referenced parent ${refId} is not selected.`,
      });
      continue;
    }

    const localCols = fk.columns.map(q).join(', ');
    const refCols = fk.referencedColumns.map(q).join(', ');
    statements.push({
      stage: 'ADD_FOREIGN_KEY',
      tableId: table.id,
      dialect: target.dialect,
      sql: `ALTER TABLE ${q(table.name)} ADD CONSTRAINT ${q(fk.name)} FOREIGN KEY (${localCols}) REFERENCES ${q(fk.referencedTable)} (${refCols});`,
    });
  }

  return statements;
}

/**
 * Separate target DDL preview emitters consuming ONLY Canonical IR + mapping decisions.
 * Strictly read-only: returns SQL strings only, never executes against a database.
 */
export function emitTargetDdlPreview(
  tables: readonly CanonicalTable[],
  mappings: readonly MappingDecision[],
  dependencies: DependencyResolutionResult,
  target: TargetCapabilityProfile,
): DdlStatement[] {
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const selectedIds = new Set(tables.map((t) => t.id));
  const mappingsByTable = new Map<string, Map<string, MappingDecision>>();

  for (const m of mappings) {
    const tableMap = mappingsByTable.get(m.tableId) ?? new Map<string, MappingDecision>();
    tableMap.set(m.columnName, m);
    mappingsByTable.set(m.tableId, tableMap);
  }

  const createStatements: DdlStatement[] = [];
  const fkStatements: DdlStatement[] = [];

  for (const tableId of dependencies.orderedTableIds) {
    const table = tableById.get(tableId);
    if (!table) continue;
    const tableMap = mappingsByTable.get(tableId) ?? new Map<string, MappingDecision>();
    createStatements.push({
      stage: 'CREATE_TABLE',
      tableId,
      dialect: target.dialect,
      sql: emitTableDdl(table, tableMap, target),
    });
    fkStatements.push(...emitForeignKeyDdl(table, target, selectedIds));
  }

  return [...createStatements, ...fkStatements];
}
