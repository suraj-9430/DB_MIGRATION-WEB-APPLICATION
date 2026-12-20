import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatListModule } from '@angular/material/list';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatToolbarModule } from '@angular/material/toolbar';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { PLATFORM_NAME } from '@databridge/shared';

interface NavItem {
  readonly label: string;
  readonly path: string;
}

@Component({
  selector: 'app-shell',
  standalone: true,
  imports: [
    MatSidenavModule,
    MatToolbarModule,
    MatListModule,
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-sidenav-container class="min-h-screen bg-slate-50">
      <mat-sidenav
        mode="side"
        opened
        class="w-64! border-r! border-slate-200! bg-slate-900! text-slate-100!"
      >
        <div class="flex h-16 items-center gap-2 border-b border-slate-800 px-5">
          <div
            class="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500 text-sm font-bold text-white"
          >
            DB
          </div>
          <div>
            <div class="text-sm font-semibold tracking-tight text-white">{{ platformName }}</div>
            <div class="text-[11px] text-slate-400">Migration Platform</div>
          </div>
        </div>

        <nav class="space-y-1 p-3">
          @for (item of navItems; track item.path) {
            <a
              [routerLink]="item.path"
              routerLinkActive="bg-slate-800 text-white"
              class="block rounded-lg px-3 py-2 text-sm font-medium text-slate-300 transition hover:bg-slate-800/70 hover:text-white"
            >
              {{ item.label }}
            </a>
          }
        </nav>
      </mat-sidenav>

      <mat-sidenav-content class="flex min-h-screen flex-col">
        <mat-toolbar
          class="flex h-16! items-center justify-between border-b border-slate-200 bg-white! px-6!"
        >
          <span class="text-sm font-medium text-slate-600">
            Internal Engineering Control Plane
          </span>
          <span class="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
            Foundation Shell
          </span>
        </mat-toolbar>

        <main class="flex-1 p-6">
          <router-outlet />
        </main>
      </mat-sidenav-content>
    </mat-sidenav-container>
  `,
})
export class ShellComponent {
  protected readonly platformName = PLATFORM_NAME;
  protected readonly navItems: readonly NavItem[] = [
    { label: 'Dashboard', path: '/dashboard' },
    { label: 'Clients', path: '/clients' },
    { label: 'Migration Projects', path: '/projects' },
    { label: 'Connections', path: '/connections' },
    { label: 'Agents', path: '/agents' },
    { label: 'Migration Monitor', path: '/migrations' },
    { label: 'Reports', path: '/reports' },
    { label: 'Audit & Settings', path: '/audit-settings' },
  ];
}
