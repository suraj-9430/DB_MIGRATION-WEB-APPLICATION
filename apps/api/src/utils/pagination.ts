export interface PaginationParams {
  readonly page: number;
  readonly pageSize: number;
  readonly skip: number;
}

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

export function parsePagination(query: Record<string, unknown>): PaginationParams {
  const rawPage = Number.parseInt(String(query['page'] ?? '1'), 10);
  const rawPageSize = Number.parseInt(String(query['pageSize'] ?? DEFAULT_PAGE_SIZE), 10);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const pageSize =
    Number.isInteger(rawPageSize) && rawPageSize >= 1
      ? Math.min(MAX_PAGE_SIZE, rawPageSize)
      : DEFAULT_PAGE_SIZE;
  return {
    page,
    pageSize,
    skip: (page - 1) * pageSize,
  };
}

export function pickSortField<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  if (typeof raw === 'string' && (allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  return fallback;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
