import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import {
  PlatformApiService,
  type ClientSummaryDto,
  type MembershipSummaryDto,
} from '../../core/platform-api.service';

type ClientRole = 'OWNER' | 'ADMIN' | 'ENGINEER' | 'VIEWER';

@Component({
  selector: 'app-clients',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatCardModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mx-auto max-w-6xl space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold tracking-tight text-slate-900">
            Clients & Memberships
          </h2>
          <p class="mt-1 text-sm text-slate-600">
            Manage tenant organizations, memberships, roles, and soft-archive lifecycle in MongoDB.
          </p>
        </div>
        <button mat-stroked-button type="button" (click)="refresh()" [disabled]="loading()">
          Refresh
        </button>
      </div>

      <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
        <h3 class="text-base font-semibold text-slate-900">Create Client Organization</h3>
        <form [formGroup]="form" (ngSubmit)="create()" class="mt-4 flex flex-wrap gap-3">
          <mat-form-field appearance="outline" subscriptSizing="dynamic" class="min-w-72 flex-1">
            <mat-label>Organization Name</mat-label>
            <input matInput formControlName="name" placeholder="Acme Financial Corp" />
          </mat-form-field>
          <button
            mat-flat-button
            color="primary"
            type="submit"
            [disabled]="form.invalid || saving()"
          >
            {{ saving() ? 'Creating…' : 'Create Client' }}
          </button>
        </form>
      </mat-card>

      @if (errorMessage()) {
        <div class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {{ errorMessage() }}
        </div>
      }

      @if (successMessage()) {
        <div
          class="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800"
        >
          {{ successMessage() }}
        </div>
      }

      <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h3 class="text-base font-semibold text-slate-900">
            Registered Clients ({{ clients().length }})
          </h3>
          <div class="flex flex-wrap items-center gap-2">
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="w-56">
              <mat-label>Search</mat-label>
              <input matInput [formControl]="searchControl" placeholder="Client name" />
            </mat-form-field>
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="w-40">
              <mat-label>Status</mat-label>
              <mat-select [formControl]="statusControl">
                <mat-option value="">All</mat-option>
                <mat-option value="ACTIVE">ACTIVE</mat-option>
                <mat-option value="ARCHIVED">ARCHIVED</mat-option>
              </mat-select>
            </mat-form-field>
            <button mat-stroked-button type="button" (click)="refresh()">Apply</button>
          </div>
        </div>

        @if (loading()) {
          <p class="mt-4 text-sm text-slate-500">Loading clients…</p>
        } @else if (clients().length === 0) {
          <p class="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
            No matching clients found.
          </p>
        } @else {
          <div class="mt-4 divide-y divide-slate-100">
            @for (client of clients(); track client.clientId) {
              <div class="py-3">
                <div class="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <div>
                    <div class="font-medium text-slate-900">{{ client.name }}</div>
                    <div class="text-xs font-mono text-slate-500">
                      {{ client.clientId }} · v{{ client.version }}
                    </div>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <span
                      class="rounded-full px-2.5 py-0.5 text-xs font-medium"
                      [class]="
                        client.status === 'ACTIVE'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-600'
                      "
                    >
                      {{ client.status }}
                    </span>
                    <a
                      mat-stroked-button
                      routerLink="/projects"
                      [queryParams]="{ clientId: client.clientId }"
                    >
                      Projects
                    </a>
                    <button mat-stroked-button type="button" (click)="toggleDetails(client)">
                      {{ selectedClient()?.clientId === client.clientId ? 'Close' : 'Manage' }}
                    </button>
                    @if (client.status === 'ACTIVE') {
                      <button
                        mat-stroked-button
                        color="warn"
                        type="button"
                        (click)="archive(client)"
                      >
                        Archive
                      </button>
                    }
                  </div>
                </div>

                @if (selectedClient()?.clientId === client.clientId) {
                  <div class="mt-4 space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <div>
                      <h4 class="text-xs font-semibold uppercase tracking-wide text-slate-600">
                        Edit Client Name
                      </h4>
                      <form
                        [formGroup]="editForm"
                        (ngSubmit)="saveClientEdit(client)"
                        class="mt-2 flex flex-wrap gap-2"
                      >
                        <mat-form-field
                          appearance="outline"
                          subscriptSizing="dynamic"
                          class="min-w-64 flex-1 bg-white"
                        >
                          <mat-label>Client Name</mat-label>
                          <input matInput formControlName="name" />
                        </mat-form-field>
                        <button
                          mat-flat-button
                          color="primary"
                          type="submit"
                          [disabled]="editForm.invalid"
                        >
                          Save
                        </button>
                      </form>
                    </div>

                    <div class="border-t border-slate-200 pt-4">
                      <h4 class="text-xs font-semibold uppercase tracking-wide text-slate-600">
                        Memberships ({{ members().length }})
                      </h4>
                      <form
                        [formGroup]="memberForm"
                        (ngSubmit)="addMember(client.clientId)"
                        class="mt-2 flex flex-wrap items-center gap-2"
                      >
                        <mat-form-field
                          appearance="outline"
                          subscriptSizing="dynamic"
                          class="min-w-56 flex-1 bg-white"
                        >
                          <mat-label>Existing User ID</mat-label>
                          <input matInput formControlName="userId" placeholder="usr_..." />
                        </mat-form-field>
                        <mat-form-field
                          appearance="outline"
                          subscriptSizing="dynamic"
                          class="w-40 bg-white"
                        >
                          <mat-label>Role</mat-label>
                          <mat-select formControlName="role">
                            <mat-option value="OWNER">OWNER</mat-option>
                            <mat-option value="ADMIN">ADMIN</mat-option>
                            <mat-option value="ENGINEER">ENGINEER</mat-option>
                            <mat-option value="VIEWER">VIEWER</mat-option>
                          </mat-select>
                        </mat-form-field>
                        <button
                          mat-flat-button
                          color="primary"
                          type="submit"
                          [disabled]="memberForm.invalid"
                        >
                          Add Member
                        </button>
                      </form>

                      @if (membersLoading()) {
                        <p class="mt-2 text-xs text-slate-500">Loading memberships…</p>
                      } @else if (members().length === 0) {
                        <p class="mt-2 text-xs text-slate-500">No members assigned yet.</p>
                      } @else {
                        <div class="mt-3 divide-y divide-slate-200 rounded bg-white px-3">
                          @for (m of members(); track m.userId) {
                            <div
                              class="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                            >
                              <div>
                                <span class="font-mono text-slate-800">{{ m.userId }}</span>
                                <span class="ml-2 text-slate-500">({{ m.status }})</span>
                              </div>
                              <div class="flex items-center gap-2">
                                <span class="rounded bg-slate-100 px-2 py-0.5 font-medium">
                                  {{ m.role }}
                                </span>
                                @if (m.status === 'ACTIVE') {
                                  <button
                                    mat-stroked-button
                                    type="button"
                                    (click)="changeRole(client.clientId, m.userId, 'ADMIN')"
                                  >
                                    Set ADMIN
                                  </button>
                                  <button
                                    mat-stroked-button
                                    color="warn"
                                    type="button"
                                    (click)="removeMember(client.clientId, m.userId)"
                                  >
                                    Remove
                                  </button>
                                }
                              </div>
                            </div>
                          }
                        </div>
                      }
                    </div>
                  </div>
                }
              </div>
            }
          </div>
        }
      </mat-card>
    </div>
  `,
})
export class ClientsComponent {
  private readonly api = inject(PlatformApiService);
  private readonly fb = inject(FormBuilder);

  protected readonly clients = signal<readonly ClientSummaryDto[]>([]);
  protected readonly selectedClient = signal<ClientSummaryDto | null>(null);
  protected readonly members = signal<readonly MembershipSummaryDto[]>([]);
  protected readonly membersLoading = signal(false);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly successMessage = signal<string | null>(null);

  protected readonly searchControl = new FormControl('', { nonNullable: true });
  protected readonly statusControl = new FormControl('', { nonNullable: true });

  protected readonly form = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
  });
  protected readonly editForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
  });
  protected readonly memberForm = this.fb.nonNullable.group({
    userId: ['', [Validators.required]],
    role: ['ENGINEER' as ClientRole, [Validators.required]],
  });

  constructor() {
    this.refresh();
  }

  refresh(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.api
      .listClients({
        search: this.searchControl.value,
        status: this.statusControl.value,
      })
      .subscribe({
        next: (list) => {
          this.clients.set(list);
          this.loading.set(false);
        },
        error: () => {
          this.errorMessage.set('Unable to load clients from the API.');
          this.loading.set(false);
        },
      });
  }

  create(): void {
    if (this.form.invalid) return;
    this.saving.set(true);
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.api.createClient(this.form.getRawValue().name).subscribe({
      next: () => {
        this.form.reset({ name: '' });
        this.saving.set(false);
        this.successMessage.set('Client organization created.');
        this.refresh();
      },
      error: () => {
        this.errorMessage.set('Failed to create client (name may already exist).');
        this.saving.set(false);
      },
    });
  }

  toggleDetails(client: ClientSummaryDto): void {
    if (this.selectedClient()?.clientId === client.clientId) {
      this.selectedClient.set(null);
      return;
    }
    this.selectedClient.set(client);
    this.editForm.setValue({ name: client.name });
    this.loadMembers(client.clientId);
  }

  saveClientEdit(client: ClientSummaryDto): void {
    if (this.editForm.invalid) return;
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.api
      .updateClient(client.clientId, this.editForm.getRawValue().name, client.version)
      .subscribe({
        next: (updated) => {
          this.selectedClient.set(updated);
          this.successMessage.set(`Updated client "${updated.name}".`);
          this.refresh();
        },
        error: (err: { error?: { error?: { message?: string } } }) => {
          this.errorMessage.set(err.error?.error?.message ?? 'Failed to update client.');
        },
      });
  }

  archive(client: ClientSummaryDto): void {
    const confirmed = window.confirm(
      `Archive "${client.name}"? Historical projects, plans, executions, and audit logs will be retained.`,
    );
    if (!confirmed) return;
    this.errorMessage.set(null);
    this.api.archiveClient(client.clientId).subscribe({
      next: () => {
        this.successMessage.set(`Archived client "${client.name}" (history retained).`);
        this.selectedClient.set(null);
        this.refresh();
      },
      error: () => this.errorMessage.set('Failed to archive client.'),
    });
  }

  private loadMembers(clientId: string): void {
    this.membersLoading.set(true);
    this.api.listMemberships(clientId).subscribe({
      next: (list) => {
        this.members.set(list);
        this.membersLoading.set(false);
      },
      error: () => {
        this.errorMessage.set('Unable to load client memberships.');
        this.membersLoading.set(false);
      },
    });
  }

  addMember(clientId: string): void {
    if (this.memberForm.invalid) return;
    const val = this.memberForm.getRawValue();
    this.errorMessage.set(null);
    this.api.addMembership(clientId, val.userId, val.role).subscribe({
      next: () => {
        this.memberForm.patchValue({ userId: '' });
        this.loadMembers(clientId);
      },
      error: (err: { error?: { error?: { message?: string } } }) => {
        this.errorMessage.set(err.error?.error?.message ?? 'Failed to add member.');
      },
    });
  }

  changeRole(clientId: string, userId: string, role: ClientRole): void {
    this.errorMessage.set(null);
    this.api.updateMembershipRole(clientId, userId, role).subscribe({
      next: () => this.loadMembers(clientId),
      error: (err: { error?: { error?: { message?: string } } }) => {
        this.errorMessage.set(err.error?.error?.message ?? 'Failed to update role.');
      },
    });
  }

  removeMember(clientId: string, userId: string): void {
    this.errorMessage.set(null);
    this.api.removeMembership(clientId, userId).subscribe({
      next: () => this.loadMembers(clientId),
      error: (err: { error?: { error?: { message?: string } } }) => {
        this.errorMessage.set(err.error?.error?.message ?? 'Failed to remove member.');
      },
    });
  }
}
