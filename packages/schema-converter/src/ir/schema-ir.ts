import type { DatabaseType } from '@databridge/shared';

export const IR_VERSION = '1.0.0' as const;
export const CONVERTER_VERSION = '1.0.0' as const;
export const RULE_SET_VERSION = '1.0.0' as const;

export type CanonicalTypeFamily =
  | 'BOOLEAN'
  | 'SMALLINT'
  | 'INTEGER'
  | 'BIGINT'
  | 'DECIMAL'
  | 'FLOAT'
  | 'DOUBLE'
  | 'CHAR'
  | 'VARCHAR'
  | 'TEXT'
  | 'DATE'
  | 'TIME'
  | 'TIMESTAMP'
  | 'TIMESTAMPTZ'
  | 'BINARY'
  | 'VARBINARY'
  | 'BLOB'
  | 'UUID'
  | 'JSON'
  | 'ENUM'
  | 'ARRAY'
  | 'UNKNOWN';

export type WarningSeverity = 'INFO' | 'REVIEW' | 'LOSSY' | 'BLOCKER';
export type ConversionRisk = 'SAFE' | 'REVIEW_REQUIRED' | 'LOSSY' | 'UNSUPPORTED';
export type DdlStage = 'CREATE_TABLE' | 'ADD_FOREIGN_KEY';

export interface CanonicalColumn {
  readonly name: string;
  readonly ordinal: number;
  readonly rawTypeName: string;
  readonly normalizedType: CanonicalTypeFamily;
  readonly length?: number;
  readonly precision?: number;
  readonly scale?: number;
  readonly signed: boolean;
  readonly nullable: boolean;
  readonly isPrimaryKey: boolean;
}

export interface CanonicalForeignKey {
  readonly name: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface CanonicalTable {
  readonly id: string;
  readonly schemaName: string;
  readonly name: string;
  readonly estimatedRows?: string;
  readonly columns: readonly CanonicalColumn[];
  readonly primaryKey: readonly string[];
  readonly foreignKeys: readonly CanonicalForeignKey[];
}

export interface CanonicalSchemaSnapshot {
  readonly irVersion: string;
  readonly sourceDialect: DatabaseType;
  readonly sourceVersion: string;
  readonly tables: readonly CanonicalTable[];
}

export interface ConversionWarning {
  readonly code: string;
  readonly severity: WarningSeverity;
  readonly objectId: string;
  readonly message: string;
  readonly impact: string;
  readonly resolution: string;
}

export interface MappingDecision {
  readonly tableId: string;
  readonly columnName: string;
  readonly rawSourceType: string;
  readonly canonicalType: CanonicalTypeFamily;
  readonly targetType: string | null;
  readonly ruleId: string;
  readonly risk: ConversionRisk;
  readonly warnings: readonly ConversionWarning[];
}

export interface DependencyEdge {
  readonly fromTableId: string;
  readonly toTableId: string;
  readonly constraintName: string;
  readonly isSelfReference: boolean;
  readonly isTargetSelected: boolean;
}

export interface DependencyResolutionResult {
  readonly orderedTableIds: readonly string[];
  readonly cyclicTableIds: readonly string[];
  readonly edges: readonly DependencyEdge[];
  readonly warnings: readonly ConversionWarning[];
}

export interface DdlStatement {
  readonly stage: DdlStage;
  readonly tableId: string;
  readonly dialect: DatabaseType;
  readonly sql: string;
}

export interface PlanSummaryCounts {
  readonly tables: number;
  readonly columns: number;
  readonly primaryKeys: number;
  readonly foreignKeys: number;
  readonly infoWarnings: number;
  readonly reviewWarnings: number;
  readonly lossyWarnings: number;
  readonly blockerWarnings: number;
}

export interface SchemaConversionPlan {
  readonly irVersion: string;
  readonly converterVersion: string;
  readonly ruleSetVersion: string;
  readonly sourceDialect: DatabaseType;
  readonly sourceVersion: string;
  readonly targetDialect: DatabaseType;
  readonly targetVersion: string;
  readonly planFingerprint: string;
  readonly approvalAllowed: boolean;
  readonly summary: PlanSummaryCounts;
  readonly snapshot: CanonicalSchemaSnapshot;
  readonly mappings: readonly MappingDecision[];
  readonly dependencies: DependencyResolutionResult;
  readonly warnings: readonly ConversionWarning[];
  readonly ddlStatements: readonly DdlStatement[];
}
