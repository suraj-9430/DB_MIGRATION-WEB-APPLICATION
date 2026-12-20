import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DiscoveredTableSummary } from '@databridge/shared';
import { buildSchemaConversionPlan } from '../planner/plan-builder.js';

const sampleTables: DiscoveredTableSummary[] = [
  {
    schema: 'suraj_trade_iam',
    name: 'employees',
    columns: [
      { name: 'id', dataType: 'bigint unsigned', nullable: false, isPrimaryKey: true },
      { name: 'org_id', dataType: 'int', nullable: false, isPrimaryKey: false },
      { name: 'email', dataType: 'varchar(200)', nullable: false, isPrimaryKey: false },
      { name: 'active', dataType: 'tinyint(1)', nullable: false, isPrimaryKey: false },
      { name: 'salary', dataType: 'decimal(12,2)', nullable: true, isPrimaryKey: false },
      { name: 'payload', dataType: 'json', nullable: true, isPrimaryKey: false },
      { name: 'created_at', dataType: 'timestamptz', nullable: false, isPrimaryKey: false },
    ],
    primaryKeys: ['id'],
    foreignKeys: [
      {
        name: 'fk_emp_org',
        columns: ['org_id'],
        referencedSchema: 'suraj_trade_iam',
        referencedTable: 'organizations',
        referencedColumns: ['id'],
      },
    ],
  },
  {
    schema: 'suraj_trade_iam',
    name: 'organizations',
    columns: [
      { name: 'id', dataType: 'int', nullable: false, isPrimaryKey: true },
      { name: 'name', dataType: 'varchar(120)', nullable: false, isPrimaryKey: false },
    ],
    primaryKeys: ['id'],
    foreignKeys: [],
  },
];

describe('schema-converter multi-target engine', () => {
  it('orders parent tables before child tables and produces deterministic plan fingerprint', () => {
    const planA = buildSchemaConversionPlan({
      sourceDialect: 'mysql',
      sourceVersion: '8.0',
      targetDialect: 'postgresql',
      targetVersion: '16',
      tables: sampleTables,
    });
    const planB = buildSchemaConversionPlan({
      sourceDialect: 'mysql',
      sourceVersion: '8.0',
      targetDialect: 'postgresql',
      targetVersion: '16',
      tables: [...sampleTables].reverse(),
    });

    assert.deepEqual(planA.dependencies.orderedTableIds, [
      'suraj_trade_iam.organizations',
      'suraj_trade_iam.employees',
    ]);
    assert.equal(planA.planFingerprint, planB.planFingerprint);
    assert.equal(planA.approvalAllowed, true);

    const createSql = planA.ddlStatements
      .filter((s) => s.stage === 'CREATE_TABLE')
      .map((s) => s.sql)
      .join('\n');
    assert.ok(createSql.includes('"active" BOOLEAN NOT NULL'));
    assert.ok(createSql.includes('"payload" JSONB'));
    assert.ok(createSql.includes('"id" NUMERIC(20,0) NOT NULL'));
  });

  it('emits Oracle DDL and flags unsigned BIGINT review warning', () => {
    const plan = buildSchemaConversionPlan({
      sourceDialect: 'mysql',
      sourceVersion: '8.0',
      targetDialect: 'oracle',
      targetVersion: '19',
      tables: sampleTables,
    });

    assert.ok(plan.warnings.some((w) => w.code === 'UNSIGNED_BIGINT_RANGE'));
    assert.ok(plan.warnings.some((w) => w.code === 'JSON_AS_CLOB'));
    const empCreate = plan.ddlStatements.find(
      (s) => s.stage === 'CREATE_TABLE' && s.tableId === 'suraj_trade_iam.employees',
    );
    assert.ok(empCreate?.sql.includes('NUMBER(20,0)'));
    assert.ok(empCreate?.sql.includes('VARCHAR2(200 CHAR)'));
    assert.ok(empCreate?.sql.includes('CLOB'));
  });

  it('flags LOSSY timezone warning when targeting MySQL', () => {
    const plan = buildSchemaConversionPlan({
      sourceDialect: 'postgresql',
      sourceVersion: '16',
      targetDialect: 'mysql',
      targetVersion: '8.0',
      tables: sampleTables,
    });

    assert.ok(
      plan.warnings.some((w) => w.code === 'TIMEZONE_SEMANTICS_LOST' && w.severity === 'LOSSY'),
    );
    const orgCreate = plan.ddlStatements.find(
      (s) => s.stage === 'CREATE_TABLE' && s.tableId === 'suraj_trade_iam.organizations',
    );
    assert.ok(orgCreate?.sql.includes('CREATE TABLE `organizations`'));
  });

  it('blocks approval on unsupported types and decimal precision overflow', () => {
    const plan = buildSchemaConversionPlan({
      sourceDialect: 'postgresql',
      sourceVersion: '16',
      targetDialect: 'oracle',
      targetVersion: '21',
      tables: [
        {
          schema: 'public',
          name: 'edge_cases',
          columns: [
            { name: 'tags', dataType: 'text[]', nullable: true, isPrimaryKey: false },
            { name: 'huge', dataType: 'numeric(50,2)', nullable: true, isPrimaryKey: false },
          ],
          primaryKeys: [],
          foreignKeys: [],
        },
      ],
    });

    assert.equal(plan.approvalAllowed, false);
    assert.equal(plan.summary.blockerWarnings, 2);
  });

  it('warns on unselected parent tables and skips FK DDL instead of auto-selecting', () => {
    const onlyEmployees = sampleTables[0];
    assert.ok(onlyEmployees);
    const plan = buildSchemaConversionPlan({
      sourceDialect: 'mysql',
      targetDialect: 'postgresql',
      tables: [onlyEmployees],
    });

    assert.ok(plan.warnings.some((w) => w.code === 'UNSELECTED_PARENT_TABLE'));
    const fkStmt = plan.ddlStatements.find((s) => s.stage === 'ADD_FOREIGN_KEY');
    assert.ok(fkStmt?.sql.startsWith('-- SKIPPED'));
  });

  it('detects circular foreign-key dependencies deterministically', () => {
    const plan = buildSchemaConversionPlan({
      sourceDialect: 'mysql',
      targetDialect: 'postgresql',
      tables: [
        {
          schema: 'public',
          name: 'a',
          columns: [{ name: 'b_id', dataType: 'int', nullable: true, isPrimaryKey: false }],
          primaryKeys: [],
          foreignKeys: [
            {
              name: 'fk_a_b',
              columns: ['b_id'],
              referencedSchema: 'public',
              referencedTable: 'b',
              referencedColumns: ['id'],
            },
          ],
        },
        {
          schema: 'public',
          name: 'b',
          columns: [{ name: 'a_id', dataType: 'int', nullable: true, isPrimaryKey: false }],
          primaryKeys: [],
          foreignKeys: [
            {
              name: 'fk_b_a',
              columns: ['a_id'],
              referencedSchema: 'public',
              referencedTable: 'a',
              referencedColumns: ['id'],
            },
          ],
        },
      ],
    });

    assert.deepEqual(plan.dependencies.cyclicTableIds, ['public.a', 'public.b']);
    assert.ok(plan.warnings.some((w) => w.code === 'CIRCULAR_FK_DEPENDENCY'));
  });
});
