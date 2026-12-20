import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import type {
  AgentIdentitySummary,
  AgentRole,
  CreateEnrollmentTokenResponse,
} from '@databridge/shared';
import { PlatformApiService } from '../../core/platform-api.service';

@Component({
  selector: 'app-agents',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatCardModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mx-auto max-w-6xl space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold tracking-tight text-slate-900">Self-Hosted Agents</h2>
          <p class="mt-1 text-sm text-slate-600">
            Generate single-use enrollment tokens, monitor heartbeats, rotate credentials, and
            revoke agents.
          </p>
        </div>
        <button mat-stroked-button type="button" (click)="refresh()" [disabled]="loading()">
          Refresh
        </button>
      </div>

      <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
        <h3 class="text-base font-semibold text-slate-900">Create Single-Use Enrollment Token</h3>
        <form
          [formGroup]="tokenForm"
          (ngSubmit)="generateToken()"
          class="mt-4 grid gap-4 md:grid-cols-4"
        >
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Client ID</mat-label>
            <input matInput formControlName="clientId" placeholder="local-client" />
          </mat-form-field>

          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Project ID</mat-label>
            <input matInput formControlName="projectId" placeholder="local-project" />
          </mat-form-field>

          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Agent Role</mat-label>
            <mat-select formControlName="role">
              <mat-option value="BOTH">BOTH (Source & Target)</mat-option>
              <mat-option value="SOURCE">SOURCE Only</mat-option>
              <mat-option value="TARGET">TARGET Only</mat-option>
            </mat-select>
          </mat-form-field>

          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>TTL (Minutes)</mat-label>
            <input matInput type="number" formControlName="ttlMinutes" min="1" max="60" />
          </mat-form-field>

          <div class="md:col-span-4 flex items-center gap-3">
            <button
              mat-flat-button
              color="primary"
              type="submit"
              [disabled]="tokenForm.invalid || generating()"
            >
              {{ generating() ? 'Generating…' : 'Generate Token' }}
            </button>
            <span class="text-xs text-slate-500">
              Tokens expire automatically and can only be used once.
            </span>
          </div>
        </form>

        @if (generatedToken(); as tok) {
          <div class="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
            <p class="font-semibold text-amber-900">
              Copy this enrollment token now — it will never be shown again.
            </p>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <code
                class="rounded bg-white px-2.5 py-1 text-xs font-mono text-slate-900 border border-amber-200"
              >
                {{ tok.enrollmentToken }}
              </code>
              <button mat-stroked-button type="button" (click)="copyToken(tok.enrollmentToken)">
                Copy
              </button>
              <span class="text-xs text-amber-800">Expires: {{ tok.expiresAt }}</span>
            </div>
          </div>
        }
      </mat-card>

      @if (errorMessage()) {
        <div class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {{ errorMessage() }}
        </div>
      }

      @if (rotatedSecret(); as rot) {
        <div class="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm">
          <p class="font-semibold text-emerald-900">
            Rotated credential for {{ rot.agentId }} (v{{ rot.version }}) — copy now, shown once:
          </p>
          <code
            class="mt-2 inline-block rounded bg-white px-2.5 py-1 text-xs font-mono text-slate-900 border border-emerald-200"
          >
            {{ rot.secret }}
          </code>
        </div>
      }

      <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
        <h3 class="text-base font-semibold text-slate-900">
          Enrolled Agents ({{ agents().length }})
        </h3>

        @if (loading()) {
          <p class="mt-4 text-sm text-slate-500">Loading agents from MongoDB…</p>
        } @else if (agents().length === 0) {
          <p class="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
            No enrolled agents yet. Generate a single-use token above to register your first agent.
          </p>
        } @else {
          <div class="mt-4 overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th class="py-2 pr-4">Agent</th>
                  <th class="py-2 pr-4">Project</th>
                  <th class="py-2 pr-4">Role</th>
                  <th class="py-2 pr-4">Version</th>
                  <th class="py-2 pr-4">Status</th>
                  <th class="py-2">Actions</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                @for (agent of agents(); track agent.agentId) {
                  <tr>
                    <td class="py-3 pr-4">
                      <div class="font-medium text-slate-900">{{ agent.name }}</div>
                      <div class="text-xs font-mono text-slate-500">{{ agent.agentId }}</div>
                    </td>
                    <td class="py-3 pr-4 text-slate-700">{{ agent.projectId }}</td>
                    <td class="py-3 pr-4">
                      <span
                        class="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                      >
                        {{ agent.role }}
                      </span>
                    </td>
                    <td class="py-3 pr-4 text-slate-700">v{{ agent.version }}</td>
                    <td class="py-3 pr-4">
                      <span
                        class="rounded-full px-2.5 py-0.5 text-xs font-medium"
                        [class]="
                          agent.status === 'ONLINE'
                            ? 'bg-emerald-50 text-emerald-700'
                            : agent.status === 'REVOKED'
                              ? 'bg-red-50 text-red-700'
                              : 'bg-slate-100 text-slate-600'
                        "
                      >
                        {{ agent.status }}
                      </span>
                    </td>
                    <td class="py-3">
                      <div class="flex gap-2">
                        <button
                          mat-stroked-button
                          type="button"
                          [disabled]="agent.status === 'REVOKED'"
                          (click)="rotate(agent.agentId)"
                        >
                          Rotate
                        </button>
                        <button
                          mat-stroked-button
                          color="warn"
                          type="button"
                          [disabled]="agent.status === 'REVOKED'"
                          (click)="revoke(agent.agentId)"
                        >
                          Revoke
                        </button>
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </mat-card>
    </div>
  `,
})
export class AgentsComponent {
  private readonly api = inject(PlatformApiService);
  private readonly fb = inject(FormBuilder);

  protected readonly agents = signal<readonly AgentIdentitySummary[]>([]);
  protected readonly loading = signal(false);
  protected readonly generating = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly generatedToken = signal<CreateEnrollmentTokenResponse | null>(null);
  protected readonly rotatedSecret = signal<{
    agentId: string;
    secret: string;
    version: number;
  } | null>(null);

  protected readonly tokenForm = this.fb.nonNullable.group({
    clientId: ['local-client', [Validators.required]],
    projectId: ['local-project', [Validators.required]],
    role: ['BOTH' as AgentRole, [Validators.required]],
    ttlMinutes: [15, [Validators.required, Validators.min(1), Validators.max(60)]],
  });

  constructor() {
    this.refresh();
  }

  refresh(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.api.listAgents().subscribe({
      next: (list) => {
        this.agents.set(list);
        this.loading.set(false);
      },
      error: () => {
        this.errorMessage.set('Unable to load agents from the API.');
        this.loading.set(false);
      },
    });
  }

  generateToken(): void {
    if (this.tokenForm.invalid) return;
    this.generating.set(true);
    this.errorMessage.set(null);
    const val = this.tokenForm.getRawValue();
    this.api.createEnrollmentToken(val).subscribe({
      next: (tok) => {
        this.generatedToken.set(tok);
        this.generating.set(false);
      },
      error: () => {
        this.errorMessage.set('Failed to generate enrollment token.');
        this.generating.set(false);
      },
    });
  }

  copyToken(token: string): void {
    void navigator.clipboard?.writeText(token);
  }

  rotate(agentId: string): void {
    this.errorMessage.set(null);
    this.api.rotateAgentCredential(agentId).subscribe({
      next: (res) => {
        this.rotatedSecret.set({
          agentId: res.agentId,
          secret: res.agentSecret,
          version: res.credentialVersion,
        });
        this.refresh();
      },
      error: () => {
        this.errorMessage.set('Failed to rotate agent credential.');
      },
    });
  }

  revoke(agentId: string): void {
    this.errorMessage.set(null);
    this.api.revokeAgent(agentId, 'Revoked via Angular Agents Console').subscribe({
      next: () => this.refresh(),
      error: () => this.errorMessage.set('Failed to revoke agent.'),
    });
  }
}
