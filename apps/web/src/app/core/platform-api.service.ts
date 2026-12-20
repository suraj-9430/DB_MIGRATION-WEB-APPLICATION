import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  API_BASE_PATH,
  type AgentIdentitySummary,
  type AgentRole,
  type ApiResponse,
  type ConnectionResponseDto,
  type CreateEnrollmentTokenResponse,
  type RotateAgentCredentialResponse,
} from '@databridge/shared';
import { map, type Observable } from 'rxjs';

export interface ClientSummaryDto {
  readonly clientId: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'ARCHIVED' | 'DISABLED';
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectSummaryDto {
  readonly projectId: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MembershipSummaryDto {
  readonly clientId: string;
  readonly userId: string;
  readonly role: 'OWNER' | 'ADMIN' | 'ENGINEER' | 'VIEWER';
  readonly status: 'ACTIVE' | 'REVOKED';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditEventDto {
  readonly actorId: string;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly correlationId: string;
  readonly createdAt: string;
}

export interface HealthStatusDto {
  readonly status: string;
  readonly service: string;
  readonly version: string;
  readonly metadataStore?: {
    readonly provider: 'mongodb' | 'in-memory';
    readonly connected: boolean;
    readonly database: string | null;
    readonly latencyMs: number | null;
  };
}

@Injectable({ providedIn: 'root' })
export class PlatformApiService {
  private readonly http = inject(HttpClient);

  getHealth(): Observable<HealthStatusDto> {
    return this.http.get<ApiResponse<HealthStatusDto>>('/health').pipe(map((r) => r.data));
  }

  listAgents(): Observable<readonly AgentIdentitySummary[]> {
    return this.http
      .get<ApiResponse<{ agents: readonly AgentIdentitySummary[] }>>(`${API_BASE_PATH}/agents`)
      .pipe(map((r) => r.data.agents));
  }

  createEnrollmentToken(input: {
    clientId: string;
    projectId: string;
    role: AgentRole;
    ttlMinutes: number;
    label?: string;
  }): Observable<CreateEnrollmentTokenResponse> {
    return this.http
      .post<ApiResponse<CreateEnrollmentTokenResponse>>(
        `${API_BASE_PATH}/agents/enrollment-tokens`,
        input,
      )
      .pipe(map((r) => r.data));
  }

  rotateAgentCredential(agentId: string): Observable<RotateAgentCredentialResponse> {
    return this.http
      .post<ApiResponse<RotateAgentCredentialResponse>>(
        `${API_BASE_PATH}/agents/${encodeURIComponent(agentId)}/rotate-credential`,
        {},
      )
      .pipe(map((r) => r.data));
  }

  revokeAgent(agentId: string, reason: string): Observable<AgentIdentitySummary> {
    return this.http
      .post<ApiResponse<AgentIdentitySummary>>(
        `${API_BASE_PATH}/agents/${encodeURIComponent(agentId)}/revoke`,
        { reason },
      )
      .pipe(map((r) => r.data));
  }

  listClients(filters?: {
    search?: string;
    status?: string;
  }): Observable<readonly ClientSummaryDto[]> {
    const params = new URLSearchParams();
    if (filters?.search?.trim()) params.set('search', filters.search.trim());
    if (filters?.status?.trim()) params.set('status', filters.status.trim());
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.http
      .get<ApiResponse<{ clients: readonly ClientSummaryDto[] }>>(`${API_BASE_PATH}/clients${qs}`)
      .pipe(map((r) => r.data.clients));
  }

  createClient(name: string): Observable<ClientSummaryDto> {
    return this.http
      .post<ApiResponse<ClientSummaryDto>>(`${API_BASE_PATH}/clients`, { name })
      .pipe(map((r) => r.data));
  }

  updateClient(clientId: string, name: string, version: number): Observable<ClientSummaryDto> {
    return this.http
      .patch<ApiResponse<ClientSummaryDto>>(
        `${API_BASE_PATH}/clients/${encodeURIComponent(clientId)}`,
        { name, version },
      )
      .pipe(map((r) => r.data));
  }

  archiveClient(clientId: string): Observable<ClientSummaryDto> {
    return this.http
      .post<ApiResponse<ClientSummaryDto>>(
        `${API_BASE_PATH}/clients/${encodeURIComponent(clientId)}/archive`,
        {},
      )
      .pipe(map((r) => r.data));
  }

  listMemberships(clientId: string): Observable<readonly MembershipSummaryDto[]> {
    return this.http
      .get<ApiResponse<{ members: readonly MembershipSummaryDto[] }>>(
        `${API_BASE_PATH}/clients/${encodeURIComponent(clientId)}/memberships`,
      )
      .pipe(map((r) => r.data.members));
  }

  addMembership(
    clientId: string,
    userId: string,
    role: 'OWNER' | 'ADMIN' | 'ENGINEER' | 'VIEWER',
  ): Observable<MembershipSummaryDto> {
    return this.http
      .post<ApiResponse<MembershipSummaryDto>>(
        `${API_BASE_PATH}/clients/${encodeURIComponent(clientId)}/memberships`,
        { userId, role },
      )
      .pipe(map((r) => r.data));
  }

  updateMembershipRole(
    clientId: string,
    userId: string,
    role: 'OWNER' | 'ADMIN' | 'ENGINEER' | 'VIEWER',
  ): Observable<MembershipSummaryDto> {
    return this.http
      .patch<ApiResponse<MembershipSummaryDto>>(
        `${API_BASE_PATH}/clients/${encodeURIComponent(clientId)}/memberships/${encodeURIComponent(userId)}`,
        { role },
      )
      .pipe(map((r) => r.data));
  }

  removeMembership(clientId: string, userId: string): Observable<void> {
    return this.http
      .delete<ApiResponse<{ revoked: true }>>(
        `${API_BASE_PATH}/clients/${encodeURIComponent(clientId)}/memberships/${encodeURIComponent(userId)}`,
      )
      .pipe(map(() => undefined));
  }

  listProjects(filters?: {
    clientId?: string;
    search?: string;
    status?: string;
  }): Observable<readonly ProjectSummaryDto[]> {
    const params = new URLSearchParams();
    if (filters?.clientId?.trim()) params.set('clientId', filters.clientId.trim());
    if (filters?.search?.trim()) params.set('search', filters.search.trim());
    if (filters?.status?.trim()) params.set('status', filters.status.trim());
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.http
      .get<ApiResponse<{ projects: readonly ProjectSummaryDto[] }>>(
        `${API_BASE_PATH}/projects${qs}`,
      )
      .pipe(map((r) => r.data.projects));
  }

  createProject(input: {
    clientId: string;
    name: string;
    description: string;
  }): Observable<ProjectSummaryDto> {
    return this.http
      .post<ApiResponse<ProjectSummaryDto>>(`${API_BASE_PATH}/projects`, input)
      .pipe(map((r) => r.data));
  }

  updateProject(
    projectId: string,
    input: { name: string; description: string; version: number },
  ): Observable<ProjectSummaryDto> {
    return this.http
      .patch<ApiResponse<ProjectSummaryDto>>(
        `${API_BASE_PATH}/projects/${encodeURIComponent(projectId)}`,
        input,
      )
      .pipe(map((r) => r.data));
  }

  archiveProject(projectId: string): Observable<ProjectSummaryDto> {
    return this.http
      .post<ApiResponse<ProjectSummaryDto>>(
        `${API_BASE_PATH}/projects/${encodeURIComponent(projectId)}/archive`,
        {},
      )
      .pipe(map((r) => r.data));
  }

  listConnections(): Observable<readonly ConnectionResponseDto[]> {
    return this.http
      .get<ApiResponse<readonly ConnectionResponseDto[]>>(`${API_BASE_PATH}/connections`)
      .pipe(map((r) => r.data));
  }

  listAuditEvents(action?: string): Observable<readonly AuditEventDto[]> {
    const query = action?.trim() ? `?action=${encodeURIComponent(action.trim())}` : '';
    return this.http
      .get<ApiResponse<{ events: readonly AuditEventDto[] }>>(
        `${API_BASE_PATH}/audit-events${query}`,
      )
      .pipe(map((r) => r.data.events));
  }
}
