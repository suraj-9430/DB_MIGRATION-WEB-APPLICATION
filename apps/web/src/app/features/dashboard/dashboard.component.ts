import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { RouterLink } from '@angular/router';
import {
  PLATFORM_NAME,
  PLATFORM_VERSION,
  SUPPORTED_SOURCE_DATABASES,
  SUPPORTED_TARGET_DATABASES,
} from '@databridge/shared';
import { forkJoin } from 'rxjs';
import { PlatformApiService, type HealthStatusDto } from '../../core/platform-api.service';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [MatCardModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mx-auto max-w-6xl space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold tracking-tight text-slate-900">
            {{ platformName }} Control Plane
          </h2>
          <p class="mt-1 text-sm text-slate-600">
            Live enterprise metadata overview backed by MongoDB Atlas & self-hosted agents.
          </p>
        </div>
        <span
          class="inline-flex items-center rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset"
          [class]="
            health()?.metadataStore?.connected
              ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
              : 'bg-amber-50 text-amber-700 ring-amber-200'
          "
        >
          {{
            health()?.metadataStore?.connected
              ? 'MongoDB Connected (' + (health()?.metadataStore?.latencyMs ?? 0) + ' ms)'
              : 'v' + platformVersion + ' · Metadata Store Checking'
          }}
        </span>
      </div>

      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <a routerLink="/clients" class="block">
          <mat-card
            appearance="outlined"
            class="rounded-xl! border-slate-200! bg-white! p-5 hover:border-sky-300!"
          >
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">Clients</p>
            <p class="mt-2 text-3xl font-semibold text-slate-900">{{ clientCount() }}</p>
            <p class="mt-1 text-xs text-slate-500">Tenant organizations</p>
          </mat-card>
        </a>

        <a routerLink="/projects" class="block">
          <mat-card
            appearance="outlined"
            class="rounded-xl! border-slate-200! bg-white! p-5 hover:border-sky-300!"
          >
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">Projects</p>
            <p class="mt-2 text-3xl font-semibold text-slate-900">{{ projectCount() }}</p>
            <p class="mt-1 text-xs text-slate-500">Migration workspaces</p>
          </mat-card>
        </a>

        <a routerLink="/connections" class="block">
          <mat-card
            appearance="outlined"
            class="rounded-xl! border-slate-200! bg-white! p-5 hover:border-sky-300!"
          >
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">Connections</p>
            <p class="mt-2 text-3xl font-semibold text-slate-900">{{ connectionCount() }}</p>
            <p class="mt-1 text-xs text-slate-500">Saved source/target metadata</p>
          </mat-card>
        </a>

        <a routerLink="/agents" class="block">
          <mat-card
            appearance="outlined"
            class="rounded-xl! border-slate-200! bg-white! p-5 hover:border-sky-300!"
          >
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">Agents</p>
            <p class="mt-2 text-3xl font-semibold text-slate-900">{{ agentCount() }}</p>
            <p class="mt-1 text-xs text-slate-500">Enrolled self-hosted agents</p>
          </mat-card>
        </a>
      </div>

      <div class="grid gap-4 md:grid-cols-3">
        <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-5">
          <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Supported Sources
          </p>
          <p class="mt-2 text-lg font-semibold text-slate-900">{{ sources.join(', ') }}</p>
          <p class="mt-1 text-xs text-slate-500">Native drivers isolated in database-adapters</p>
        </mat-card>

        <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-5">
          <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">Target Engines</p>
          <p class="mt-2 text-lg font-semibold text-slate-900">
            PostgreSQL, MySQL, {{ targets.join(', ') }}
          </p>
          <p class="mt-1 text-xs text-slate-500">DDL conversion, array binding & validation</p>
        </mat-card>

        <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-5">
          <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">Data Residency</p>
          <p class="mt-2 text-lg font-semibold text-slate-900">Client Network Only</p>
          <p class="mt-1 text-xs text-slate-500">
            Customer rows never pass through MongoDB or the cloud API
          </p>
        </mat-card>
      </div>
    </div>
  `,
})
export class DashboardComponent {
  private readonly api = inject(PlatformApiService);

  protected readonly platformName = PLATFORM_NAME;
  protected readonly platformVersion = PLATFORM_VERSION;
  protected readonly sources = SUPPORTED_SOURCE_DATABASES.map((s) =>
    s === 'postgresql' ? 'PostgreSQL' : 'MySQL',
  );
  protected readonly targets = SUPPORTED_TARGET_DATABASES.map(() => 'Oracle');

  protected readonly health = signal<HealthStatusDto | null>(null);
  protected readonly clientCount = signal(0);
  protected readonly projectCount = signal(0);
  protected readonly connectionCount = signal(0);
  protected readonly agentCount = signal(0);

  constructor() {
    forkJoin({
      health: this.api.getHealth(),
      clients: this.api.listClients(),
      projects: this.api.listProjects(),
      connections: this.api.listConnections(),
      agents: this.api.listAgents(),
    }).subscribe({
      next: (res) => {
        this.health.set(res.health);
        this.clientCount.set(res.clients.length);
        this.projectCount.set(res.projects.length);
        this.connectionCount.set(res.connections.length);
        this.agentCount.set(res.agents.length);
      },
      error: () => {
        // Keep zero counts gracefully if API is unreachable during local startup.
      },
    });
  }
}
