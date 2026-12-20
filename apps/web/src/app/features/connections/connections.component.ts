import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  type OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import {
  DEFAULT_DATABASE_PORTS,
  type ConnectionRole,
  type ConnectionSslMode,
  type CreateConnectionRequest,
  type DatabaseType,
  type DiscoveredTableSummary,
  type OracleConnectBy,
  validateCreateConnectionRequest,
} from '@databridge/shared';
import {
  ConnectionsApiService,
  type MigrationExecutionDto,
  type PreviewWarningSeverity,
  type SchemaPlanPreviewDto,
} from './connections-api.service';

type WizardStep = 'source' | 'tables' | 'target' | 'review';

interface NonSecretSourceSummary {
  readonly name: string;
  readonly databaseType: DatabaseType;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly sslMode: ConnectionSslMode;
  readonly projectId: string;
  readonly agentId: string;
  readonly testedAt: string;
  readonly durationMs: number | null;
}

interface NonSecretTargetSummary {
  readonly name: string;
  readonly databaseType: DatabaseType;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly connectBy?: OracleConnectBy;
  readonly identifier?: string;
  readonly username: string;
  readonly sslMode: ConnectionSslMode;
  readonly projectId: string;
  readonly agentId: string;
  readonly tested: boolean;
  readonly testedAt: string | null;
  readonly durationMs: number | null;
}

interface DependencyWarning {
  readonly tableKey: string;
  readonly constraintName: string;
  readonly referencedKey: string;
}

interface PersistedDraftState {
  readonly step: WizardStep;
  readonly source: NonSecretSourceSummary | null;
  readonly discoveredTables: readonly DiscoveredTableSummary[];
  readonly selectedTableKeys: readonly string[];
  readonly target: NonSecretTargetSummary | null;
}

const DRAFT_STORAGE_KEY = 'databridge.migration-draft.v1';

