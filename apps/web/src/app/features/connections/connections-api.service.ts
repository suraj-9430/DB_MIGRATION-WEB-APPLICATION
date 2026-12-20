import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  API_BASE_PATH,
  type AgentDiscoverSchemaResult,
  type ApiResponse,
  type ConnectionResponseDto,
  type ConnectionTestResponseDto,
  type CreateConnectionRequest,
  type DatabaseType,
  type DiscoveredTableSummary,
} from '@databridge/shared';
import { type Observable, map } from 'rxjs';

export type PreviewWarningSeverity = 'INFO' | 'REVIEW' | 'LOSSY' | 'BLOCKER';

export interface SchemaPlanPreviewRequest {
  readonly sourceDialect: DatabaseType;
  readonly sourceVersion?: string;
  readonly targetDialect: DatabaseType;
  readonly targetVersion?: string;
  readonly tables: readonly DiscoveredTableSummary[];
}

export interface SchemaPlanPreviewDto {
  readonly migrationId: string;
  readonly planVersion: number;
  readonly status: 'DRAFT' | 'APPROVED';
  readonly warningsAcknowledged: boolean;
  readonly approvedAt: string | null;
  readonly approvedBy: string | null;
  readonly auditEventId: string | null;
  readonly irVersion: string;
  readonly converterVersion: string;
  readonly ruleSetVersion: string;
  readonly sourceDialect: DatabaseType;
  readonly targetDialect: DatabaseType;
  readonly targetVersion: string;
  readonly planFingerprint: string;
  readonly approvalAllowed: boolean;
  readonly summary: {
    readonly tables: number;
    readonly columns: number;
    readonly primaryKeys: number;
    readonly foreignKeys: number;
    readonly infoWarnings: number;
    readonly reviewWarnings: number;
    readonly lossyWarnings: number;
    readonly blockerWarnings: number;
  };
  readonly mappings: readonly {
    readonly tableId: string;
    readonly columnName: string;
    readonly rawSourceType: string;
    readonly canonicalType: string;
    readonly targetType: string | null;
    readonly ruleId: string;
    readonly risk: string;
  }[];
  readonly dependencies: {
    readonly orderedTableIds: readonly string[];
    readonly cyclicTableIds: readonly string[];
  };
  readonly warnings: readonly {
    readonly code: string;
    readonly severity: PreviewWarningSeverity;
    readonly objectId: string;
    readonly message: string;
    readonly impact: string;
    readonly resolution: string;
  }[];
  readonly ddlStatements: readonly {
    readonly stage: 'CREATE_TABLE' | 'ADD_FOREIGN_KEY';
    readonly tableId: string;
    readonly dialect: DatabaseType;
    readonly sql: string;
  }[];
}

export interface ApproveSchemaPlanRequest {
  readonly migrationId: string;
  readonly planFingerprint: string;
  readonly acknowledgeWarnings: boolean;
}

export interface ApproveSchemaPlanResponseDto {
  readonly migrationId: string;
  readonly planVersion: number;
  readonly status: 'APPROVED';
  readonly planFingerprint: string;
  readonly warningsAcknowledged: boolean;
  readonly approvedAt: string;
  readonly approvedBy: string;
  readonly auditEventId: string;
}

export interface MigrationExecutionDto {
  readonly executionId: string;
  readonly migrationId: string;
  readonly planVersion: number;
  readonly planFingerprint: string;
  readonly state:
    | 'PREFLIGHT'
    | 'QUEUED'
    | 'RUNNING_DDL'
    | 'RUNNING_DATA'
    | 'PAUSING'
    | 'PAUSED'
    | 'RESUMING'
    | 'VALIDATING'
    | 'COMPLETED'
    | 'COMPLETED_WITH_WARNINGS'
    | 'FAILED'
    | 'CANCELLED';
  readonly batchSize: number;
  readonly pauseRequested: boolean;
  readonly cancelRequested: boolean;
  readonly errorMessage: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly ddlOutcomes: readonly {
    readonly stage: 'CREATE_TABLE' | 'ADD_FOREIGN_KEY';
    readonly tableId: string;
    readonly status: 'PENDING' | 'APPLIED' | 'SKIPPED' | 'FAILED';
    readonly message?: string;
  }[];
  readonly tables: readonly {
    readonly tableId: string;
    readonly status: 'WAITING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
    readonly rowsSource: number;
    readonly rowsInserted: number;
    readonly rowsFailed: number;
    readonly errorMessage?: string;
  }[];
  readonly validationResults: readonly {
    readonly tableId: string;
    readonly sourceCount: number;
    readonly targetCount: number;
    readonly status: 'PASSED' | 'MISMATCH' | 'SKIPPED';
  }[];
  readonly events: readonly {
    readonly eventId: string;
    readonly timestamp: string;
    readonly level: 'INFO' | 'WARNING' | 'ERROR';
    readonly stage: string;
    readonly message: string;
  }[];
}

