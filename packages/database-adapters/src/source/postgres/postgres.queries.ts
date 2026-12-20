/**
 * Static, read-only PostgreSQL catalog queries.
 * All dynamic filters MUST be passed as parameterized query arguments ($1, $2, ...).
 * Never concatenate schema or table names into SQL strings.
 */

export const HEALTH_CHECK_QUERY = 'SELECT 1 AS ok';

export const LIST_SCHEMAS_QUERY = `
SELECT
  nspname AS schema_name
FROM pg_namespace
WHERE (
  $1::boolean = false
  OR (
    nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    AND nspname NOT LIKE 'pg_temp_%'
    AND nspname NOT LIKE 'pg_toast_temp_%'
  )
)
ORDER BY nspname;
`;

export const LIST_TABLES_QUERY = `
SELECT
  ns.nspname AS schema_name,
  c.relname AS table_name,
  c.relkind::text AS relation_kind,
  CASE
    WHEN c.reltuples >= 0 THEN c.reltuples::bigint::text
    ELSE NULL
  END AS estimated_rows
FROM pg_class c
JOIN pg_namespace ns ON ns.oid = c.relnamespace
WHERE ns.nspname = $1
  AND c.relkind IN ('r', 'p')
ORDER BY c.relname;
`;

export const LIST_COLUMNS_QUERY = `
SELECT
  a.attname AS column_name,
  a.attnum::int AS ordinal_position,
  format_type(a.atttypid, a.atttypmod) AS data_type,
  t.typname AS udt_name,
  CASE
    WHEN a.atttypid IN (1042, 1043) AND a.atttypmod > 4 THEN a.atttypmod - 4
    WHEN a.atttypid IN (1560, 1562) AND a.atttypmod > 0 THEN a.atttypmod
    ELSE NULL
  END AS char_length,
  CASE
    WHEN a.atttypid = 1700 AND a.atttypmod > 4 THEN ((a.atttypmod - 4) >> 16) & 65535
    ELSE NULL
  END AS numeric_precision,
  CASE
    WHEN a.atttypid = 1700 AND a.atttypmod > 4 THEN (a.atttypmod - 4) & 65535
    ELSE NULL
  END AS numeric_scale,
  (NOT a.attnotnull) AS is_nullable,
  pg_get_expr(ad.adbin, ad.adrelid) AS column_default,
  (a.attidentity::text <> '') AS is_identity,
  (a.attgenerated::text <> '') AS is_generated
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace ns ON ns.oid = c.relnamespace
JOIN pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
WHERE ns.nspname = $1
  AND c.relname = $2
  AND a.attnum > 0
  AND NOT a.attisdropped
ORDER BY a.attnum;
`;

export const LIST_INDEXES_QUERY = `
SELECT
  ic.relname AS index_name,
  ns.nspname AS schema_name,
  tc.relname AS table_name,
  i.indisunique AS is_unique,
  i.indisprimary AS is_primary,
  am.amname AS access_method,
  pg_get_expr(i.indpred, i.indrelid) AS predicate,
  COALESCE(
    ARRAY(
      SELECT COALESCE(a.attname, pg_get_indexdef(i.indexrelid, k.ord::int, true))
      FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_attribute a
        ON a.attrelid = tc.oid
       AND a.attnum = k.attnum
       AND k.attnum > 0
      WHERE k.ord <= i.indnkeyatts
      ORDER BY k.ord
    ),
    ARRAY[]::text[]
  ) AS columns
FROM pg_index i
JOIN pg_class ic ON ic.oid = i.indexrelid
JOIN pg_class tc ON tc.oid = i.indrelid
JOIN pg_namespace ns ON ns.oid = tc.relnamespace
JOIN pg_am am ON am.oid = ic.relam
WHERE ns.nspname = $1
  AND tc.relname = $2
ORDER BY ic.relname;
`;

export const LIST_CONSTRAINTS_QUERY = `
SELECT
  c.conname AS constraint_name,
  ns.nspname AS schema_name,
  tc.relname AS table_name,
  c.contype::text AS constraint_type,
  COALESCE(
    ARRAY(
      SELECT a.attname
      FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a
        ON a.attrelid = c.conrelid
       AND a.attnum = k.attnum
      ORDER BY k.ord
    ),
    ARRAY[]::text[]
  ) AS columns,
  rns.nspname AS referenced_schema,
  rtc.relname AS referenced_table,
  CASE
    WHEN c.confkey IS NOT NULL THEN ARRAY(
      SELECT ra.attname
      FROM unnest(c.confkey) WITH ORDINALITY AS rk(attnum, ord)
      JOIN pg_attribute ra
        ON ra.attrelid = c.confrelid
       AND ra.attnum = rk.attnum
      ORDER BY rk.ord
    )
    ELSE NULL
  END AS referenced_columns,
  c.confupdtype::text AS on_update_code,
  c.confdeltype::text AS on_delete_code,
  CASE
    WHEN c.contype = 'c' THEN pg_get_expr(c.conbin, c.conrelid)
    ELSE NULL
  END AS check_expression
FROM pg_constraint c
JOIN pg_class tc ON tc.oid = c.conrelid
JOIN pg_namespace ns ON ns.oid = tc.relnamespace
LEFT JOIN pg_class rtc ON rtc.oid = c.confrelid
LEFT JOIN pg_namespace rns ON rns.oid = rtc.relnamespace
WHERE ns.nspname = $1
  AND tc.relname = $2
  AND c.contype IN ('p', 'f', 'u', 'c')
ORDER BY
  CASE c.contype
    WHEN 'p' THEN 1
    WHEN 'u' THEN 2
    WHEN 'f' THEN 3
    WHEN 'c' THEN 4
    ELSE 5
  END,
  c.conname;
`;
