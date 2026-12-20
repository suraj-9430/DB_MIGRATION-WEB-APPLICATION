import type { TargetCapabilityProfile } from '../capabilities/profiles.js';
import type {
  CanonicalColumn,
  ConversionRisk,
  ConversionWarning,
  MappingDecision,
} from '../ir/schema-ir.js';

function makeWarning(
  code: string,
  severity: ConversionWarning['severity'],
  objectId: string,
  message: string,
  impact: string,
  resolution: string,
): ConversionWarning {
  return { code, severity, objectId, message, impact, resolution };
}

function buildResult(
  tableId: string,
  column: CanonicalColumn,
  targetType: string | null,
  ruleId: string,
  risk: ConversionRisk,
  warnings: ConversionWarning[] = [],
): MappingDecision {
  return {
    tableId,
    columnName: column.name,
    rawSourceType: column.rawTypeName,
    canonicalType: column.normalizedType,
    targetType,
    ruleId,
    risk,
    warnings,
  };
}

export function mapColumnToTarget(
  tableId: string,
  column: CanonicalColumn,
  target: TargetCapabilityProfile,
): MappingDecision {
  const objectId = `${tableId}.${column.name}`;
  const d = target.dialect;

  switch (column.normalizedType) {
    case 'BOOLEAN':
      if (target.supportsBoolean) {
        return buildResult(tableId, column, 'BOOLEAN', `${d}.boolean.native`, 'SAFE');
      }
      return buildResult(tableId, column, 'NUMBER(1)', `${d}.boolean.number1`, 'REVIEW_REQUIRED', [
        makeWarning(
          'BOOLEAN_AS_NUMBER',
          'REVIEW',
          objectId,
          `Target ${d} ${target.version} represents BOOLEAN as NUMBER(1).`,
          'Application code must map 0/1 to false/true.',
          'Confirm NUMBER(1) or override to CHAR(1) before execution.',
        ),
      ]);

    case 'SMALLINT':
      if (d === 'oracle') {
        return buildResult(
          tableId,
          column,
          column.signed ? 'NUMBER(5,0)' : 'NUMBER(5,0)',
          'oracle.smallint.number',
          'SAFE',
        );
      }
      return buildResult(
        tableId,
        column,
        column.signed ? 'SMALLINT' : d === 'postgresql' ? 'INTEGER' : 'SMALLINT UNSIGNED',
        `${d}.smallint`,
        'SAFE',
      );

    case 'INTEGER':
      if (d === 'oracle') {
        return buildResult(
          tableId,
          column,
          column.signed ? 'NUMBER(10,0)' : 'NUMBER(10,0)',
          'oracle.integer.number',
          'SAFE',
        );
      }
      return buildResult(
        tableId,
        column,
        column.signed ? 'INTEGER' : d === 'postgresql' ? 'BIGINT' : 'INT UNSIGNED',
        `${d}.integer`,
        'SAFE',
      );

    case 'BIGINT':
      if (d === 'oracle') {
        if (!column.signed) {
          return buildResult(
            tableId,
            column,
            'NUMBER(20,0)',
            'oracle.bigint.unsigned',
            'REVIEW_REQUIRED',
            [
              makeWarning(
                'UNSIGNED_BIGINT_RANGE',
                'REVIEW',
                objectId,
                'Unsigned BIGINT exceeds signed 64-bit integer range.',
                'JavaScript number precision can lose accuracy above 2^53.',
                'Use string/BigInt binding in data transfer and verify application handling.',
              ),
            ],
          );
        }
        return buildResult(tableId, column, 'NUMBER(19,0)', 'oracle.bigint.signed', 'SAFE');
      }
      if (!column.signed && d === 'postgresql') {
        return buildResult(
          tableId,
          column,
          'NUMERIC(20,0)',
          'postgresql.bigint.unsigned',
          'REVIEW_REQUIRED',
          [
            makeWarning(
              'UNSIGNED_BIGINT_TO_NUMERIC',
              'REVIEW',
              objectId,
              'PostgreSQL does not support unsigned BIGINT natively.',
              'Mapped to NUMERIC(20,0) to preserve full unsigned range.',
              'Verify downstream ORM/application expectations for numeric values.',
            ),
          ],
        );
      }
      return buildResult(
        tableId,
        column,
        column.signed ? 'BIGINT' : 'BIGINT UNSIGNED',
        `${d}.bigint`,
        'SAFE',
      );

    case 'DECIMAL': {
      const p = column.precision ?? 18;
      const s = column.scale ?? 0;
      if (p > target.maxNumericPrecision) {
        return buildResult(tableId, column, null, `${d}.decimal.overflow`, 'UNSUPPORTED', [
          makeWarning(
            'DECIMAL_PRECISION_EXCEEDED',
            'BLOCKER',
            objectId,
            `Precision ${p} exceeds ${d} maximum precision (${target.maxNumericPrecision}).`,
            'Automatic mapping would truncate or fail.',
            'Choose an explicit target type or reduce precision after data audit.',
          ),
        ]);
      }
      const typeName =
        d === 'oracle'
          ? `NUMBER(${p},${s})`
          : d === 'postgresql'
            ? `NUMERIC(${p},${s})`
            : `DECIMAL(${p},${s})`;
      return buildResult(tableId, column, typeName, `${d}.decimal`, 'SAFE');
    }

    case 'FLOAT':
      return buildResult(
        tableId,
        column,
        d === 'oracle' ? 'BINARY_FLOAT' : d === 'postgresql' ? 'REAL' : 'FLOAT',
        `${d}.float`,
        'SAFE',
      );

    case 'DOUBLE':
      return buildResult(
        tableId,
        column,
        d === 'oracle' ? 'BINARY_DOUBLE' : d === 'postgresql' ? 'DOUBLE PRECISION' : 'DOUBLE',
        `${d}.double`,
        'SAFE',
      );

    case 'CHAR': {
      const len = column.length ?? 1;
      const typeName = d === 'oracle' ? `CHAR(${len} CHAR)` : `CHAR(${len})`;
      return buildResult(tableId, column, typeName, `${d}.char`, 'SAFE');
    }

    case 'VARCHAR': {
      const len = column.length ?? 255;
      if (d === 'oracle' && len > 4000) {
        return buildResult(tableId, column, 'CLOB', 'oracle.varchar.to_clob', 'REVIEW_REQUIRED', [
          makeWarning(
            'VARCHAR_EXCEEDS_4000',
            'REVIEW',
            objectId,
            `VARCHAR(${len}) exceeds Oracle 4000-byte standard limit.`,
            'Mapped to CLOB which has different indexing/comparison behavior.',
            'Confirm CLOB mapping or enable MAX_STRING_SIZE=EXTENDED on Oracle.',
          ),
        ]);
      }
      const typeName = d === 'oracle' ? `VARCHAR2(${len} CHAR)` : `VARCHAR(${len})`;
      return buildResult(tableId, column, typeName, `${d}.varchar`, 'SAFE');
    }

    case 'TEXT':
      return buildResult(
        tableId,
        column,
        d === 'oracle' ? 'CLOB' : d === 'postgresql' ? 'TEXT' : 'LONGTEXT',
        `${d}.text`,
        'SAFE',
      );

    case 'DATE':
      return buildResult(tableId, column, 'DATE', `${d}.date`, 'SAFE');

    case 'TIME':
      if (d === 'oracle') {
        return buildResult(
          tableId,
          column,
          'VARCHAR2(15 CHAR)',
          'oracle.time.varchar',
          'REVIEW_REQUIRED',
          [
            makeWarning(
              'TIME_NO_NATIVE_TYPE',
              'REVIEW',
              objectId,
              'Oracle has no standalone TIME-only data type.',
              'Stored as formatted ISO time string VARCHAR2(15 CHAR).',
              'Verify whether INTERVAL DAY TO SECOND or VARCHAR2 best fits queries.',
            ),
          ],
        );
      }
      return buildResult(tableId, column, 'TIME', `${d}.time`, 'SAFE');

    case 'TIMESTAMP':
      return buildResult(
        tableId,
        column,
        d === 'mysql' ? 'DATETIME(6)' : 'TIMESTAMP',
        `${d}.timestamp`,
        'SAFE',
      );

    case 'TIMESTAMPTZ':
      if (target.supportsTimestamptz) {
        return buildResult(
          tableId,
          column,
          d === 'oracle' ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMPTZ',
          `${d}.timestamptz`,
          'SAFE',
        );
      }
      return buildResult(tableId, column, 'DATETIME(6)', `${d}.timestamptz.lossy`, 'LOSSY', [
        makeWarning(
          'TIMEZONE_SEMANTICS_LOST',
          'LOSSY',
          objectId,
          `Target ${d} does not store per-row timezone offsets natively.`,
          'Timezone offset information would be lost unless normalized to UTC.',
          'Explicitly confirm UTC normalization before execution.',
        ),
      ]);

    case 'BINARY':
    case 'VARBINARY': {
      const len = column.length ?? 255;
      if (d === 'postgresql') {
        return buildResult(tableId, column, 'BYTEA', 'postgresql.binary.bytea', 'SAFE');
      }
      if (d === 'oracle') {
        if (len > 2000) {
          return buildResult(tableId, column, 'BLOB', 'oracle.binary.blob', 'SAFE');
        }
        return buildResult(tableId, column, `RAW(${len})`, 'oracle.binary.raw', 'SAFE');
      }
      return buildResult(tableId, column, `VARBINARY(${len})`, 'mysql.varbinary', 'SAFE');
    }

    case 'BLOB':
      return buildResult(
        tableId,
        column,
        d === 'postgresql' ? 'BYTEA' : d === 'oracle' ? 'BLOB' : 'LONGBLOB',
        `${d}.blob`,
        'SAFE',
      );

    case 'UUID':
      if (target.supportsUuid) {
        return buildResult(tableId, column, 'UUID', `${d}.uuid.native`, 'SAFE');
      }
      return buildResult(
        tableId,
        column,
        d === 'oracle' ? 'VARCHAR2(36 CHAR)' : 'CHAR(36)',
        `${d}.uuid.string`,
        'REVIEW_REQUIRED',
        [
          makeWarning(
            'UUID_AS_STRING',
            'REVIEW',
            objectId,
            `Target ${d} stores UUID as canonical 36-character string.`,
            'Increases storage slightly vs binary/RAW(16).',
            'Confirm string representation or choose RAW(16) for Oracle.',
          ),
        ],
      );

    case 'JSON':
      if (target.supportsNativeJson) {
        return buildResult(
          tableId,
          column,
          d === 'postgresql' ? 'JSONB' : 'JSON',
          `${d}.json.native`,
          'SAFE',
        );
      }
      return buildResult(tableId, column, 'CLOB', `${d}.json.clob`, 'REVIEW_REQUIRED', [
        makeWarning(
          'JSON_AS_CLOB',
          'REVIEW',
          objectId,
          `Target ${d} ${target.version} lacks native JSON type.`,
          'Mapped to CLOB without binary JSON indexing.',
          'Consider adding an IS JSON check constraint on Oracle 19c.',
        ),
      ]);

    case 'ENUM':
      return buildResult(
        tableId,
        column,
        d === 'oracle' ? 'VARCHAR2(255 CHAR)' : 'VARCHAR(255)',
        `${d}.enum.review`,
        'REVIEW_REQUIRED',
        [
          makeWarning(
            'ENUM_REQUIRES_REVIEW',
            'REVIEW',
            objectId,
            `Source ENUM/SET type "${column.rawTypeName}" requires explicit target validation.`,
            'Allowed value constraints are not automatically translated.',
            'Approve VARCHAR mapping or add an explicit CHECK constraint.',
          ),
        ],
      );

    case 'ARRAY':
    case 'UNKNOWN':
    default:
      return buildResult(tableId, column, null, `${d}.unsupported`, 'UNSUPPORTED', [
        makeWarning(
          'UNSUPPORTED_SOURCE_TYPE',
          'BLOCKER',
          objectId,
          `Unsupported or unrecognized source type "${column.rawTypeName}".`,
          'Cannot safely generate target DDL without risking data loss.',
          'Provide an explicit type override or exclude this column/table.',
        ),
      ]);
  }
}
