import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { ActivatedRoute } from '@angular/router';

export interface FeaturePageData {
  readonly title: string;
  readonly description: string;
  readonly plannedPhase: string;
  readonly plannedCapabilities: readonly string[];
}

@Component({
  selector: 'app-feature-placeholder',
  standalone: true,
  imports: [MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mx-auto max-w-4xl space-y-6">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold tracking-tight text-slate-900">{{ data.title }}</h2>
          <p class="mt-1 text-sm text-slate-600">{{ data.description }}</p>
        </div>
        <span
          class="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700"
        >
          Planned: {{ data.plannedPhase }}
        </span>
      </div>

      <mat-card appearance="outlined" class="rounded-xl! border-slate-200! bg-white! p-6">
        <h3 class="text-sm font-semibold uppercase tracking-wide text-slate-500">Phase 1 Status</h3>
        <p class="mt-2 text-sm text-slate-700">
          This feature module is scaffolded as part of the DataBridge monorepo foundation. Business
          logic, API integration, and database operations are intentionally deferred until later
          phases.
        </p>

        <h4 class="mt-6 text-sm font-semibold text-slate-900">Planned Capabilities</h4>
        <ul class="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600">
          @for (item of data.plannedCapabilities; track item) {
            <li>{{ item }}</li>
          }
        </ul>
      </mat-card>
    </div>
  `,
})
export class FeaturePlaceholderComponent {
  private readonly route = inject(ActivatedRoute);
  protected readonly data = this.route.snapshot.data as FeaturePageData;
}
