import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { PlatformApiService, type AuditEventDto } from '../../core/platform-api.service';

@Component({
  selector: 'app-audit-settings',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatCardModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mx-auto max-w-6xl space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold tracking-tight text-slate-900">Audit Log & Settings</h2>
          <p class="mt-1 text-sm text-slate-600">
            Append-only security and governance events from MongoDB (<code>audit_logs</code>).
          </p>
        </div>
        <div class="flex items-center gap-2">
          <mat-form-field appearance="outline" subscriptSizing="dynamic" class="w-64">
            <mat-label>Filter by Action</mat-label>
            <input matInput [formControl]="actionFilter" placeholder="AGENT_ENROLLED" />
          </mat-form-field>
          <button mat-stroked-button type="button" (click)="refresh()" [disabled]="loading()">
            Search
          </button>
        </div>
      </div>

      @if (errorMessage()) {
        <div class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {{ errorMessage() }}
        </div>
      }

      <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
        <h3 class="text-base font-semibold text-slate-900">
          Recent Events ({{ events().length }})
        </h3>

        @if (loading()) {
          <p class="mt-4 text-sm text-slate-500">Loading audit events…</p>
        } @else if (events().length === 0) {
          <p class="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
            No audit events recorded yet. Actions like creating clients, projects, or enrolling
            agents appear here automatically.
          </p>
        } @else {
          <div class="mt-4 overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th class="py-2 pr-4">Timestamp</th>
                  <th class="py-2 pr-4">Action</th>
                  <th class="py-2 pr-4">Actor</th>
                  <th class="py-2 pr-4">Resource</th>
                  <th class="py-2">Correlation ID</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                @for (ev of events(); track ev.correlationId + ev.createdAt) {
                  <tr>
                    <td class="py-2.5 pr-4 text-xs text-slate-500">{{ ev.createdAt }}</td>
                    <td class="py-2.5 pr-4">
                      <span
                        class="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800"
                      >
                        {{ ev.action }}
                      </span>
                    </td>
                    <td class="py-2.5 pr-4 text-slate-700">{{ ev.actorId }}</td>
                    <td class="py-2.5 pr-4 text-xs font-mono text-slate-600">
                      {{ ev.resourceType }}:{{ ev.resourceId }}
                    </td>
                    <td class="py-2.5 text-xs font-mono text-slate-500">{{ ev.correlationId }}</td>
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
export class AuditSettingsComponent {
  private readonly api = inject(PlatformApiService);

  protected readonly events = signal<readonly AuditEventDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly actionFilter = new FormControl('', { nonNullable: true });

  constructor() {
    this.refresh();
  }

  refresh(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.api.listAuditEvents(this.actionFilter.value).subscribe({
      next: (list) => {
        this.events.set(list);
        this.loading.set(false);
      },
      error: () => {
        this.errorMessage.set('Unable to load audit events from the API.');
        this.loading.set(false);
      },
    });
  }
}