@Component({
  selector: 'app-connections',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mx-auto max-w-6xl space-y-6">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold tracking-tight text-slate-900">
            Database Migration Setup
          </h2>
          <p class="mt-1 text-sm text-slate-600">
            Verify source connection, discover tables, select what to migrate, and configure the
            target database.
          </p>
        </div>
        <button mat-stroked-button type="button" (click)="resetDraft()">Start Over</button>
      </div>

      <!-- Step Indicator -->
      <nav aria-label="Migration setup steps" class="grid gap-2 sm:grid-cols-4">
        @for (item of steps; track item.id; let i = $index) {
          <button
            type="button"
            (click)="goToStep(item.id)"
            [disabled]="!canNavigateTo(item.id)"
            class="flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition"
            [class]="
              activeStep() === item.id
                ? 'border-sky-500 bg-sky-50 text-sky-900 shadow-xs'
                : canNavigateTo(item.id)
                  ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  : 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400'
            "
          >
            <span
              class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
              [class]="
                activeStep() === item.id
                  ? 'bg-sky-600 text-white'
                  : canNavigateTo(item.id)
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-slate-200 text-slate-500'
              "
            >
              {{ i + 1 }}
            </span>
            <span class="min-w-0">
              <span class="block truncate text-sm font-medium">{{ item.label }}</span>
              <span class="block truncate text-[11px] opacity-75">{{ item.subtitle }}</span>
            </span>
          </button>
        }
      </nav>

      <div
        class="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-900"
        role="note"
      >
        <strong>Security boundary:</strong> The browser never connects directly to MySQL,
        PostgreSQL, or Oracle and never saves passwords in browser storage. Only non-secret draft
        metadata and selected table names are preserved across refresh.
      </div>

      @if (feedbackMessage()) {
        <div
          class="rounded-xl border px-4 py-3 text-sm"
          [class]="
            feedbackTone() === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : feedbackTone() === 'warning'
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          "
          role="status"
        >
          {{ feedbackMessage() }}
        </div>
      }

      <!-- STEP 1: SOURCE CONNECTION -->
      @if (activeStep() === 'source') {
        <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
          <div class="mb-5">
            <h3 class="text-base font-semibold text-slate-900">
              Step 1 · Source Database Connection
            </h3>
            <p class="mt-0.5 text-xs text-slate-500">
              Connect to your source MySQL or PostgreSQL database through the assigned self-hosted
              agent. After verification succeeds, tables are discovered automatically.
            </p>
          </div>

          <form [formGroup]="sourceForm" (ngSubmit)="onTestAndDiscover()" class="space-y-4">
            <div class="grid gap-4 md:grid-cols-2">
              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Connection Name</mat-label>
                <input
                  matInput
                  formControlName="name"
                  placeholder="e.g. Suraj Trade MySQL"
                  autocomplete="off"
                />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Database Type</mat-label>
                <mat-select
                  formControlName="databaseType"
                  (selectionChange)="onSourceTypeChange($event.value)"
                >
                  <mat-option value="mysql">MySQL</mat-option>
                  <mat-option value="postgresql">PostgreSQL</mat-option>
                </mat-select>
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Project ID</mat-label>
                <input matInput formControlName="projectId" autocomplete="off" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Assigned Agent ID</mat-label>
                <input matInput formControlName="agentId" autocomplete="off" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Host</mat-label>
                <input matInput formControlName="host" placeholder="localhost" autocomplete="off" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Port</mat-label>
                <input matInput type="number" formControlName="port" min="1" max="65535" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Database Name</mat-label>
                <input
                  matInput
                  formControlName="databaseName"
                  placeholder="suraj_trade_iam"
                  autocomplete="off"
                />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>SSL Mode</mat-label>
                <mat-select formControlName="sslMode">
                  <mat-option value="disable">Disable (local dev only)</mat-option>
                  <mat-option value="require">Require TLS</mat-option>
                  <mat-option value="verify-full">Verify Full</mat-option>
                </mat-select>
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Username</mat-label>
                <input matInput formControlName="username" placeholder="root" autocomplete="off" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Password</mat-label>
                <input
                  matInput
                  [type]="hideSourcePassword() ? 'password' : 'text'"
                  formControlName="password"
                  autocomplete="new-password"
                />
                <button
                  mat-button
                  matSuffix
                  type="button"
                  (click)="hideSourcePassword.set(!hideSourcePassword())"
                >
                  {{ hideSourcePassword() ? 'Show' : 'Hide' }}
                </button>
              </mat-form-field>
            </div>

            @if (sourceErrorList().length > 0) {
              <div class="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                <p class="font-semibold">Please fix the following fields:</p>
                <ul class="mt-1 list-disc pl-5">
                  @for (err of sourceErrorList(); track err) {
                    <li>{{ err }}</li>
                  }
                </ul>
              </div>
            }

            <div class="flex flex-wrap items-center justify-end gap-3 pt-2">
              <button
                mat-flat-button
                color="primary"
                type="submit"
                [disabled]="testingSource() || discovering()"
              >
                @if (testingSource()) {
                  Testing connection...
                } @else if (discovering()) {
                  Discovering tables...
                } @else {
                  Test Connection & Discover Tables
                }
              </button>
            </div>
          </form>
        </mat-card>
      }

      <!-- STEP 2: SELECT TABLES TO MIGRATE -->
      @if (activeStep() === 'tables') {
        <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div class="flex items-center gap-2">
                <h3 class="text-lg font-semibold text-slate-900">Select tables to migrate</h3>
                <span
                  class="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 ring-inset"
                >
                  Connected
                </span>
              </div>
              @if (sourceSummary(); as src) {
                <p class="mt-1 text-sm text-slate-600">
                  Source:
                  <strong class="uppercase">{{ src.databaseType }}</strong> ·
                  <span class="font-mono text-xs">{{ src.databaseName }}</span>
                </p>
              }
            </div>
            <div class="text-right">
              <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Selected tables
              </p>
              <p class="text-xl font-semibold text-slate-900">
                {{ selectedTableKeys().length }} / {{ discoveredTables().length }}
              </p>
            </div>
          </div>

          <div class="mt-5 flex flex-wrap items-center justify-between gap-3">
            <input
              type="search"
              [value]="tableSearch()"
              (input)="onSearchInput($event)"
              placeholder="Search tables or columns..."
              class="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
            />
            <div class="flex items-center gap-2">
              <button mat-stroked-button type="button" (click)="selectAllFiltered()">
                Select All
              </button>
              <button mat-stroked-button type="button" (click)="clearSelection()">Clear</button>
            </div>
          </div>

          <div class="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200">
            @if (filteredTables().length === 0) {
              <p class="p-6 text-center text-sm text-slate-500">No matching tables found.</p>
            } @else {
              @for (table of filteredTables(); track tableKey(table)) {
                <div class="px-4 py-3 hover:bg-slate-50">
                  <div class="flex flex-wrap items-center justify-between gap-3">
                    <div class="flex items-center gap-3">
                      <mat-checkbox
                        [checked]="isSelected(table)"
                        (change)="toggleTable(table, $event.checked)"
                      >
                        <span class="font-medium text-slate-900">{{ table.name }}</span>
                      </mat-checkbox>
                      <span class="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                        {{ table.schema }}
                      </span>
                      <span class="text-xs text-slate-500">
                        {{ table.columns.length }} columns
                      </span>
                      @if (table.primaryKeys.length > 0) {
                        <span class="text-xs text-sky-700">
                          PK: {{ table.primaryKeys.join(', ') }}
                        </span>
                      }
                      @if (table.foreignKeys.length > 0) {
                        <span class="text-xs text-amber-700">
                          {{ table.foreignKeys.length }} FK
                        </span>
                      }
                    </div>
                    <button mat-button type="button" (click)="toggleExpanded(table)">
                      {{ isExpanded(table) ? 'Hide columns' : 'Show columns' }}
                    </button>
                  </div>

                  @if (isExpanded(table)) {
                    <div
                      class="mt-3 ml-9 overflow-x-auto rounded-lg border border-slate-200 bg-white"
                    >
                      <table class="w-full text-left text-xs">
                        <thead class="bg-slate-50 text-slate-500">
                          <tr>
                            <th class="px-3 py-1.5">Column</th>
                            <th class="px-3 py-1.5">Type</th>
                            <th class="px-3 py-1.5">Nullable</th>
                            <th class="px-3 py-1.5">Key</th>
                          </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                          @for (col of table.columns; track col.name) {
                            <tr>
                              <td class="px-3 py-1.5 font-mono text-slate-800">{{ col.name }}</td>
                              <td class="px-3 py-1.5 font-mono text-slate-600">
                                {{ col.dataType }}
                              </td>
                              <td class="px-3 py-1.5 text-slate-600">
                                {{ col.nullable ? 'YES' : 'NO' }}
                              </td>
                              <td class="px-3 py-1.5 font-medium text-sky-700">
                                {{ col.isPrimaryKey ? 'PK' : '' }}
                              </td>
                            </tr>
                          }
                        </tbody>
                      </table>
                    </div>
                  }
                </div>
              }
            }
          </div>

          <div class="mt-6 flex flex-wrap items-center justify-between gap-3">
            <button mat-stroked-button type="button" (click)="activeStep.set('source')">
              Back to Source
            </button>
            <button
              mat-flat-button
              color="primary"
              type="button"
              [disabled]="selectedTableKeys().length === 0"
              (click)="continueToTarget()"
            >
              Continue with {{ selectedTableKeys().length }} selected
              {{ selectedTableKeys().length === 1 ? 'table' : 'tables' }}
            </button>
          </div>
        </mat-card>
      }

      <!-- STEP 3: CONFIGURE TARGET DATABASE -->
      @if (activeStep() === 'target') {
        <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
          <div class="mb-5">
            <h3 class="text-base font-semibold text-slate-900">
              Step 3 · Configure Target Database
            </h3>
            <p class="mt-0.5 text-xs text-slate-500">
              Your {{ selectedTableKeys().length }} selected source tables are preserved. Choose
              your target database type, enter connection details, and test through your assigned
              agent.
            </p>
          </div>

          <form [formGroup]="targetForm" (ngSubmit)="onTestTarget()" class="space-y-4">
            <div class="grid gap-4 md:grid-cols-2">
              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Connection Name</mat-label>
                <input
                  matInput
                  formControlName="name"
                  placeholder="e.g. Target PostgreSQL"
                  autocomplete="off"
                />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Target Database Type</mat-label>
                <mat-select
                  formControlName="databaseType"
                  (selectionChange)="onTargetTypeChange($event.value)"
                >
                  <mat-option value="postgresql">PostgreSQL</mat-option>
                  <mat-option value="mysql">MySQL</mat-option>
                  <mat-option value="oracle">Oracle</mat-option>
                </mat-select>
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Project ID</mat-label>
                <input matInput formControlName="projectId" autocomplete="off" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Assigned Agent ID</mat-label>
                <input matInput formControlName="agentId" autocomplete="off" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Host</mat-label>
                <input matInput formControlName="host" placeholder="localhost" autocomplete="off" />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Port</mat-label>
                <input matInput type="number" formControlName="port" min="1" max="65535" />
              </mat-form-field>

              @if (targetForm.controls.databaseType.value === 'oracle') {
                <mat-form-field appearance="outline" class="w-full">
                  <mat-label>Identifier Type</mat-label>
                  <mat-select formControlName="connectBy">
                    <mat-option value="SERVICE_NAME"
                      >Service Name (e.g. FREEPDB1 / XEPDB1)</mat-option
                    >
                    <mat-option value="SID">SID (e.g. XE / ORCL)</mat-option>
                  </mat-select>
                </mat-form-field>

                <mat-form-field appearance="outline" class="w-full">
                  <mat-label>Service Name / SID</mat-label>
                  <input
                    matInput
                    formControlName="identifier"
                    placeholder="FREEPDB1"
                    autocomplete="off"
                  />
                </mat-form-field>
              } @else {
                <mat-form-field appearance="outline" class="w-full">
                  <mat-label>Database Name</mat-label>
                  <input
                    matInput
                    formControlName="databaseName"
                    [placeholder]="
                      targetForm.controls.databaseType.value === 'postgresql'
                        ? 'company_target_db'
                        : 'target_db'
                    "
                    autocomplete="off"
                  />
                </mat-form-field>
              }

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>
                  {{
                    targetForm.controls.databaseType.value === 'oracle'
                      ? 'SSL / TCPS Mode'
                      : 'SSL Mode'
                  }}
                </mat-label>
                <mat-select formControlName="sslMode">
                  <mat-option value="disable">Disable (local dev only)</mat-option>
                  <mat-option value="require">
                    {{
                      targetForm.controls.databaseType.value === 'oracle'
                        ? 'Require TCPS'
                        : 'Require TLS'
                    }}
                  </mat-option>
                  <mat-option value="verify-full">
                    {{
                      targetForm.controls.databaseType.value === 'oracle'
                        ? 'Verify Full TCPS'
                        : 'Verify Full'
                    }}
                  </mat-option>
                </mat-select>
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Username</mat-label>
                <input
                  matInput
                  formControlName="username"
                  [placeholder]="
                    targetForm.controls.databaseType.value === 'postgresql'
                      ? 'postgres'
                      : targetForm.controls.databaseType.value === 'mysql'
                        ? 'root'
                        : 'migration_user'
                  "
                  autocomplete="off"
                />
              </mat-form-field>

              <mat-form-field appearance="outline" class="w-full">
                <mat-label>Password</mat-label>
                <input
                  matInput
                  [type]="hideTargetPassword() ? 'password' : 'text'"
                  formControlName="password"
                  autocomplete="new-password"
                />
                <button
                  mat-button
                  matSuffix
                  type="button"
                  (click)="hideTargetPassword.set(!hideTargetPassword())"
                >
                  {{ hideTargetPassword() ? 'Show' : 'Hide' }}
                </button>
              </mat-form-field>
            </div>

            @if (targetErrorList().length > 0) {
              <div class="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                <p class="font-semibold">Please fix the following fields:</p>
                <ul class="mt-1 list-disc pl-5">
                  @for (err of targetErrorList(); track err) {
                    <li>{{ err }}</li>
                  }
                </ul>
              </div>
            }

            <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button mat-stroked-button type="button" (click)="activeStep.set('tables')">
                Back to Tables
              </button>
              <div class="flex items-center gap-3">
                <button
                  mat-stroked-button
                  color="primary"
                  type="submit"
                  [disabled]="testingTarget()"
                >
                  {{ testingTarget() ? 'Testing target...' : 'Test Target Connection' }}
                </button>
                <button mat-flat-button color="primary" type="button" (click)="continueToReview()">
                  Continue to Review
                </button>
              </div>
            </div>
          </form>
        </mat-card>
      }

      <!-- STEP 4: REVIEW MIGRATION SELECTION -->
      @if (activeStep() === 'review') {
        <div class="grid gap-6 md:grid-cols-2">
          <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
            <h3 class="text-sm font-semibold uppercase tracking-wide text-slate-500">
              Source Database
            </h3>
            @if (sourceSummary(); as src) {
              <dl class="mt-3 space-y-2 text-sm">
                <div class="flex justify-between">
                  <dt class="text-slate-500">Name</dt>
                  <dd class="font-medium text-slate-900">{{ src.name }}</dd>
                </div>
                <div class="flex justify-between">
                  <dt class="text-slate-500">Type</dt>
                  <dd class="uppercase text-slate-900">{{ src.databaseType }}</dd>
                </div>
                <div class="flex justify-between">
                  <dt class="text-slate-500">Endpoint</dt>
                  <dd class="font-mono text-xs text-slate-800">
                    {{ src.host }}:{{ src.port }}/{{ src.databaseName }}
                  </dd>
                </div>
                <div class="flex justify-between">
                  <dt class="text-slate-500">Status</dt>
                  <dd class="font-medium text-emerald-700">
                    Connected{{ src.durationMs !== null ? ' (' + src.durationMs + ' ms)' : '' }}
                  </dd>
                </div>
              </dl>
            }
          </mat-card>

          <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
            <h3 class="text-sm font-semibold uppercase tracking-wide text-slate-500">
              Target Database
            </h3>
            @if (targetSummary(); as tgt) {
              <dl class="mt-3 space-y-2 text-sm">
                <div class="flex justify-between">
                  <dt class="text-slate-500">Name</dt>
                  <dd class="font-medium text-slate-900">{{ tgt.name }}</dd>
                </div>
                <div class="flex justify-between">
                  <dt class="text-slate-500">Type</dt>
                  <dd class="uppercase text-slate-900">{{ tgt.databaseType }}</dd>
                </div>
                <div class="flex justify-between">
                  <dt class="text-slate-500">Endpoint</dt>
                  <dd class="font-mono text-xs text-slate-800">
                    @if (tgt.databaseType === 'oracle') {
                      {{ tgt.host }}:{{ tgt.port }} ({{ tgt.connectBy }}: {{ tgt.identifier }})
                    } @else {
                      {{ tgt.host }}:{{ tgt.port }}/{{ tgt.databaseName }}
                    }
                  </dd>
                </div>
                <div class="flex justify-between">
                  <dt class="text-slate-500">User</dt>
                  <dd class="font-mono text-xs text-slate-800">{{ tgt.username }}</dd>
                </div>
                <div class="flex justify-between">
                  <dt class="text-slate-500">Test Status</dt>
                  <dd
                    class="font-medium"
                    [class]="tgt.tested ? 'text-emerald-700' : 'text-amber-700'"
                  >
                    {{ tgt.tested ? 'Connected' : 'Not yet verified' }}
                  </dd>
                </div>
              </dl>
            } @else {
              <p class="mt-3 text-sm text-amber-700">
                Target database details have not been verified yet.
              </p>
            }
          </mat-card>
        </div>

        @if (dependencyWarnings().length > 0) {
          <div class="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p class="font-semibold">Foreign-key dependency warnings</p>
            <p class="mt-0.5 text-xs">
              Some selected tables reference tables that are not currently selected:
            </p>
            <ul class="mt-2 list-disc space-y-1 pl-5 text-xs">
              @for (w of dependencyWarnings(); track w.constraintName + w.tableKey) {
                <li>
                  <span class="font-mono">{{ w.tableKey }}</span> references unselected table
                  <span class="font-mono">{{ w.referencedKey }}</span> ({{ w.constraintName }})
                </li>
              }
            </ul>
          </div>
        }

        <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
          <div class="flex items-center justify-between">
            <h3 class="text-base font-semibold text-slate-900">
              Selected Tables ({{ selectedTableObjects().length }})
            </h3>
            <span
              class="rounded-full px-3 py-1 text-xs font-medium"
              [class]="
                planPreview()?.status === 'APPROVED'
                  ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 ring-inset'
                  : 'bg-slate-100 text-slate-700'
              "
            >
              Plan Status: {{ planPreview()?.status ?? 'DRAFT' }}
            </span>
          </div>

          <div class="mt-4 flex flex-wrap gap-2">
            @for (table of selectedTableObjects(); track tableKey(table)) {
              <span
                class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-800"
              >
                {{ table.schema }}.{{ table.name }}
              </span>
            }
          </div>

          <p class="mt-4 text-xs text-slate-500">
            Phase 3 generates a deterministic, read-only mapping and DDL preview. No DDL is executed
            and no customer rows are transferred.
          </p>

          <div class="mt-6 flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-3">
              <button mat-stroked-button type="button" (click)="activeStep.set('target')">
                Back to Target
              </button>
              <button mat-stroked-button type="button" (click)="activeStep.set('tables')">
                Edit Table Selection
              </button>
            </div>
            <button
              mat-flat-button
              color="primary"
              type="button"
              [disabled]="
                generatingPreview() || !sourceSummary() || selectedTableObjects().length === 0
              "
              (click)="onGeneratePreview()"
            >
              {{ generatingPreview() ? 'Generating preview...' : 'Generate Schema & DDL Preview' }}
            </button>
          </div>
        </mat-card>

        @if (planPreview(); as plan) {
          <mat-card
            appearance="outlined"
            class="rounded-xl! border-slate-200! bg-white! p-6 space-y-6"
          >
            <div class="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 class="text-base font-semibold text-slate-900">
                  Phase 3 · Schema Conversion & Read-Only DDL Preview (v{{ plan.planVersion }})
                </h3>
                <p class="mt-1 font-mono text-[11px] text-slate-500">
                  IR v{{ plan.irVersion }} · Rules v{{ plan.ruleSetVersion }} · Fingerprint:
                  {{ plan.planFingerprint.slice(0, 16) }}…
                </p>
              </div>
              <span
                class="rounded-full px-3 py-1 text-xs font-medium"
                [class]="
                  plan.status === 'APPROVED' || plan.approvalAllowed
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 ring-inset'
                    : 'bg-rose-50 text-rose-700 ring-1 ring-rose-200 ring-inset'
                "
              >
                @if (plan.status === 'APPROVED') {
                  APPROVED
                } @else if (plan.approvalAllowed) {
                  Ready for approval (0 blockers)
                } @else {
                  {{ plan.summary.blockerWarnings }} blocker(s) — approval blocked
                }
              </span>
            </div>

            <div class="grid gap-3 text-center sm:grid-cols-4">
              <div class="rounded-lg bg-slate-50 p-3">
                <p class="text-[11px] font-semibold uppercase text-slate-500">Tables</p>
                <p class="mt-1 text-lg font-semibold text-slate-900">{{ plan.summary.tables }}</p>
              </div>
              <div class="rounded-lg bg-slate-50 p-3">
                <p class="text-[11px] font-semibold uppercase text-slate-500">Columns</p>
                <p class="mt-1 text-lg font-semibold text-slate-900">{{ plan.summary.columns }}</p>
              </div>
              <div class="rounded-lg bg-amber-50 p-3">
                <p class="text-[11px] font-semibold uppercase text-amber-700">Review / Lossy</p>
                <p class="mt-1 text-lg font-semibold text-amber-900">
                  {{ plan.summary.reviewWarnings }} / {{ plan.summary.lossyWarnings }}
                </p>
              </div>
              <div class="rounded-lg bg-rose-50 p-3">
                <p class="text-[11px] font-semibold uppercase text-rose-700">Blockers</p>
                <p class="mt-1 text-lg font-semibold text-rose-900">
                  {{ plan.summary.blockerWarnings }}
                </p>
              </div>
            </div>

            <div>
              <h4 class="text-sm font-semibold text-slate-900">Dependency Creation Order</h4>
              <div class="mt-2 flex flex-wrap items-center gap-2">
                @for (tableId of plan.dependencies.orderedTableIds; track tableId; let i = $index) {
                  <span
                    class="rounded-md bg-sky-50 px-2.5 py-1 font-mono text-xs text-sky-900 ring-1 ring-sky-200 ring-inset"
                  >
                    {{ i + 1 }}. {{ tableId }}
                  </span>
                }
              </div>
            </div>

            @if (plan.warnings.length > 0) {
              <div>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h4 class="text-sm font-semibold text-slate-900">
                    Warnings ({{ filteredWarnings().length }})
                  </h4>
                  <div class="flex flex-wrap gap-1">
                    @for (sev of warningFilters; track sev) {
                      <button
                        type="button"
                        (click)="warningFilter.set(sev)"
                        class="rounded-md px-2.5 py-1 text-xs font-medium"
                        [class]="
                          warningFilter() === sev
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        "
                      >
                        {{ sev }}
                      </button>
                    }
                  </div>
                </div>
                <div class="mt-2 space-y-2">
                  @for (w of filteredWarnings(); track w.code + w.objectId) {
                    <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                      <div class="flex items-center gap-2">
                        <span
                          class="rounded px-1.5 py-0.5 font-semibold"
                          [class]="
                            w.severity === 'BLOCKER'
                              ? 'bg-rose-100 text-rose-800'
                              : w.severity === 'LOSSY'
                                ? 'bg-orange-100 text-orange-800'
                                : w.severity === 'REVIEW'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-200 text-slate-700'
                          "
                        >
                          {{ w.severity }}
                        </span>
                        <span class="font-mono font-medium text-slate-800">{{ w.objectId }}</span>
                        <span class="text-slate-500">({{ w.code }})</span>
                      </div>
                      <p class="mt-1 text-slate-800">{{ w.message }}</p>
                      <p class="mt-0.5 text-slate-600"><strong>Impact:</strong> {{ w.impact }}</p>
                      <p class="mt-0.5 text-slate-600">
                        <strong>Resolution:</strong> {{ w.resolution }}
                      </p>
                    </div>
                  }
                </div>
              </div>
            }

            <div>
              <h4 class="text-sm font-semibold text-slate-900">Type Mapping Review</h4>
              <div class="mt-2 max-h-72 overflow-auto rounded-lg border border-slate-200">
                <table class="w-full text-left text-xs">
                  <thead class="sticky top-0 bg-slate-50 text-slate-500">
                    <tr>
                      <th class="px-3 py-2">Table</th>
                      <th class="px-3 py-2">Column</th>
                      <th class="px-3 py-2">Source Type</th>
                      <th class="px-3 py-2">Target Type</th>
                      <th class="px-3 py-2">Risk</th>
                      <th class="px-3 py-2">Rule</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100">
                    @for (m of plan.mappings; track m.tableId + '.' + m.columnName) {
                      <tr>
                        <td class="px-3 py-1.5 font-mono text-slate-600">{{ m.tableId }}</td>
                        <td class="px-3 py-1.5 font-mono text-slate-900">{{ m.columnName }}</td>
                        <td class="px-3 py-1.5 font-mono text-slate-600">{{ m.rawSourceType }}</td>
                        <td class="px-3 py-1.5 font-mono font-medium text-sky-800">
                          {{ m.targetType ?? 'UNSUPPORTED' }}
                        </td>
                        <td class="px-3 py-1.5 font-medium">{{ m.risk }}</td>
                        <td class="px-3 py-1.5 font-mono text-[11px] text-slate-500">
                          {{ m.ruleId }}
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h4 class="text-sm font-semibold text-slate-900">
                Read-Only DDL Preview ({{ plan.targetDialect.toUpperCase() }})
              </h4>
              <p class="mt-0.5 text-xs text-slate-500">
                Preview only — no DDL execution button is enabled in Phase 3.
              </p>
              <div class="mt-2 space-y-3">
                @for (stmt of plan.ddlStatements; track stmt.stage + stmt.tableId + stmt.sql) {
                  <div class="overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
                    <div
                      class="flex items-center justify-between border-b border-slate-800 px-3 py-1.5 text-[11px] text-slate-400"
                    >
                      <span>{{ stmt.stage }}</span>
                      <span class="font-mono">{{ stmt.tableId }}</span>
                    </div>
                    <pre class="overflow-x-auto p-3 font-mono text-xs text-slate-100">{{
                      stmt.sql
                    }}</pre>
                  </div>
                }
              </div>
            </div>

            <!-- Plan Approval Section (DRAFT -> APPROVED only; no execution) -->
            <div class="rounded-xl border border-slate-200 bg-slate-50 p-5">
              @if (plan.status === 'APPROVED') {
                <div class="space-y-1 text-sm text-emerald-900">
                  <p class="font-semibold">Migration Plan Approved (v{{ plan.planVersion }})</p>
                  <p class="text-xs text-emerald-800">
                    Approved by <span class="font-mono">{{ plan.approvedBy }}</span> at
                    <span class="font-mono">{{ plan.approvedAt }}</span>
                  </p>
                  <p class="break-all font-mono text-[11px] text-emerald-700">
                    Fingerprint: {{ plan.planFingerprint }}
                  </p>
                  <p class="pt-1 text-xs text-slate-600">
                    Plan is approved. Start Phase 4 execution explicitly below when ready.
                  </p>
                </div>

                @if (
                  sourceSummary()?.databaseType !== 'oracle' &&
                  targetSummary()?.databaseType === 'postgresql'
                ) {
                  <div class="mt-4 space-y-4 rounded-lg border border-amber-200 bg-white p-4">
                    <div>
                      <h5 class="text-sm font-semibold text-slate-900">
                        Phase 4 · Execute Approved Migration (PostgreSQL Target)
                      </h5>
                      <p class="mt-0.5 text-xs text-amber-800">
                        Warning: Starting execution creates tables and inserts rows in your target
                        database. Failure or cancellation may leave partially committed work.
                      </p>
                    </div>

                    @if (!executionState()) {
                      <div class="grid gap-3 md:grid-cols-3">
                        <mat-form-field appearance="outline" class="w-full">
                          <mat-label>Source Password (transient)</mat-label>
                          <input
                            matInput
                            type="password"
                            [value]="execSourcePassword()"
                            (input)="execSourcePassword.set($any($event.target).value)"
                            autocomplete="new-password"
                          />
                        </mat-form-field>

                        <mat-form-field appearance="outline" class="w-full">
                          <mat-label>Target Password (transient)</mat-label>
                          <input
                            matInput
                            type="password"
                            [value]="execTargetPassword()"
                            (input)="execTargetPassword.set($any($event.target).value)"
                            autocomplete="new-password"
                          />
                        </mat-form-field>

                        <mat-form-field appearance="outline" class="w-full">
                          <mat-label>Batch Size</mat-label>
                          <input
                            matInput
                            type="number"
                            min="10"
                            max="5000"
                            [value]="execBatchSize()"
                            (input)="execBatchSize.set(+$any($event.target).value || 500)"
                          />
                        </mat-form-field>
                      </div>

                      <mat-checkbox
                        [checked]="confirmTargetWrites()"
                        (change)="confirmTargetWrites.set($event.checked)"
                      >
                        <span class="text-xs text-slate-700">
                          I confirm that executing Plan v{{ plan.planVersion }} will create objects
                          and insert rows into the target PostgreSQL database.
                        </span>
                      </mat-checkbox>

                      <div class="flex justify-end">
                        <button
                          mat-flat-button
                          color="primary"
                          type="button"
                          [disabled]="!canStartExecution()"
                          (click)="onStartMigration()"
                        >
                          {{ startingExecution() ? 'Starting...' : 'Start Migration' }}
                        </button>
                      </div>
                    } @else if (executionState(); as exec) {
                      <div class="space-y-4">
                        <div class="flex flex-wrap items-center justify-between gap-3">
                          <div class="flex items-center gap-2">
                            <span
                              class="rounded-full px-3 py-1 text-xs font-semibold"
                              [class]="executionBadgeClass(exec.state)"
                            >
                              {{ exec.state }}
                            </span>
                            <span class="font-mono text-[11px] text-slate-500">
                              exec: {{ exec.executionId.slice(0, 8) }}…
                            </span>
                          </div>
                          @if (isExecutionRunning(exec.state)) {
                            <div class="flex items-center gap-2">
                              @if (exec.state === 'PAUSED' || exec.state === 'PAUSING') {
                                <button
                                  mat-stroked-button
                                  color="primary"
                                  type="button"
                                  (click)="onResumeMigration()"
                                >
                                  Resume
                                </button>
                              } @else {
                                <button
                                  mat-stroked-button
                                  type="button"
                                  (click)="onPauseMigration()"
                                >
                                  Pause
                                </button>
                              }
                              <button
                                mat-stroked-button
                                color="warn"
                                type="button"
                                (click)="onCancelMigration()"
                              >
                                Cancel Safely
                              </button>
                            </div>
                          }
                        </div>

                        @if (exec.errorMessage) {
                          <div
                            class="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
                          >
                            {{ exec.errorMessage }}
                          </div>
                        }

                        <div class="overflow-x-auto rounded-lg border border-slate-200">
                          <table class="w-full text-left text-xs">
                            <thead class="bg-slate-50 text-slate-500">
                              <tr>
                                <th class="px-3 py-2">Table</th>
                                <th class="px-3 py-2">Status</th>
                                <th class="px-3 py-2">Rows Inserted</th>
                                <th class="px-3 py-2">Source Rows</th>
                              </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100">
                              @for (t of exec.tables; track t.tableId) {
                                <tr>
                                  <td class="px-3 py-2 font-mono text-slate-800">
                                    {{ t.tableId }}
                                  </td>
                                  <td class="px-3 py-2 font-medium">{{ t.status }}</td>
                                  <td class="px-3 py-2 font-mono">{{ t.rowsInserted }}</td>
                                  <td class="px-3 py-2 font-mono">{{ t.rowsSource }}</td>
                                </tr>
                              }
                            </tbody>
                          </table>
                        </div>

                        @if (exec.validationResults.length > 0) {
                          <div>
                            <h6 class="text-xs font-semibold uppercase text-slate-600">
                              Row-Count Validation Report
                            </h6>
                            <div class="mt-2 overflow-x-auto rounded-lg border border-slate-200">
                              <table class="w-full text-left text-xs">
                                <thead class="bg-slate-50 text-slate-500">
                                  <tr>
                                    <th class="px-3 py-1.5">Table</th>
                                    <th class="px-3 py-1.5">Source Count</th>
                                    <th class="px-3 py-1.5">Target Count</th>
                                    <th class="px-3 py-1.5">Result</th>
                                  </tr>
                                </thead>
                                <tbody class="divide-y divide-slate-100">
                                  @for (v of exec.validationResults; track v.tableId) {
                                    <tr>
                                      <td class="px-3 py-1.5 font-mono">{{ v.tableId }}</td>
                                      <td class="px-3 py-1.5 font-mono">{{ v.sourceCount }}</td>
                                      <td class="px-3 py-1.5 font-mono">{{ v.targetCount }}</td>
                                      <td
                                        class="px-3 py-1.5 font-semibold"
                                        [class]="
                                          v.status === 'PASSED'
                                            ? 'text-emerald-700'
                                            : 'text-rose-700'
                                        "
                                      >
                                        {{ v.status }}
                                      </td>
                                    </tr>
                                  }
                                </tbody>
                              </table>
                            </div>
                          </div>
                        }
                      </div>
                    }
                  </div>
                }
              } @else {
                <div class="space-y-4">
                  <h4 class="text-sm font-semibold text-slate-900">Approve Migration Plan</h4>
                  @if (plan.summary.reviewWarnings > 0 || plan.summary.lossyWarnings > 0) {
                    <mat-checkbox
                      [checked]="acknowledgeWarnings()"
                      (change)="acknowledgeWarnings.set($event.checked)"
                    >
                      <span class="text-xs text-slate-700">
                        I have reviewed the listed REVIEW and LOSSY warnings and accept the proposed
                        mappings for this plan version.
                      </span>
                    </mat-checkbox>
                  }

                  @if (showApproveConfirm()) {
                    <div class="space-y-3 rounded-lg border border-sky-200 bg-white p-4 text-xs">
                      <p class="font-semibold text-slate-900">
                        Confirm approval for Plan v{{ plan.planVersion }}
                      </p>
                      <div class="space-y-1">
                        <p class="text-slate-600">Full SHA-256 fingerprint:</p>
                        <div class="flex flex-wrap items-center gap-2">
                          <code
                            class="break-all rounded bg-slate-100 px-2 py-1 font-mono text-[11px] text-slate-800"
                          >
                            {{ plan.planFingerprint }}
                          </code>
                          <button
                            mat-stroked-button
                            type="button"
                            (click)="copyFingerprint(plan.planFingerprint)"
                          >
                            {{ copiedFingerprint() ? 'Copied' : 'Copy' }}
                          </button>
                        </div>
                      </div>
                      <div class="flex items-center justify-end gap-2 pt-2">
                        <button
                          mat-stroked-button
                          type="button"
                          [disabled]="approvingPlan()"
                          (click)="showApproveConfirm.set(false)"
                        >
                          Cancel
                        </button>
                        <button
                          mat-flat-button
                          color="primary"
                          type="button"
                          [disabled]="approvingPlan()"
                          (click)="onConfirmApprove()"
                        >
                          {{ approvingPlan() ? 'Approving...' : 'Confirm Approval' }}
                        </button>
                      </div>
                    </div>
                  } @else {
                    <div class="flex justify-end">
                      <button
                        mat-flat-button
                        color="primary"
                        type="button"
                        [disabled]="!canOpenApproveDialog()"
                        (click)="showApproveConfirm.set(true)"
                      >
                        Approve Plan
                      </button>
                    </div>
                  }
                </div>
              }
            </div>
          </mat-card>
        }
      }
    </div>
  `,
})
export class ConnectionsComponent implements OnInit {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly api = inject(ConnectionsApiService);

  protected readonly steps: readonly { id: WizardStep; label: string; subtitle: string }[] = [
    { id: 'source', label: 'Source', subtitle: 'MySQL / PostgreSQL' },
    { id: 'tables', label: 'Select Tables', subtitle: 'Schema discovery' },
    { id: 'target', label: 'Target DB', subtitle: 'Choose engine' },
    { id: 'review', label: 'Review Draft', subtitle: 'Summary & FKs' },
  ];

  protected readonly activeStep = signal<WizardStep>('source');
  protected readonly hideSourcePassword = signal(true);
  protected readonly hideTargetPassword = signal(true);
  protected readonly testingSource = signal(false);
  protected readonly discovering = signal(false);
  protected readonly testingTarget = signal(false);
  protected readonly generatingPreview = signal(false);
  protected readonly approvingPlan = signal(false);
  protected readonly acknowledgeWarnings = signal(false);
  protected readonly showApproveConfirm = signal(false);
  protected readonly copiedFingerprint = signal(false);
  protected readonly planPreview = signal<SchemaPlanPreviewDto | null>(null);
  protected readonly confirmTargetWrites = signal(false);
  protected readonly execSourcePassword = signal('');
  protected readonly execTargetPassword = signal('');
  protected readonly execBatchSize = signal(500);
  protected readonly startingExecution = signal(false);
  protected readonly executionState = signal<MigrationExecutionDto | null>(null);
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  protected readonly warningFilters: readonly ('ALL' | PreviewWarningSeverity)[] = [
    'ALL',
    'BLOCKER',
    'LOSSY',
    'REVIEW',
    'INFO',
  ];
  protected readonly warningFilter = signal<'ALL' | PreviewWarningSeverity>('ALL');

  protected readonly sourceSummary = signal<NonSecretSourceSummary | null>(null);
  protected readonly targetSummary = signal<NonSecretTargetSummary | null>(null);
  protected readonly discoveredTables = signal<readonly DiscoveredTableSummary[]>([]);
  protected readonly selectedTableKeys = signal<readonly string[]>([]);
  protected readonly expandedKeys = signal<readonly string[]>([]);
  protected readonly tableSearch = signal('');

  protected readonly sourceErrors = signal<Record<string, string>>({});
  protected readonly targetErrors = signal<Record<string, string>>({});
  protected readonly feedbackMessage = signal<string | null>(null);
  protected readonly feedbackTone = signal<'success' | 'warning' | 'error'>('success');

  protected readonly sourceForm = this.fb.group({
    name: this.fb.control('Local MySQL', [Validators.required]),
    databaseType: this.fb.control<DatabaseType>('mysql', [Validators.required]),
    projectId: this.fb.control('local-project', [Validators.required]),
    agentId: this.fb.control('local-agent', [Validators.required]),
    host: this.fb.control('localhost', [Validators.required]),
    port: this.fb.control(DEFAULT_DATABASE_PORTS.mysql, [Validators.required]),
    databaseName: this.fb.control('', [Validators.required]),
    username: this.fb.control('root', [Validators.required]),
    password: this.fb.control('', [Validators.required]),
    sslMode: this.fb.control<ConnectionSslMode>('disable', [Validators.required]),
  });

  protected readonly targetForm = this.fb.group({
    name: this.fb.control('Target PostgreSQL', [Validators.required]),
    databaseType: this.fb.control<DatabaseType>('postgresql', [Validators.required]),
    projectId: this.fb.control('local-project', [Validators.required]),
    agentId: this.fb.control('local-agent', [Validators.required]),
    host: this.fb.control('localhost', [Validators.required]),
    port: this.fb.control(DEFAULT_DATABASE_PORTS.postgresql, [Validators.required]),
    databaseName: this.fb.control('', [Validators.required]),
    connectBy: this.fb.control<OracleConnectBy>('SERVICE_NAME', [Validators.required]),
    identifier: this.fb.control('FREEPDB1', [Validators.required]),
    username: this.fb.control('postgres', [Validators.required]),
    password: this.fb.control('', [Validators.required]),
    sslMode: this.fb.control<ConnectionSslMode>('disable', [Validators.required]),
  });

  protected readonly filteredTables = computed(() => {
    const query = this.tableSearch().trim().toLowerCase();
    if (!query) {
      return this.discoveredTables();
    }
    return this.discoveredTables().filter(
      (t) =>
        t.name.toLowerCase().includes(query) ||
        t.schema.toLowerCase().includes(query) ||
        t.columns.some((c) => c.name.toLowerCase().includes(query)),
    );
  });

  protected readonly selectedTableObjects = computed(() => {
    const selectedSet = new Set(this.selectedTableKeys());
    return this.discoveredTables().filter((t) => selectedSet.has(this.tableKey(t)));
  });

  protected readonly dependencyWarnings = computed<DependencyWarning[]>(() => {
    const selectedSet = new Set(this.selectedTableKeys());
    const warnings: DependencyWarning[] = [];
    for (const table of this.selectedTableObjects()) {
      for (const fk of table.foreignKeys) {
        const referencedKey = `${fk.referencedSchema}.${fk.referencedTable}`;
        if (!selectedSet.has(referencedKey)) {
          warnings.push({
            tableKey: this.tableKey(table),
            constraintName: fk.name,
            referencedKey,
          });
        }
      }
    }
    return warnings;
  });

  protected readonly filteredWarnings = computed(() => {
    const plan = this.planPreview();
    if (!plan) return [];
    const filter = this.warningFilter();
    if (filter === 'ALL') return plan.warnings;
    return plan.warnings.filter((w) => w.severity === filter);
  });

  protected readonly canOpenApproveDialog = computed(() => {
    const plan = this.planPreview();
    if (!plan || plan.status !== 'DRAFT' || !plan.approvalAllowed || this.approvingPlan()) {
      return false;
    }
    const needsAck = plan.summary.reviewWarnings > 0 || plan.summary.lossyWarnings > 0;
    return !needsAck || this.acknowledgeWarnings();
  });

  protected readonly canStartExecution = computed(() => {
    const plan = this.planPreview();
    return (
      !!plan &&
      plan.status === 'APPROVED' &&
      this.confirmTargetWrites() &&
      this.execSourcePassword().length > 0 &&
      this.execTargetPassword().length > 0 &&
      !this.startingExecution()
    );
  });

  ngOnInit(): void {
    this.restoreDraft();
  }

  protected sourceErrorList(): string[] {
    return Object.values(this.sourceErrors());
  }

  protected targetErrorList(): string[] {
    return Object.values(this.targetErrors());
  }

  protected tableKey(table: DiscoveredTableSummary): string {
    return `${table.schema}.${table.name}`;
  }

  protected isSelected(table: DiscoveredTableSummary): boolean {
    return this.selectedTableKeys().includes(this.tableKey(table));
  }

  protected isExpanded(table: DiscoveredTableSummary): boolean {
    return this.expandedKeys().includes(this.tableKey(table));
  }

  protected canNavigateTo(step: WizardStep): boolean {
    if (step === 'source') return true;
    if (step === 'tables') return this.discoveredTables().length > 0;
    if (step === 'target') return this.selectedTableKeys().length > 0;
    return this.selectedTableKeys().length > 0;
  }

  protected goToStep(step: WizardStep): void {
    if (this.canNavigateTo(step)) {
      this.activeStep.set(step);
      this.persistDraft();
    }
  }

  protected onSourceTypeChange(dbType: DatabaseType): void {
    this.sourceForm.controls.port.setValue(DEFAULT_DATABASE_PORTS[dbType]);
  }

  protected onTargetTypeChange(dbType: DatabaseType): void {
    this.targetForm.controls.port.setValue(DEFAULT_DATABASE_PORTS[dbType]);
    this.targetErrors.set({});
    if (dbType === 'postgresql') {
      this.targetForm.controls.name.setValue('Target PostgreSQL');
      this.targetForm.controls.username.setValue('postgres');
    } else if (dbType === 'mysql') {
      this.targetForm.controls.name.setValue('Target MySQL');
      this.targetForm.controls.username.setValue('root');
    } else {
      this.targetForm.controls.name.setValue('Target Oracle');
      this.targetForm.controls.username.setValue('');
    }
  }

  protected onSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.tableSearch.set(input.value);
  }

  protected toggleTable(table: DiscoveredTableSummary, checked: boolean): void {
    const key = this.tableKey(table);
    this.selectedTableKeys.update((keys) => {
      const next = new Set(keys);
      if (checked) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return Array.from(next);
    });
    this.persistDraft();
  }

  protected selectAllFiltered(): void {
    const next = new Set(this.selectedTableKeys());
    for (const t of this.filteredTables()) {
      next.add(this.tableKey(t));
    }
    this.selectedTableKeys.set(Array.from(next));
    this.persistDraft();
  }

  protected clearSelection(): void {
    this.selectedTableKeys.set([]);
    this.persistDraft();
  }

  protected toggleExpanded(table: DiscoveredTableSummary): void {
    const key = this.tableKey(table);
    this.expandedKeys.update((keys) =>
      keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key],
    );
  }

  protected onTestAndDiscover(): void {
    this.feedbackMessage.set(null);
    const raw = this.sourceForm.getRawValue();
    const candidate = {
      name: raw.name,
      projectId: raw.projectId,
      databaseType: raw.databaseType,
      role: 'SOURCE' as ConnectionRole,
      agentId: raw.agentId,
      config: {
        host: raw.host,
        port: Number(raw.port),
        databaseName: raw.databaseName,
        username: raw.username,
        sslMode: raw.sslMode,
      },
      secret: { password: raw.password },
    };

    const validation = validateCreateConnectionRequest(candidate);
    if (!validation.ok) {
      this.sourceErrors.set(validation.errors);
      return;
    }

    this.sourceErrors.set({});
    this.testingSource.set(true);

    this.api.testDraftConnection(validation.value).subscribe({
      next: (testRes) => {
        this.testingSource.set(false);
        this.sourceSummary.set({
          name: validation.value.name,
          databaseType: validation.value.databaseType,
          host: validation.value.config.host,
          port: validation.value.config.port,
          databaseName: validation.value.config.databaseName,
          username: validation.value.config.username,
          sslMode: validation.value.config.sslMode,
          projectId: validation.value.projectId,
          agentId: validation.value.agentId,
          testedAt: testRes.testedAt,
          durationMs: testRes.durationMs,
        });
        this.setFeedback(
          `Connected! (${testRes.durationMs ?? 0} ms) — discovering available tables...`,
          'success',
        );
        this.runDiscovery(validation.value);
      },
      error: (err: unknown) => {
        this.testingSource.set(false);
        this.handleApiError(err, 'Source connection test failed.');
      },
    });
  }

  private runDiscovery(payload: CreateConnectionRequest): void {
    this.discovering.set(true);
    this.api.discoverSchema(payload).subscribe({
      next: (res) => {
        this.discovering.set(false);
        // Clear source password after test + discovery succeed.
        this.sourceForm.controls.password.reset('');
        this.discoveredTables.set(res.tables);
        this.selectedTableKeys.set([]);
        this.activeStep.set('tables');
        this.persistDraft();
        this.setFeedback(
          `Discovered ${res.tables.length} tables in ${res.durationMs} ms. Select the tables you want to migrate.`,
          'success',
        );
      },
      error: (err: unknown) => {
        this.discovering.set(false);
        this.handleApiError(err, 'Schema discovery failed.');
      },
    });
  }

  protected continueToTarget(): void {
    this.activeStep.set('target');
    this.persistDraft();
  }

  protected onTestTarget(): void {
    this.feedbackMessage.set(null);
    const raw = this.targetForm.getRawValue();
    const isOracle = raw.databaseType === 'oracle';
    const effectiveDbName = isOracle ? raw.identifier : raw.databaseName;

    const candidate = {
      name: raw.name,
      projectId: raw.projectId,
      databaseType: raw.databaseType,
      role: 'TARGET' as ConnectionRole,
      agentId: raw.agentId,
      config: {
        host: raw.host,
        port: Number(raw.port),
        databaseName: effectiveDbName,
        username: raw.username,
        sslMode: raw.sslMode,
        ...(isOracle
          ? {
              oracle: {
                connectBy: raw.connectBy,
                identifier: raw.identifier,
              },
            }
          : {}),
      },
      secret: { password: raw.password },
    };

    const validation = validateCreateConnectionRequest(candidate);
    if (!validation.ok) {
      this.targetErrors.set(validation.errors);
      return;
    }

    this.targetErrors.set({});
    this.testingTarget.set(true);
    this.api.testDraftConnection(validation.value).subscribe({
      next: (res) => {
        this.testingTarget.set(false);
        this.targetForm.controls.password.reset('');
        this.targetSummary.set({
          name: validation.value.name,
          databaseType: validation.value.databaseType,
          host: validation.value.config.host,
          port: validation.value.config.port,
          databaseName: validation.value.config.databaseName,
          ...(isOracle ? { connectBy: raw.connectBy, identifier: raw.identifier } : {}),
          username: validation.value.config.username,
          sslMode: validation.value.config.sslMode,
          projectId: validation.value.projectId,
          agentId: validation.value.agentId,
          tested: true,
          testedAt: res.testedAt,
          durationMs: res.durationMs,
        });
        this.persistDraft();
        this.setFeedback(
          `${res.message ?? 'Target connection established successfully!'} (${res.durationMs ?? 0} ms)`,
          'success',
        );
      },
      error: (err: unknown) => {
        this.testingTarget.set(false);
        this.targetSummary.set({
          name: validation.value.name,
          databaseType: validation.value.databaseType,
          host: validation.value.config.host,
          port: validation.value.config.port,
          databaseName: validation.value.config.databaseName,
          ...(isOracle ? { connectBy: raw.connectBy, identifier: raw.identifier } : {}),
          username: validation.value.config.username,
          sslMode: validation.value.config.sslMode,
          projectId: validation.value.projectId,
          agentId: validation.value.agentId,
          tested: false,
          testedAt: new Date().toISOString(),
          durationMs: null,
        });
        this.persistDraft();
        this.handleApiError(err, 'Target connection test failed.');
      },
    });
  }

  protected continueToReview(): void {
    const raw = this.targetForm.getRawValue();
    const isOracle = raw.databaseType === 'oracle';
    const effectiveDbName = isOracle ? raw.identifier.trim() : raw.databaseName.trim();
    if (!this.targetSummary() && effectiveDbName.length > 0 && raw.host.trim().length > 0) {
      this.targetSummary.set({
        name: raw.name.trim() || `Target ${raw.databaseType}`,
        databaseType: raw.databaseType,
        host: raw.host.trim(),
        port: Number(raw.port),
        databaseName: effectiveDbName,
        ...(isOracle ? { connectBy: raw.connectBy, identifier: raw.identifier.trim() } : {}),
        username: raw.username.trim(),
        sslMode: raw.sslMode,
        projectId: raw.projectId.trim(),
        agentId: raw.agentId.trim(),
        tested: false,
        testedAt: null,
        durationMs: null,
      });
    }
    this.activeStep.set('review');
    this.planPreview.set(null);
    this.persistDraft();
  }

  protected onGeneratePreview(): void {
    const src = this.sourceSummary();
    const tgt = this.targetSummary();
    const tables = this.selectedTableObjects();
    if (!src || tables.length === 0) {
      return;
    }

    const targetDialect = tgt?.databaseType ?? this.targetForm.controls.databaseType.value;
    this.generatingPreview.set(true);
    this.feedbackMessage.set(null);

    this.api
      .previewSchemaPlan({
        sourceDialect: src.databaseType,
        targetDialect,
        tables,
      })
      .subscribe({
        next: (plan) => {
          this.generatingPreview.set(false);
          this.planPreview.set(plan);
          this.acknowledgeWarnings.set(false);
          this.showApproveConfirm.set(false);
          this.copiedFingerprint.set(false);
          this.warningFilter.set('ALL');
          this.setFeedback(
            `Generated read-only ${plan.targetDialect.toUpperCase()} DDL preview (v${plan.planVersion}, fingerprint ${plan.planFingerprint.slice(0, 12)}…).`,
            plan.approvalAllowed ? 'success' : 'warning',
          );
        },
        error: (err: unknown) => {
          this.generatingPreview.set(false);
          this.handleApiError(err, 'Failed to generate schema conversion preview.');
        },
      });
  }

  protected copyFingerprint(fingerprint: string): void {
    navigator.clipboard?.writeText(fingerprint).then(() => {
      this.copiedFingerprint.set(true);
      setTimeout(() => this.copiedFingerprint.set(false), 2000);
    });
  }

  protected onConfirmApprove(): void {
    const plan = this.planPreview();
    if (!plan || plan.status !== 'DRAFT') {
      return;
    }

    this.approvingPlan.set(true);
    this.feedbackMessage.set(null);
    this.api
      .approveSchemaPlan({
        migrationId: plan.migrationId,
        planFingerprint: plan.planFingerprint,
        acknowledgeWarnings: this.acknowledgeWarnings(),
      })
      .subscribe({
        next: () => {
          // Never optimistically mark APPROVED — refetch authoritative plan from server.
          this.api.getSchemaPlan(plan.migrationId).subscribe({
            next: (authoritative) => {
              this.approvingPlan.set(false);
              this.showApproveConfirm.set(false);
              this.planPreview.set(authoritative);
              this.setFeedback(
                `Plan v${authoritative.planVersion} approved by ${authoritative.approvedBy}. Execution is separate (Phase 4).`,
                'success',
              );
            },
            error: (err: unknown) => {
              this.approvingPlan.set(false);
              this.showApproveConfirm.set(false);
              this.handleApiError(err, 'Plan was approved, but failed to refresh status.');
            },
          });
        },
        error: (err: unknown) => {
          this.approvingPlan.set(false);
          this.showApproveConfirm.set(false);
          this.handleApiError(err, 'Failed to approve migration plan.');
        },
      });
  }

  protected isExecutionRunning(state: MigrationExecutionDto['state']): boolean {
    return (
      state === 'PREFLIGHT' ||
      state === 'QUEUED' ||
      state === 'RUNNING_DDL' ||
      state === 'RUNNING_DATA' ||
      state === 'PAUSING' ||
      state === 'PAUSED' ||
      state === 'RESUMING' ||
      state === 'VALIDATING'
    );
  }

  protected executionBadgeClass(state: MigrationExecutionDto['state']): string {
    switch (state) {
      case 'COMPLETED':
        return 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 ring-inset';
      case 'COMPLETED_WITH_WARNINGS':
        return 'bg-amber-50 text-amber-800 ring-1 ring-amber-200 ring-inset';
      case 'FAILED':
        return 'bg-rose-50 text-rose-700 ring-1 ring-rose-200 ring-inset';
      case 'CANCELLED':
        return 'bg-slate-100 text-slate-700';
      default:
        return 'bg-sky-50 text-sky-700 ring-1 ring-sky-200 ring-inset';
    }
  }

  protected onStartMigration(): void {
    const plan = this.planPreview();
    const src = this.sourceSummary();
    const tgt = this.targetSummary();
    if (!plan || !src || !tgt || tgt.databaseType !== 'postgresql') {
      return;
    }
    const sourceDbType = src.databaseType === 'mysql' ? 'mysql' : 'postgresql';
    const srcPass = this.execSourcePassword();
    const tgtPass = this.execTargetPassword();
    // Clear transient passwords from signals immediately before sending.
    this.execSourcePassword.set('');
    this.execTargetPassword.set('');
    this.startingExecution.set(true);

    this.api
      .startMigration(plan.migrationId, {
        planFingerprint: plan.planFingerprint,
        confirmTargetWrites: this.confirmTargetWrites(),
        projectId: src.projectId,
        agentId: src.agentId,
        batchSize: this.execBatchSize(),
        source: {
          databaseType: sourceDbType,
          host: src.host,
          port: src.port,
          databaseName: src.databaseName,
          username: src.username,
          password: srcPass,
          sslMode: src.sslMode,
        },
        target: {
          databaseType: 'postgresql',
          host: tgt.host,
          port: tgt.port,
          databaseName: tgt.databaseName,
          username: tgt.username,
          password: tgtPass,
          sslMode: tgt.sslMode,
        },
      })
      .subscribe({
        next: (exec) => {
          this.startingExecution.set(false);
          this.executionState.set(exec);
          this.startPollingProgress(plan.migrationId);
        },
        error: (err: unknown) => {
          this.startingExecution.set(false);
          this.handleApiError(err, 'Failed to start migration.');
        },
      });
  }

  protected onPauseMigration(): void {
    const plan = this.planPreview();
    if (!plan) return;
    this.api.pauseMigration(plan.migrationId).subscribe({
      next: (exec) => this.executionState.set(exec),
      error: (err: unknown) => this.handleApiError(err, 'Failed to request pause.'),
    });
  }

  protected onResumeMigration(): void {
    const plan = this.planPreview();
    if (!plan) return;
    this.api.resumeMigration(plan.migrationId).subscribe({
      next: (exec) => this.executionState.set(exec),
      error: (err: unknown) => this.handleApiError(err, 'Failed to request resume.'),
    });
  }

  protected onCancelMigration(): void {
    const plan = this.planPreview();
    if (!plan) return;
    this.api.cancelMigration(plan.migrationId).subscribe({
      next: (exec) => this.executionState.set(exec),
      error: (err: unknown) => this.handleApiError(err, 'Failed to request cancellation.'),
    });
  }

  private startPollingProgress(migrationId: string): void {
    this.stopPollingProgress();
    this.pollTimer = setInterval(() => {
      this.api.getMigrationProgress(migrationId).subscribe({
        next: (exec) => {
          this.executionState.set(exec);
          if (!this.isExecutionRunning(exec.state)) {
            this.stopPollingProgress();
          }
        },
        error: () => this.stopPollingProgress(),
      });
    }, 1000);
  }

  private stopPollingProgress(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  protected resetDraft(): void {
    this.activeStep.set('source');
    this.sourceSummary.set(null);
    this.targetSummary.set(null);
    this.discoveredTables.set([]);
    this.selectedTableKeys.set([]);
    this.expandedKeys.set([]);
    this.tableSearch.set('');
    this.sourceErrors.set({});
    this.targetErrors.set({});
    this.stopPollingProgress();
    this.planPreview.set(null);
    this.executionState.set(null);
    this.confirmTargetWrites.set(false);
    this.execSourcePassword.set('');
    this.execTargetPassword.set('');
    this.feedbackMessage.set(null);
    this.sourceForm.controls.password.reset('');
    this.targetForm.controls.password.reset('');
    sessionStorage.removeItem(DRAFT_STORAGE_KEY);
  }

  private persistDraft(): void {
    const state: PersistedDraftState = {
      step: this.activeStep(),
      source: this.sourceSummary(),
      discoveredTables: this.discoveredTables(),
      selectedTableKeys: this.selectedTableKeys(),
      target: this.targetSummary(),
    };
    sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(state));
  }

  private restoreDraft(): void {
    const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as PersistedDraftState;
      this.sourceSummary.set(parsed.source ?? null);
      this.discoveredTables.set(
        Array.isArray(parsed.discoveredTables) ? parsed.discoveredTables : [],
      );
      this.selectedTableKeys.set(
        Array.isArray(parsed.selectedTableKeys) ? parsed.selectedTableKeys : [],
      );
      this.targetSummary.set(parsed.target ?? null);
      if (parsed.step && this.canNavigateTo(parsed.step)) {
        this.activeStep.set(parsed.step);
      }
    } catch {
      sessionStorage.removeItem(DRAFT_STORAGE_KEY);
    }
  }

  private handleApiError(err: unknown, fallback: string): void {
    if (err instanceof HttpErrorResponse) {
      const body = err.error as {
        error?: { code?: unknown; message?: unknown };
      } | null;
      const code = typeof body?.error?.code === 'string' ? body.error.code : null;
      const message = typeof body?.error?.message === 'string' ? body.error.message : null;
      if (code === 'AGENT_UNAVAILABLE') {
        this.setFeedback(
          message ?? 'Assigned agent is offline. Start it with `pnpm dev:agent` and retry.',
          'warning',
        );
        return;
      }
      if (message) {
        this.setFeedback(message, 'error');
        return;
      }
    }
    this.setFeedback(fallback, 'error');
  }

  private setFeedback(message: string, tone: 'success' | 'warning' | 'error'): void {
    this.feedbackMessage.set(message);
    this.feedbackTone.set(tone);
  }
}
