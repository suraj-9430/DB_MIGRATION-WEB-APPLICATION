import type {
  CanonicalTable,
  ConversionWarning,
  DependencyEdge,
  DependencyResolutionResult,
} from '../ir/schema-ir.js';

/**
 * Builds a deterministic FK dependency graph (parent-before-child),
 * flags unselected parent tables, identifies self-references, and detects cycles.
 * Never auto-selects unselected tables.
 */
export function resolveTableDependencies(
  tables: readonly CanonicalTable[],
): DependencyResolutionResult {
  const selectedIds = new Set(tables.map((t) => t.id));
  const inDegree = new Map<string, number>();
  const childrenOf = new Map<string, string[]>();
  const edges: DependencyEdge[] = [];
  const warnings: ConversionWarning[] = [];

  for (const t of tables) {
    inDegree.set(t.id, 0);
    childrenOf.set(t.id, []);
  }

  for (const table of tables) {
    for (const fk of table.foreignKeys) {
      const targetId = `${fk.referencedSchema}.${fk.referencedTable}`;
      const isSelfReference = targetId === table.id;
      const isTargetSelected = selectedIds.has(targetId);

      edges.push({
        fromTableId: table.id,
        toTableId: targetId,
        constraintName: fk.name,
        isSelfReference,
        isTargetSelected,
      });

      if (!isTargetSelected) {
        warnings.push({
          code: 'UNSELECTED_PARENT_TABLE',
          severity: 'REVIEW',
          objectId: `${table.id}.${fk.name}`,
          message: `Table "${table.id}" references unselected parent table "${targetId}".`,
          impact:
            'Foreign key constraint cannot be created unless the parent table exists or is included.',
          resolution: 'Include the parent table in selection or explicitly skip/defer this FK.',
        });
        continue;
      }

      if (isSelfReference) {
        warnings.push({
          code: 'SELF_REFERENCING_FK',
          severity: 'INFO',
          objectId: `${table.id}.${fk.name}`,
          message: `Table "${table.id}" has a self-referencing foreign key "${fk.name}".`,
          impact: 'Table must be created before adding this constraint.',
          resolution: 'Constraint is emitted in the ADD_FOREIGN_KEY stage after CREATE_TABLE.',
        });
        continue;
      }

      childrenOf.get(targetId)?.push(table.id);
      inDegree.set(table.id, (inDegree.get(table.id) ?? 0) + 1);
    }
  }

  // Kahn's topological sort with alphabetical tie-breaking for determinism.
  const queue = Array.from(inDegree.entries())
    .filter(([, deg]) => deg === 0)
    .map(([id]) => id)
    .sort((a, b) => a.localeCompare(b));

  const orderedTableIds: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    orderedTableIds.push(current);

    for (const childId of childrenOf.get(current) ?? []) {
      const nextDeg = (inDegree.get(childId) ?? 1) - 1;
      inDegree.set(childId, nextDeg);
      if (nextDeg === 0) {
        queue.push(childId);
        queue.sort((a, b) => a.localeCompare(b));
      }
    }
  }

  const orderedSet = new Set(orderedTableIds);
  const cyclicTableIds = tables
    .map((t) => t.id)
    .filter((id) => !orderedSet.has(id))
    .sort((a, b) => a.localeCompare(b));

  if (cyclicTableIds.length > 0) {
    warnings.push({
      code: 'CIRCULAR_FK_DEPENDENCY',
      severity: 'REVIEW',
      objectId: cyclicTableIds.join(', '),
      message: `Circular foreign-key dependency detected involving: ${cyclicTableIds.join(', ')}.`,
      impact: 'Tables must be created before cyclic foreign keys are added.',
      resolution: 'CREATE_TABLE runs first and cyclic FKs are deferred to ADD_FOREIGN_KEY.',
    });
    // Still include cyclic tables deterministically so DDL preview covers every table.
    orderedTableIds.push(...cyclicTableIds);
  }

  return { orderedTableIds, cyclicTableIds, edges, warnings };
}
