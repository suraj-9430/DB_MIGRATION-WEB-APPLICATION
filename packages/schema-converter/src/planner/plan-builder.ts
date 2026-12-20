import { createHash } from 'node:crypto';
import type { DatabaseType, DiscoveredTableSummary } from '@databridge/shared';
import { getTargetCapabilityProfile } from '../capabilities/profiles.js';
import { emitTargetDdlPreview } from '../ddl/emitters.js';
import {
  CONVERTER_VERSION,
  IR_VERSION,
  RULE_SET_VERSION,
  type CanonicalSchemaSnapshot,
  type ConversionWarning,
  type DdlStatement,
  type MappingDecision,
  type SchemaConversionPlan,
} from '../ir/schema-ir.js';
import { normalizeDiscoveredTables } from '../normalization/normalizer.js';
import { mapColumnToTarget } from '../rules/type-mapper.js';
import { resolveTableDependencies } from './dependency-resolver.js';

export interface BuildSchemaPlanInput {
  readonly sourceDialect: DatabaseType;
  readonly sourceVersion?: string;
  readonly targetDialect: DatabaseType;
  readonly targetVersion?: string;
  readonly tables: readonly DiscoveredTableSummary[];
}

export interface FingerprintablePlanContent {
  readonly irVersion: string;
  readonly converterVersion: string;
  readonly ruleSetVersion: string;
  readonly sourceDialect: DatabaseType;
  readonly sourceVersion: string;
  readonly targetDialect: DatabaseType;
  readonly targetVersion: string;
  readonly snapshot: CanonicalSchemaSnapshot;
  readonly mappings: readonly MappingDecision[];
  readonly orderedTableIds: readonly string[];
  readonly ddlStatements: readonly DdlStatement[];
}

/**
 * Single canonical SHA-256 fingerprint implementation shared by plan creation
 * and server-side approval verification. Never hashes mutable approval fields.
 */
export function computePlanFingerprint(content: FingerprintablePlanContent): string {
  const payload = JSON.stringify({
    irVersion: content.irVersion,
    converterVersion: content.converterVersion,
    ruleSetVersion: content.ruleSetVersion,
    sourceDialect: content.sourceDialect,
    sourceVersion: content.sourceVersion,
    targetDialect: content.targetDialect,
    targetVersion: content.targetVersion,
    tables: content.snapshot.tables,
    mappings: content.mappings,
    orderedTableIds: content.orderedTableIds,
    ddlStatements: content.ddlStatements,
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function buildSchemaConversionPlan(input: BuildSchemaPlanInput): SchemaConversionPlan {
  const snapshot = normalizeDiscoveredTables(
    input.sourceDialect,
    input.sourceVersion ?? 'unknown',
    input.tables,
  );
  const targetProfile = getTargetCapabilityProfile(input.targetDialect, input.targetVersion);

  const mappings: MappingDecision[] = [];
  const allWarnings: ConversionWarning[] = [];
  let columnCount = 0;
  let primaryKeyCount = 0;
  let foreignKeyCount = 0;

  for (const table of snapshot.tables) {
    columnCount += table.columns.length;
    if (table.primaryKey.length > 0) primaryKeyCount += 1;
    foreignKeyCount += table.foreignKeys.length;

    for (const col of table.columns) {
      const decision = mapColumnToTarget(table.id, col, targetProfile);
      mappings.push(decision);
      allWarnings.push(...decision.warnings);
    }

    if (table.name.length > targetProfile.maxIdentifierLength) {
      allWarnings.push({
        code: 'IDENTIFIER_TOO_LONG',
        severity: 'BLOCKER',
        objectId: table.id,
        message: `Table name "${table.name}" exceeds ${targetProfile.dialect} max identifier length (${targetProfile.maxIdentifierLength}).`,
        impact: 'CREATE TABLE would fail or truncate the identifier.',
        resolution: 'Rename the target table within the dialect length limit.',
      });
    }
  }

  const dependencies = resolveTableDependencies(snapshot.tables);
  allWarnings.push(...dependencies.warnings);

  const ddlStatements = emitTargetDdlPreview(
    snapshot.tables,
    mappings,
    dependencies,
    targetProfile,
  );

  const infoWarnings = allWarnings.filter((w) => w.severity === 'INFO').length;
  const reviewWarnings = allWarnings.filter((w) => w.severity === 'REVIEW').length;
  const lossyWarnings = allWarnings.filter((w) => w.severity === 'LOSSY').length;
  const blockerWarnings = allWarnings.filter((w) => w.severity === 'BLOCKER').length;

  const planFingerprint = computePlanFingerprint({
    irVersion: IR_VERSION,
    converterVersion: CONVERTER_VERSION,
    ruleSetVersion: RULE_SET_VERSION,
    sourceDialect: snapshot.sourceDialect,
    sourceVersion: snapshot.sourceVersion,
    targetDialect: targetProfile.dialect,
    targetVersion: targetProfile.version,
    snapshot,
    mappings,
    orderedTableIds: dependencies.orderedTableIds,
    ddlStatements,
  });

  return {
    irVersion: IR_VERSION,
    converterVersion: CONVERTER_VERSION,
    ruleSetVersion: RULE_SET_VERSION,
    sourceDialect: snapshot.sourceDialect,
    sourceVersion: snapshot.sourceVersion,
    targetDialect: targetProfile.dialect,
    targetVersion: targetProfile.version,
    planFingerprint,
    approvalAllowed: blockerWarnings === 0,
    summary: {
      tables: snapshot.tables.length,
      columns: columnCount,
      primaryKeys: primaryKeyCount,
      foreignKeys: foreignKeyCount,
      infoWarnings,
      reviewWarnings,
      lossyWarnings,
      blockerWarnings,
    },
    snapshot,
    mappings,
    dependencies,
    warnings: allWarnings,
    ddlStatements,
  };
}
