import type { Routes } from '@angular/router';
import type { FeaturePageData } from './shared/components/feature-placeholder.component';
import { ShellComponent } from './layout/shell.component';

const loadPlaceholder = () =>
  import('./shared/components/feature-placeholder.component').then(
    (m) => m.FeaturePlaceholderComponent,
  );

export const routes: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login.component').then((m) => m.LoginComponent),
  },
  {
    path: '',
    component: ShellComponent,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      {
        path: 'dashboard',
        loadComponent: () =>
          import('./features/dashboard/dashboard.component').then((m) => m.DashboardComponent),
      },
      {
        path: 'clients',
        loadComponent: () =>
          import('./features/clients/clients.component').then((m) => m.ClientsComponent),
      },
      {
        path: 'projects',
        loadComponent: () =>
          import('./features/projects/projects.component').then((m) => m.ProjectsComponent),
      },
      {
        path: 'connections',
        loadComponent: () =>
          import('./features/connections/connections.component').then(
            (m) => m.ConnectionsComponent,
          ),
      },
      {
        path: 'agents',
        loadComponent: () =>
          import('./features/agents/agents.component').then((m) => m.AgentsComponent),
      },
      {
        path: 'migrations',
        loadComponent: loadPlaceholder,
        data: {
          title: 'Migration Monitor',
          description:
            'Track job state, table progress, throughput, retries, and agent connectivity.',
          plannedPhase: 'Phase 6 & 9',
          plannedCapabilities: [
            'Server-enforced lifecycle controls (start, pause, resume, cancel)',
            'Per-table row read/written progress and checkpoints',
            'Live updates via SSE/WebSocket with polling fallback',
          ],
        } satisfies FeaturePageData,
      },
      {
        path: 'reports',
        loadComponent: loadPlaceholder,
        data: {
          title: 'Reports',
          description: 'Review validation outcomes, conversion warnings, and downloadable reports.',
          plannedPhase: 'Phase 8',
          plannedCapabilities: [
            'Row count, checksum, null/range, FK and sequence checks',
            'Approved plan fingerprint & mapping summary',
            'Sanitized report exports without customer row values',
          ],
        } satisfies FeaturePageData,
      },
      {
        path: 'audit-settings',
        loadComponent: () =>
          import('./features/audit/audit-settings.component').then((m) => m.AuditSettingsComponent),
      },
    ],
  },
  { path: '**', redirectTo: 'dashboard' },
];