export interface StartMigrationRequestDto {
  readonly planFingerprint: string;
  readonly confirmTargetWrites: boolean;
  readonly projectId: string;
  readonly agentId: string;
  readonly batchSize: number;
  readonly source: {
    readonly databaseType: 'mysql' | 'postgresql';
    readonly host: string;
    readonly port: number;
    readonly databaseName: string;
    readonly username: string;
    readonly password: string;
    readonly sslMode: 'disable' | 'require' | 'verify-full';
  };
  readonly target: {
    readonly databaseType: 'postgresql';
    readonly host: string;
    readonly port: number;
    readonly databaseName: string;
    readonly username: string;
    readonly password: string;
    readonly sslMode: 'disable' | 'require' | 'verify-full';
  };
}

/**
 * Typed HTTP boundary for DataBridge connection testing, discovery, and management APIs.
 *
 * Security rule:
 * - The browser never connects directly to customer databases.
 * - Passwords are sent transiently only in Create/Test/Discover requests and never persisted here.
 */
@Injectable({ providedIn: 'root' })
export class ConnectionsApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = `${API_BASE_PATH}/connections`;

  listConnections(): Observable<ConnectionResponseDto[]> {
    return this.http
      .get<ApiResponse<ConnectionResponseDto[]>>(this.baseUrl)
      .pipe(map((r) => r.data));
  }

  createConnection(payload: CreateConnectionRequest): Observable<ConnectionResponseDto> {
    return this.http
      .post<ApiResponse<ConnectionResponseDto>>(this.baseUrl, payload)
      .pipe(map((r) => r.data));
  }

  testConnection(id: string): Observable<ConnectionTestResponseDto> {
    return this.http
      .post<ApiResponse<ConnectionTestResponseDto>>(
        `${this.baseUrl}/${encodeURIComponent(id)}/test`,
        {},
      )
      .pipe(map((r) => r.data));
  }

  testDraftConnection(payload: CreateConnectionRequest): Observable<ConnectionTestResponseDto> {
    return this.http
      .post<ApiResponse<ConnectionTestResponseDto>>(`${this.baseUrl}/test`, payload)
      .pipe(map((r) => r.data));
  }

  discoverSchema(payload: CreateConnectionRequest): Observable<AgentDiscoverSchemaResult> {
    return this.http
      .post<ApiResponse<AgentDiscoverSchemaResult>>(`${this.baseUrl}/discover`, payload)
      .pipe(map((r) => r.data));
  }

  previewSchemaPlan(payload: SchemaPlanPreviewRequest): Observable<SchemaPlanPreviewDto> {
    return this.http
      .post<ApiResponse<SchemaPlanPreviewDto>>(`${API_BASE_PATH}/schema-plan/preview`, payload)
      .pipe(map((r) => r.data));
  }

  getSchemaPlan(migrationId: string): Observable<SchemaPlanPreviewDto> {
    return this.http
      .get<ApiResponse<SchemaPlanPreviewDto>>(
        `${API_BASE_PATH}/schema-plan/${encodeURIComponent(migrationId)}`,
      )
      .pipe(map((r) => r.data));
  }

  approveSchemaPlan(payload: ApproveSchemaPlanRequest): Observable<ApproveSchemaPlanResponseDto> {
    return this.http
      .post<ApiResponse<ApproveSchemaPlanResponseDto>>(
        `${API_BASE_PATH}/schema-plan/approve`,
        payload,
      )
      .pipe(map((r) => r.data));
  }

  startMigration(
    migrationId: string,
    payload: StartMigrationRequestDto,
  ): Observable<MigrationExecutionDto> {
    return this.http
      .post<ApiResponse<MigrationExecutionDto>>(
        `${API_BASE_PATH}/migrations/${encodeURIComponent(migrationId)}/start`,
        payload,
      )
      .pipe(map((r) => r.data));
  }

  getMigrationProgress(migrationId: string): Observable<MigrationExecutionDto> {
    return this.http
      .get<ApiResponse<MigrationExecutionDto>>(
        `${API_BASE_PATH}/migrations/${encodeURIComponent(migrationId)}/progress`,
      )
      .pipe(map((r) => r.data));
  }

  pauseMigration(migrationId: string): Observable<MigrationExecutionDto> {
    return this.http
      .post<ApiResponse<MigrationExecutionDto>>(
        `${API_BASE_PATH}/migrations/${encodeURIComponent(migrationId)}/pause`,
        {},
      )
      .pipe(map((r) => r.data));
  }

  resumeMigration(migrationId: string): Observable<MigrationExecutionDto> {
    return this.http
      .post<ApiResponse<MigrationExecutionDto>>(
        `${API_BASE_PATH}/migrations/${encodeURIComponent(migrationId)}/resume`,
        {},
      )
      .pipe(map((r) => r.data));
  }

  cancelMigration(migrationId: string): Observable<MigrationExecutionDto> {
    return this.http
      .post<ApiResponse<MigrationExecutionDto>>(
        `${API_BASE_PATH}/migrations/${encodeURIComponent(migrationId)}/cancel`,
        {},
      )
      .pipe(map((r) => r.data));
  }

  deleteConnection(id: string): Observable<void> {
    return this.http.delete(`${this.baseUrl}/${encodeURIComponent(id)}`).pipe(map(() => undefined));
  }
}
