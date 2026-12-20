import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { API_BASE_PATH, type ApiResponse, type ClientRole } from '@databridge/shared';
import { map, tap, type Observable } from 'rxjs';

export interface AuthUserSummary {
  readonly userId: string;
  readonly email: string;
  readonly fullName: string;
  readonly activeClientId: string | null;
  readonly role: ClientRole | null;
}

interface AuthSessionPayload {
  readonly sessionToken: string;
  readonly expiresAt: string;
  readonly user: {
    readonly userId: string;
    readonly email: string;
    readonly fullName: string;
    readonly status: 'ACTIVE' | 'DISABLED';
  };
  readonly activeClientId: string | null;
  readonly role: ClientRole | null;
}

/**
 * In-memory Angular auth session state.
 * Passwords, agent secrets, and enrollment tokens are NEVER stored in localStorage/sessionStorage.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly tokenSignal = signal<string | null>(null);
  private readonly userSignal = signal<AuthUserSummary | null>(null);

  readonly user = this.userSignal.asReadonly();
  readonly isAuthenticated = computed(() => Boolean(this.tokenSignal()));

  getToken(): string | null {
    return this.tokenSignal();
  }

  login(email: string, password: string): Observable<AuthUserSummary> {
    return this.http
      .post<ApiResponse<AuthSessionPayload>>(`${API_BASE_PATH}/auth/login`, { email, password })
      .pipe(
        map((res) => res.data),
        tap((session) => this.applySession(session)),
        map(() => this.userSignal() as AuthUserSummary),
      );
  }

  register(input: {
    email: string;
    password: string;
    fullName: string;
    organizationName: string;
  }): Observable<AuthUserSummary> {
    return this.http
      .post<ApiResponse<AuthSessionPayload>>(`${API_BASE_PATH}/auth/register`, input)
      .pipe(
        map((res) => res.data),
        tap((session) => this.applySession(session)),
        map(() => this.userSignal() as AuthUserSummary),
      );
  }

  logout(): void {
    const token = this.tokenSignal();
    this.clearSession();
    if (token) {
      this.http
        .post(`${API_BASE_PATH}/auth/logout`, {}, { headers: { authorization: `Bearer ${token}` } })
        .subscribe({ error: () => {} });
    }
  }

  clearSession(): void {
    this.tokenSignal.set(null);
    this.userSignal.set(null);
  }

  private applySession(session: AuthSessionPayload): void {
    this.tokenSignal.set(session.sessionToken);
    this.userSignal.set({
      userId: session.user.userId,
      email: session.user.email,
      fullName: session.user.fullName,
      activeClientId: session.activeClientId,
      role: session.role,
    });
  }
}
