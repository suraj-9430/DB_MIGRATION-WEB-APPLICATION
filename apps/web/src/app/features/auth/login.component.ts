import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { Router } from '@angular/router';
import { PLATFORM_NAME } from '@databridge/shared';
import { AuthService } from '../../core/auth.service';

@Component({
  selector: 'app-login',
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
    <div class="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <mat-card
        appearance="outlined"
        class="w-full max-w-md rounded-2xl! border-slate-200! bg-white! p-8"
      >
        <div class="mb-6 flex items-center gap-3">
          <div
            class="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500 text-base font-bold text-white"
          >
            DB
          </div>
          <div>
            <h1 class="text-xl font-semibold text-slate-900">{{ platformName }}</h1>
            <p class="text-xs text-slate-500">
              {{ mode() === 'login' ? 'Sign in to continue' : 'Create organization account' }}
            </p>
          </div>
        </div>

        @if (errorMessage()) {
          <div class="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {{ errorMessage() }}
          </div>
        }

        <form [formGroup]="form" (ngSubmit)="submit()" class="space-y-4">
          @if (mode() === 'register') {
            <mat-form-field appearance="outline" class="w-full" subscriptSizing="dynamic">
              <mat-label>Full Name</mat-label>
              <input matInput formControlName="fullName" placeholder="Alice Admin" />
            </mat-form-field>

            <mat-form-field appearance="outline" class="w-full" subscriptSizing="dynamic">
              <mat-label>Organization Name</mat-label>
              <input matInput formControlName="organizationName" placeholder="Acme Corp" />
            </mat-form-field>
          }

          <mat-form-field appearance="outline" class="w-full" subscriptSizing="dynamic">
            <mat-label>Email</mat-label>
            <input matInput type="email" formControlName="email" autocomplete="username" />
          </mat-form-field>

          <mat-form-field appearance="outline" class="w-full" subscriptSizing="dynamic">
            <mat-label>Password</mat-label>
            <input
              matInput
              type="password"
              formControlName="password"
              autocomplete="current-password"
            />
          </mat-form-field>

          <button
            mat-flat-button
            color="primary"
            type="submit"
            class="w-full"
            [disabled]="loading()"
          >
            {{ loading() ? 'Please wait…' : mode() === 'login' ? 'Sign In' : 'Create Account' }}
          </button>
        </form>

        <div class="mt-4 text-center text-xs text-slate-600">
          @if (mode() === 'login') {
            Need an account?
            <button
              type="button"
              class="font-medium text-sky-600 hover:underline"
              (click)="toggle()"
            >
              Register
            </button>
          } @else {
            Already registered?
            <button
              type="button"
              class="font-medium text-sky-600 hover:underline"
              (click)="toggle()"
            >
              Sign In
            </button>
          }
        </div>
      </mat-card>
    </div>
  `,
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly fb = inject(FormBuilder);
  private readonly router = inject(Router);

  protected readonly platformName = PLATFORM_NAME;
  protected readonly mode = signal<'login' | 'register'>('login');
  protected readonly loading = signal(false);
  protected readonly errorMessage = signal<string | null>(null);

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    fullName: [''],
    organizationName: [''],
  });

  toggle(): void {
    this.mode.set(this.mode() === 'login' ? 'register' : 'login');
    this.errorMessage.set(null);
  }

  submit(): void {
    if (this.form.invalid) return;
    this.loading.set(true);
    this.errorMessage.set(null);
    const val = this.form.getRawValue();
    this.form.patchValue({ password: '' });

    const req$ =
      this.mode() === 'login'
        ? this.auth.login(val.email, val.password)
        : this.auth.register({
            email: val.email,
            password: val.password,
            fullName: val.fullName || 'Operator',
            organizationName: val.organizationName || 'DataBridge Org',
          });

    req$.subscribe({
      next: () => {
        this.loading.set(false);
        void this.router.navigate(['/dashboard']);
      },
      error: (err: { error?: { error?: { message?: string } } }) => {
        this.errorMessage.set(err.error?.error?.message ?? 'Authentication failed.');
        this.loading.set(false);
      },
    });
  }
}
