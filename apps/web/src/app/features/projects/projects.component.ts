import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { ActivatedRoute } from '@angular/router';
import { PlatformApiService, type ProjectSummaryDto } from '../../core/platform-api.service';

@Component({
  selector: 'app-projects',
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
          <h2 class="text-2xl font-semibold tracking-tight text-slate-900">Migration Projects</h2>
          <p class="mt-1 text-sm text-slate-600">
            Client-scoped migration projects persisted in MongoDB (<code>projects</code>).
          </p>
        </div>
        <button mat-stroked-button type="button" (click)="refresh()" [disabled]="loading()">
          Refresh
        </button>
      </div>

      <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
        <h3 class="text-base font-semibold text-slate-900">Create Project</h3>
        <form [formGroup]="form" (ngSubmit)="create()" class="mt-4 grid gap-3 md:grid-cols-3">
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Client ID</mat-label>
            <input matInput formControlName="clientId" placeholder="local-client" />
          </mat-form-field>

          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Project Name</mat-label>
            <input matInput formControlName="name" placeholder="Core IAM Migration" />
          </mat-form-field>

          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Description</mat-label>
            <input
              matInput
              formControlName="description"
              placeholder="MySQL to PostgreSQL/Oracle"
            />
          </mat-form-field>

          <div class="md:col-span-3">
            <button
              mat-flat-button
              color="primary"
              type="submit"
              [disabled]="form.invalid || saving()"
            >
              {{ saving() ? 'Creating…' : 'Create Project' }}
            </button>
          </div>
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
          <h3 class="text-base font-semibold text-slate-900">Projects ({{ projects().length }})</h3>
          <div class="flex flex-wrap items-center gap-2">
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="w-44">
              <mat-label>Filter Client ID</mat-label>
              <input matInput [formControl]="clientFilter" placeholder="All clients" />
            </mat-form-field>
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="w-48">
              <mat-label>Search</mat-label>
              <input matInput [formControl]="searchControl" placeholder="Project name" />
            </mat-form-field>
            <mat-form-field appearance="outline" subscriptSizing="dynamic" class="w-36">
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
          <p class="mt-4 text-sm text-slate-500">Loading projects…</p>
        } @else if (projects().length === 0) {
          <p class="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
            No matching migration projects found.
          </p>
        } @else {
          <div class="mt-4 divide-y divide-slate-100">
            @for (project of projects(); track project.projectId) {
              <div class="py-3">
                <div class="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <div>
                    <div class="font-medium text-slate-900">{{ project.name }}</div>
                    <div class="text-xs text-slate-500">
                      {{ project.description || 'No description' }} · Client:
                      <span class="font-mono">{{ project.clientId }}</span> · v{{ project.version }}
                    </div>
                  </div>
                  <div class="flex items-center gap-2">
                    <span
                      class="rounded-full px-2.5 py-0.5 text-xs font-medium"
                      [class]="
                        project.status === 'ACTIVE'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-600'
                      "
                    >
                      {{ project.status }}
                    </span>
                    <button mat-stroked-button type="button" (click)="startEdit(project)">
                      {{ editingProject()?.projectId === project.projectId ? 'Cancel' : 'Edit' }}
                    </button>
                    @if (project.status === 'ACTIVE') {
                      <button
                        mat-stroked-button
                        color="warn"
                        type="button"
                        (click)="archive(project)"
                      >
                        Archive
                      </button>
                    }
                  </div>
                </div>

                @if (editingProject()?.projectId === project.projectId) {
                  <form
                    [formGroup]="editForm"
                    (ngSubmit)="saveEdit(project)"
                    class="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-3"
                  >
                    <mat-form-field appearance="outline" subscriptSizing="dynamic" class="bg-white">
                      <mat-label>Project Name</mat-label>
                      <input matInput formControlName="name" />
                    </mat-form-field>
                    <mat-form-field appearance="outline" subscriptSizing="dynamic" class="bg-white">
                      <mat-label>Description</mat-label>
                      <input matInput formControlName="description" />
                    </mat-form-field>
                    <div class="flex items-center">
                      <button
                        mat-flat-button
                        color="primary"
                        type="submit"
                        [disabled]="editForm.invalid"
                      >
                        Save Changes
                      </button>
                    </div>
                  </form>
                }
              </div>
            }
          </div>
        }
      </mat-card>
    </div>
  `,
})
export class ProjectsComponent {
  private readonly api = inject(PlatformApiService);
  private readonly fb = inject(FormBuilder);
  private readonly route = inject(ActivatedRoute);

  protected readonly projects = signal<readonly ProjectSummaryDto[]>([]);
  protected readonly editingProject = signal<ProjectSummaryDto | null>(null);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly successMessage = signal<string | null>(null);

  protected readonly clientFilter = new FormControl('', { nonNullable: true });
  protected readonly searchControl = new FormControl('', { nonNullable: true });
  protected readonly statusControl = new FormControl('', { nonNullable: true });

  protected readonly form = this.fb.nonNullable.group({
    clientId: ['local-client', [Validators.required]],
    name: ['', [Validators.required, Validators.minLength(2)]],
    description: [''],
  });
  protected readonly editForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    description: [''],
  });

  constructor() {
    const queryClientId = this.route.snapshot.queryParamMap.get('clientId');
    if (queryClientId) {
      this.clientFilter.setValue(queryClientId);
      this.form.patchValue({ clientId: queryClientId });
    }
    this.refresh();
  }

  refresh(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.api
      .listProjects({
        clientId: this.clientFilter.value,
        search: this.searchControl.value,
        status: this.statusControl.value,
      })
      .subscribe({
        next: (list) => {
          this.projects.set(list);
          this.loading.set(false);
        },
        error: () => {
          this.errorMessage.set('Unable to load projects from the API.');
          this.loading.set(false);
        },
      });
  }

  create(): void {
    if (this.form.invalid) return;
    this.saving.set(true);
    this.errorMessage.set(null);
    this.successMessage.set(null);
    this.api.createProject(this.form.getRawValue()).subscribe({
      next: () => {
        this.form.patchValue({ name: '', description: '' });
        this.saving.set(false);
        this.successMessage.set('Migration project created.');
        this.refresh();
      },
      error: () => {
        this.errorMessage.set('Failed to create project (name may already exist for client).');
        this.saving.set(false);
      },
    });
  }

  startEdit(project: ProjectSummaryDto): void {
    if (this.editingProject()?.projectId === project.projectId) {
      this.editingProject.set(null);
      return;
    }
    this.editingProject.set(project);
    this.editForm.setValue({ name: project.name, description: project.description });
  }

  saveEdit(project: ProjectSummaryDto): void {
    if (this.editForm.invalid) return;
    this.errorMessage.set(null);
    const val = this.editForm.getRawValue();
    this.api
      .updateProject(project.projectId, {
        name: val.name,
        description: val.description,
        version: project.version,
      })
      .subscribe({
        next: () => {
          this.editingProject.set(null);
          this.successMessage.set(`Updated project "${val.name}".`);
          this.refresh();
        },
        error: (err: { error?: { error?: { message?: string } } }) => {
          this.errorMessage.set(err.error?.error?.message ?? 'Failed to update project.');
        },
      });
  }

  archive(project: ProjectSummaryDto): void {
    const confirmed = window.confirm(
      `Archive project "${project.name}"? Historical schema plans, executions, and audit logs will be retained.`,
    );
    if (!confirmed) return;
    this.errorMessage.set(null);
    this.api.archiveProject(project.projectId).subscribe({
      next: () => {
        this.successMessage.set(`Archived project "${project.name}".`);
        this.refresh();
      },
      error: () => this.errorMessage.set('Failed to archive project.'),
    });
  }
}
