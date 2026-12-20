import type { DatabaseType } from '@databridge/shared';

export interface TargetCapabilityProfile {
  readonly dialect: DatabaseType;
  readonly version: string;
  readonly majorVersion: number;
  readonly maxIdentifierLength: number;
  readonly maxNumericPrecision: number;
  readonly quoteChar: '"' | '`';
  readonly supportsBoolean: boolean;
  readonly supportsNativeJson: boolean;
  readonly supportsUuid: boolean;
  readonly supportsTimestamptz: boolean;
}

function parseMajorVersion(version: string, fallback: number): number {
  const match = /^(\d+)/.exec(version.trim());
  if (!match?.[1]) return fallback;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

export function getTargetCapabilityProfile(
  dialect: DatabaseType,
  version?: string,
): TargetCapabilityProfile {
  const resolvedVersion =
    version?.trim() || (dialect === 'postgresql' ? '16' : dialect === 'mysql' ? '8' : '21');
  const majorVersion = parseMajorVersion(
    resolvedVersion,
    dialect === 'postgresql' ? 16 : dialect === 'mysql' ? 8 : 21,
  );

  if (dialect === 'postgresql') {
    return {
      dialect: 'postgresql',
      version: resolvedVersion,
      majorVersion,
      maxIdentifierLength: 63,
      maxNumericPrecision: 1000,
      quoteChar: '"',
      supportsBoolean: true,
      supportsNativeJson: true,
      supportsUuid: true,
      supportsTimestamptz: true,
    };
  }

  if (dialect === 'mysql') {
    return {
      dialect: 'mysql',
      version: resolvedVersion,
      majorVersion,
      maxIdentifierLength: 64,
      maxNumericPrecision: 65,
      quoteChar: '`',
      supportsBoolean: true,
      supportsNativeJson: majorVersion >= 8 || resolvedVersion.startsWith('5.7'),
      supportsUuid: false,
      supportsTimestamptz: false,
    };
  }

  return {
    dialect: 'oracle',
    version: resolvedVersion,
    majorVersion,
    maxIdentifierLength: majorVersion >= 12 ? 128 : 30,
    maxNumericPrecision: 38,
    quoteChar: '"',
    supportsBoolean: majorVersion >= 23,
    supportsNativeJson: majorVersion >= 21,
    supportsUuid: false,
    supportsTimestamptz: true,
  };
}

export function quoteIdentifier(dialect: DatabaseType, identifier: string): string {
  if (dialect === 'mysql') {
    return `\`${identifier.replaceAll('`', '``')}\``;
  }
  return `"${identifier.replaceAll('"', '""')}"`;
}
