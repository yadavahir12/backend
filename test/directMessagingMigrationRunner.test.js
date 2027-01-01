import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import {
  applyDirectMessagingMigration,
  DIRECT_MESSAGING_MIGRATION,
  validateDirectMessagingMigrationName,
} from '../src/directMessagingMigrationRunner.js'

const migrationSql = await readFile(
  new URL('../migrations/20270101_add_direct_messaging.sql', import.meta.url),
  'utf8',
)
const schemaSql = await readFile(new URL('../schema.sql', import.meta.url), 'utf8')
const standardMigrationRunnerSource = await readFile(
  new URL('../src/migrate.js', import.meta.url),
  'utf8',
)
const dedicatedMigrationRunnerSource = await readFile(
  new URL('../src/directMessagingMigrationRunner.js', import.meta.url),
  'utf8',
)

const expectedFunctionNames = [
  'enforce_direct_conversation_participant_pair',
  'enforce_exactly_two_direct_conversation_participants',
]

const functionCatalogValidationSql = `
  SELECT count(*) = 1 AS complete
  FROM (SELECT $1::text AS function_name, $2::text AS source) expected
  JOIN pg_proc p ON p.proname = expected.function_name
                AND regexp_replace(p.prosrc, '^[[:space:]]+|[[:space:]]+$', '', 'g') = expected.source
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_language l ON l.oid = p.prolang
  WHERE n.nspname = current_schema()
    AND p.pronargs = 0
    AND p.prorettype = 'trigger'::regtype
    AND l.lanname = 'plpgsql'
    AND NOT p.prosecdef
`

function getFunctionSqlParts(functionName) {
  const match = new RegExp(
    `CREATE OR REPLACE FUNCTION\\s+${functionName}\\s*\\(\\)\\s+RETURNS\\s+trigger\\s+LANGUAGE\\s+plpgsql\\s+AS\\s+\\$\\$([\\s\\S]*?)\\$\\$;`,
    'i',
  ).exec(migrationSql)
  assert.ok(match, `Expected ${functionName} in the direct messaging migration`)
  return { definition: match[0], rawSource: match[1], expectedSource: match[1].trim() }
}

async function matchesFunctionCatalog(db, functionName, expectedSource) {
  const result = await db.query(functionCatalogValidationSql, [functionName, expectedSource])
  return result.rows[0].complete
}

function createFakeClient({
  alreadyApplied = false,
  usersTableExists = true,
  existingObjects = [],
  schemaComplete = true,
  schemaValidation = {},
  failMigration = false,
  failConnect = false,
  failBegin = false,
  failLock = false,
  failCommit = false,
  failRollback = false,
} = {}) {
  const calls = []
  const validation = {
    tables_complete: schemaComplete,
    columns_complete: schemaComplete,
    column_sets_complete: schemaComplete,
    defaults_complete: schemaComplete,
    default_sets_complete: schemaComplete,
    indexes_complete: schemaComplete,
    constraints_complete: schemaComplete,
    constraint_counts_complete: schemaComplete,
    functions_complete: schemaComplete,
    triggers_complete: schemaComplete,
    ...schemaValidation,
  }
  const client = {
    async connect() {
      calls.push({ type: 'connect' })
      if (failConnect) throw new Error('simulated connection failure')
    },
    async query(sql, values) {
      calls.push({ type: 'query', sql, values })
      if (sql === 'BEGIN' && failBegin) throw new Error('simulated begin failure')
      if (sql === 'COMMIT' && failCommit) throw new Error('simulated commit failure')
      if (sql === 'ROLLBACK' && failRollback) throw new Error('simulated rollback failure')
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [] }
      }
      if (sql.includes('pg_advisory_xact_lock')) {
        if (failLock) throw new Error('simulated lock failure')
        return { rows: [] }
      }
      if (sql.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) {
        return { rows: [] }
      }
      if (sql.includes('SELECT EXISTS (SELECT 1 FROM schema_migrations')) {
        return { rows: [{ applied: alreadyApplied }] }
      }
      if (sql.includes('a.atttypid =')) {
        return {
          rows: usersTableExists
            ? [{ relkind: 'r', id_is_uuid: true, id_is_not_null: true, id_is_unique: true }]
            : [],
        }
      }
      if (sql.includes("'relation' AS object_type")) {
        return { rows: existingObjects }
      }
      if (sql.includes('AS tables_complete')) {
        return { rows: [validation] }
      }
      if (sql === migrationSql) {
        if (failMigration) throw new Error('simulated migration failure')
        return { rows: [] }
      }
      if (sql.includes('INSERT INTO schema_migrations')) {
        return { rows: [] }
      }
      throw new Error('Unexpected query in test fake')
    },
    async end() {
      calls.push({ type: 'end' })
    },
  }
  return { client, calls }
}

function assertClientClosed(fake) {
  assert.equal(fake.calls.filter((call) => call.type === 'end').length, 1)
}

function getSchemaValidationCall(fake) {
  return fake.calls.find(
    (call) => call.type === 'query' && call.sql.includes('AS indexes_complete'),
  )
}

function createLockState() {
  let locked = false
  const waiters = []
  return {
    async acquire() {
      if (!locked) {
        locked = true
        return
      }
      await new Promise((resolve) => waiters.push(resolve))
    },
    release() {
      const next = waiters.shift()
      if (next) next()
      else locked = false
    },
  }
}

function createConcurrentFakeClient(state) {
  let pendingMigration = false
  const calls = []
  const client = {
    async connect() {},
    async query(sql) {
      calls.push(sql)
      if (sql === 'BEGIN') return { rows: [] }
      if (sql.includes('pg_advisory_xact_lock')) {
        await state.lock.acquire()
        return { rows: [] }
      }
      if (sql === 'COMMIT') {
        if (pendingMigration) state.applied = true
        state.lock.release()
        return { rows: [] }
      }
      if (sql === 'ROLLBACK') {
        state.lock.release()
        return { rows: [] }
      }
      if (sql.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) return { rows: [] }
      if (sql.includes('SELECT EXISTS (SELECT 1 FROM schema_migrations')) {
        return { rows: [{ applied: state.applied }] }
      }
      if (sql.includes('a.atttypid =')) {
        return {
          rows: [{ relkind: 'r', id_is_uuid: true, id_is_not_null: true, id_is_unique: true }],
        }
      }
      if (sql.includes("'relation' AS object_type")) return { rows: [] }
      if (sql.includes('AS tables_complete')) {
        return {
          rows: [{
            tables_complete: true,
            columns_complete: true,
            column_sets_complete: true,
            defaults_complete: true,
            default_sets_complete: true,
            indexes_complete: true,
            constraints_complete: true,
            constraint_counts_complete: true,
            functions_complete: true,
            triggers_complete: true,
          }],
        }
      }
      if (sql === migrationSql) {
        if (state.failNextMigration) {
          state.failNextMigration = false
          throw new Error('simulated migration failure')
        }
        state.activeMigrations += 1
        state.maxActiveMigrations = Math.max(
          state.maxActiveMigrations,
          state.activeMigrations,
        )
        await new Promise((resolve) => setTimeout(resolve, 5))
        state.activeMigrations -= 1
        state.migrationExecutions += 1
        pendingMigration = true
        return { rows: [] }
      }
      if (sql.includes('INSERT INTO schema_migrations')) return { rows: [] }
      throw new Error('Unexpected query in concurrent test fake')
    },
    async end() {
      calls.push('end')
    },
  }
  return { client, calls }
}

const expectedDirectHost = 'ep-test.c-1.us-east-1.aws.neon.tech'
const connectionString = `postgresql://test:test@${expectedDirectHost}:5432/testdb`

test('applies exactly the direct messaging migration and records it in the same transaction', async () => {
  const fake = createFakeClient()
  const result = await applyDirectMessagingMigration({
    connectionString,
    expectedDirectHost,
    clientFactory: () => fake.client,
  })

  assert.deepEqual(result, { status: 'applied', migrationName: DIRECT_MESSAGING_MIGRATION })
  const queries = fake.calls.filter((call) => call.type === 'query')
  const beginIndex = queries.findIndex((call) => call.sql === 'BEGIN')
  const migrationIndex = queries.findIndex((call) => call.sql === migrationSql)
  const recordIndex = queries.findIndex((call) => call.sql.includes('INSERT INTO schema_migrations'))
  const commitIndex = queries.findIndex((call) => call.sql === 'COMMIT')
  assert.ok(beginIndex > -1 && beginIndex < migrationIndex)
  assert.ok(recordIndex > migrationIndex)
  assert.ok(commitIndex > recordIndex)
  assert.deepEqual(queries[recordIndex].values, [DIRECT_MESSAGING_MIGRATION])
  assertClientClosed(fake)
})

test('already-applied migration exits without executing migration SQL again', async () => {
  const fake = createFakeClient({ alreadyApplied: true })
  const result = await applyDirectMessagingMigration({
    connectionString,
    expectedDirectHost,
    clientFactory: () => fake.client,
  })

  assert.equal(result.status, 'already-applied')
  const queries = fake.calls.filter((call) => call.type === 'query')
  assert.equal(queries.some((call) => call.sql === migrationSql), false)
  assert.equal(queries.some((call) => call.sql.includes('INSERT INTO schema_migrations')), false)
  assert.equal(queries.at(-1).sql, 'COMMIT')
  assertClientClosed(fake)
})

test('does not re-execute a recorded migration when its schema is incomplete', async () => {
  const fake = createFakeClient({ alreadyApplied: true, schemaComplete: false })

  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString,
      expectedDirectHost,
      clientFactory: () => fake.client,
    }),
    /recorded as applied, but its schema is incomplete or incompatible\. Failed validation checks: tables_complete/,
  )
  const queries = fake.calls.filter((call) => call.type === 'query')
  assert.equal(queries.at(-1).sql, 'ROLLBACK')
  assert.equal(queries.some((call) => call.sql === migrationSql), false)
  assertClientClosed(fake)
})

test('rolls back the transaction when the selected migration fails', async () => {
  const fake = createFakeClient({ failMigration: true })

  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString,
      expectedDirectHost,
      clientFactory: () => fake.client,
    }),
    /simulated migration failure/,
  )
  const queries = fake.calls.filter((call) => call.type === 'query')
  assert.equal(queries.at(-1).sql, 'ROLLBACK')
  assert.equal(queries.some((call) => call.sql === 'COMMIT'), false)
  assert.equal(queries.some((call) => call.sql.includes('INSERT INTO schema_migrations')), false)
  assertClientClosed(fake)
})

test('accepts PostgreSQL normalized comparisons for the byte-size BETWEEN constraint', () => {
  const catalogDefinition = 'CHECK (((byte_size >= 1) AND (byte_size <= 1048576)))'
  const normalizedDefinition = catalogDefinition
    .toLowerCase()
    .replace(/[\s()"]/g, '')

  assert.equal(normalizedDefinition, 'checkbyte_size>=1andbyte_size<=1048576')
  assert.ok(migrationSql.includes('CHECK (byte_size BETWEEN 1 AND 1048576)'))
  assert.ok(
    dedicatedMigrationRunnerSource.includes(
      "('direct_message_attachments', 'checkbyte_sizebetween1and1048576', 'checkbyte_size>=1andbyte_size<=1048576')",
    ),
  )
  assert.ok(
    dedicatedMigrationRunnerSource.includes(
      '(a.definition = e.definition OR a.definition = e.alternate_definition)',
    ),
  )
})

test('validates exact index keys, key order, sort direction, null ordering, and predicate', async () => {
  const fake = createFakeClient()
  await applyDirectMessagingMigration({
    connectionString,
    expectedDirectHost,
    clientFactory: () => fake.client,
  })

  const validationSql = getSchemaValidationCall(fake).sql
  assert.ok(migrationSql.includes(
    'ON direct_messages(conversation_id, created_at DESC, id DESC)',
  ))
  assert.ok(validationSql.includes(
    "ARRAY['conversation_id', 'created_at', 'id']::text[], ARRAY[false, true, true]::boolean[], ARRAY[false, true, true]::boolean[]",
  ))
  assert.ok(validationSql.includes('i.indnatts = cardinality(r.key_names)'))
  assert.ok(validationSql.includes('i.indnkeyatts = cardinality(r.key_names)'))
  assert.ok(validationSql.includes('r.key_names = ARRAY('))
  assert.ok(validationSql.includes('(i.indoption[key_column.key_position] & 1) <> 0'))
  assert.ok(validationSql.includes('(i.indoption[key_column.key_position] & 2) <> 0'))
  assert.ok(validationSql.includes("am.amname = 'btree'"))
  assert.ok(validationSql.includes("= r.predicate_definition"))
  assert.equal(validationSql.includes('i.indnatts = 2'), false)
  assert.equal(validationSql.includes('key_fragment'), false)
})

test('validates the exact source and trigger signature of both expected functions', async () => {
  const fake = createFakeClient()
  await applyDirectMessagingMigration({
    connectionString,
    expectedDirectHost,
    clientFactory: () => fake.client,
  })

  const validationCall = getSchemaValidationCall(fake)
  const expectedSources = JSON.parse(validationCall.values[1])
  assert.deepEqual(
    expectedSources.map(({ function_name }) => function_name),
    expectedFunctionNames,
  )
  for (const { function_name, source } of expectedSources) {
    const functionSql = new RegExp(
      `CREATE OR REPLACE FUNCTION\\s+${function_name}\\s*\\(\\)\\s+RETURNS\\s+trigger\\s+LANGUAGE\\s+plpgsql\\s+AS\\s+\\$\\$([\\s\\S]*?)\\$\\$;`,
      'i',
    ).exec(migrationSql)
    assert.ok(functionSql)
    assert.equal(source, functionSql[1].trim())
  }
  assert.ok(
    validationCall.sql.includes(
      "regexp_replace(p.prosrc, '^[[:space:]]+|[[:space:]]+$', '', 'g') = e.source",
    ),
  )
  assert.ok(validationCall.sql.includes('p.pronargs = 0'))
  assert.ok(validationCall.sql.includes("p.prorettype = 'trigger'::regtype"))
  assert.ok(validationCall.sql.includes("l.lanname = 'plpgsql'"))
  assert.ok(validationCall.sql.includes('NOT p.prosecdef'))
  assert.ok(validationCall.sql.includes('SELECT count(*) = 2'))
})

test('matches PostgreSQL prosrc with surrounding CRLF and rejects changed function bodies', async () => {
  const db = new PGlite()
  try {
    const functionParts = expectedFunctionNames.map((name) => ({
      name,
      ...getFunctionSqlParts(name),
    }))
    for (const { definition } of functionParts) {
      await db.exec(definition)
    }

    for (const { name, rawSource, expectedSource } of functionParts) {
      const catalog = await db.query(
        `SELECT p.prosrc,
                btrim(p.prosrc) = $2 AS default_btrim_matches,
                regexp_replace(p.prosrc, '^[[:space:]]+|[[:space:]]+$', '', 'g') = $2 AS whitespace_trim_matches
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = current_schema() AND p.proname = $1 AND p.pronargs = 0`,
        [name, expectedSource],
      )
      assert.equal(catalog.rows.length, 1)
      assert.equal(catalog.rows[0].prosrc, rawSource)
      assert.equal(catalog.rows[0].default_btrim_matches, false)
      assert.equal(catalog.rows[0].whitespace_trim_matches, true)
      assert.equal(await matchesFunctionCatalog(db, name, expectedSource), true)
    }

    const alteredDefinition = functionParts[0].definition.replace(
      'DIRECT_PARTICIPANT_NOT_IN_PAIR',
      'DIRECT_PARTICIPANT_WRONG_PAIR',
    )
    await db.exec(alteredDefinition)
    assert.equal(
      await matchesFunctionCatalog(db, functionParts[0].name, functionParts[0].expectedSource),
      false,
    )
  } finally {
    await db.close()
  }
})

test('PostgreSQL enforces trigger-function argument rules and validator rejects return-type mismatches', async () => {
  const argumentDb = new PGlite()
  try {
    await assert.rejects(
      argumentDb.exec(
        `CREATE FUNCTION ${expectedFunctionNames[0]}(integer) RETURNS trigger LANGUAGE plpgsql AS $fixture$BEGIN RETURN NULL; END;$fixture$;`,
      ),
      (error) => error.code === '42P13',
    )
  } finally {
    await argumentDb.close()
  }

  const returnTypeDb = new PGlite()
  try {
    const expectedSource = 'BEGIN RETURN NULL; END;'
    await returnTypeDb.exec(
      `CREATE FUNCTION ${expectedFunctionNames[1]}() RETURNS text LANGUAGE plpgsql AS $fixture$${expectedSource}$fixture$;`,
    )
    assert.equal(
      await matchesFunctionCatalog(returnTypeDb, expectedFunctionNames[1], expectedSource),
      false,
    )
  } finally {
    await returnTypeDb.close()
  }
})

for (const [mismatch, catalogGuard] of [
  ['argument count', 'p.pronargs = 0'],
  ['return type', "p.prorettype = 'trigger'::regtype"],
]) {
  test(`rolls back when a trigger function has an incompatible ${mismatch}`, async () => {
    const fake = createFakeClient({ schemaValidation: { functions_complete: false } })
    await assert.rejects(
      applyDirectMessagingMigration({
        connectionString,
        expectedDirectHost,
        clientFactory: () => fake.client,
      }),
      /Failed validation checks: functions_complete/,
    )

    const validationCall = getSchemaValidationCall(fake)
    assert.ok(validationCall.sql.includes(catalogGuard))
    const queries = fake.calls.filter((call) => call.type === 'query')
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
    assert.equal(queries.some((call) => call.sql.includes('INSERT INTO schema_migrations')), false)
    assertClientClosed(fake)
  })
}

for (const [field, label] of [
  ['indexes_complete', 'indexes'],
  ['constraints_complete', 'constraints'],
  ['constraint_counts_complete', 'constraint counts'],
  ['triggers_complete', 'trigger attributes'],
  ['functions_complete', 'trigger function definitions'],
  ['defaults_complete', 'column defaults'],
  ['default_sets_complete', 'default sets'],
]) {
  test(`rolls back when post-migration ${label} are incompatible`, async () => {
    const fake = createFakeClient({ schemaValidation: { [field]: false } })
    await assert.rejects(
      applyDirectMessagingMigration({
        connectionString,
        expectedDirectHost,
        clientFactory: () => fake.client,
      }),
      new RegExp(`did not produce the expected schema\\. Failed validation checks: ${field}`),
    )
    const queries = fake.calls.filter((call) => call.type === 'query')
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
    assert.equal(queries.some((call) => call.sql.includes('INSERT INTO schema_migrations')), false)
    assertClientClosed(fake)
  })
}

test('fails and rolls back when users.id is missing or not a UUID', async () => {
  const fake = createFakeClient({ usersTableExists: false })

  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString,
      expectedDirectHost,
      clientFactory: () => fake.client,
    }),
    /users table with a non-null, unique UUID id column/,
  )
  const queries = fake.calls.filter((call) => call.type === 'query')
  assert.equal(queries.at(-1).sql, 'ROLLBACK')
  assert.equal(queries.some((call) => call.sql === migrationSql), false)
  assertClientClosed(fake)
})

for (const [setting, failureMessage] of [
  ['failConnect', /simulated connection failure/],
  ['failBegin', /simulated begin failure/],
  ['failLock', /simulated lock failure/],
  ['failCommit', /simulated commit failure/],
]) {
  test(`closes the client when ${setting} fails`, async () => {
    const fake = createFakeClient({ [setting]: true })
    await assert.rejects(
      applyDirectMessagingMigration({
        connectionString,
        expectedDirectHost,
        clientFactory: () => fake.client,
      }),
      failureMessage,
    )
    assertClientClosed(fake)
  })
}

test('closes the client when rollback itself fails', async () => {
  const fake = createFakeClient({ failMigration: true, failRollback: true })
  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString,
      expectedDirectHost,
      clientFactory: () => fake.client,
    }),
    AggregateError,
  )
  assertClientClosed(fake)
})

test('rejects invalid migration names before opening a database connection', async () => {
  let clientCreated = false
  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString,
      expectedDirectHost,
      migrationName: '../../schema.sql',
      clientFactory: () => {
        clientCreated = true
        throw new Error('client must not be created')
      },
    }),
    /Only 20270101_add_direct_messaging\.sql may be selected/,
  )
  assert.equal(clientCreated, false)
  assert.throws(
    () => validateDirectMessagingMigrationName(DIRECT_MESSAGING_MIGRATION, []),
    /Migration file is missing from the repository/,
  )
})

test('rejects a pooled connection string before opening a database connection', async () => {
  let clientCreated = false
  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString: 'postgresql://test:test@ep-test-pooler.c-1.us-east-1.aws.neon.tech:5432/testdb',
      expectedDirectHost: 'ep-test-pooler.c-1.us-east-1.aws.neon.tech',
      clientFactory: () => {
        clientCreated = true
        throw new Error('client must not be created')
      },
    }),
    /Use a direct PostgreSQL connection/,
  )
  assert.equal(clientCreated, false)
})

test('requires a provider-confirmed hostname and rejects a different hostname or known pooler port', async () => {
  let clientCreated = false
  const clientFactory = () => {
    clientCreated = true
    throw new Error('client must not be created')
  }

  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString,
      expectedDirectHost: 'another-direct.example.test',
      clientFactory,
    }),
    /hostname must match DATABASE_URL_UNPOOLED_HOST/,
  )
  assert.equal(clientCreated, false)

  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString: `postgresql://test:test@${expectedDirectHost}:6543/testdb`,
      expectedDirectHost,
      clientFactory,
    }),
    /Use a direct PostgreSQL connection/,
  )
  assert.equal(clientCreated, false)
})

test('rejects matching aliases and unrecognized endpoints even when the host pin matches', async () => {
  let clientCreated = false
  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString: 'postgresql://test:test@db-alias.example.test:5432/testdb',
      expectedDirectHost: 'db-alias.example.test',
      clientFactory: () => {
        clientCreated = true
        throw new Error('client must not be created')
      },
    }),
    /not a recognized provider-direct endpoint/,
  )
  assert.equal(clientCreated, false)
})

test('accepts canonical direct endpoint host formats for supported providers', async () => {
  const directHosts = [
    'ep-test.c-1.us-east-1.aws.neon.tech',
    'db.abcdefghijklmnopqrst.supabase.co',
    'dpg-test-123-a.oregon-postgres.render.com',
  ]
  for (const host of directHosts) {
    const fake = createFakeClient()
    const result = await applyDirectMessagingMigration({
      connectionString: `postgresql://test:test@${host}:5432/testdb`,
      expectedDirectHost: host,
      clientFactory: () => fake.client,
    })
    assert.equal(result.status, 'applied')
    assertClientClosed(fake)
  }
})

test('fails closed when unrecorded direct messaging objects already exist', async () => {
  const fake = createFakeClient({
    existingObjects: [{ object_type: 'relation', object_name: 'direct_messages' }],
  })

  await assert.rejects(
    applyDirectMessagingMigration({
      connectionString,
      expectedDirectHost,
      clientFactory: () => fake.client,
    }),
    /Unrecorded direct messaging objects already exist/,
  )
  const queries = fake.calls.filter((call) => call.type === 'query')
  assert.equal(queries.at(-1).sql, 'ROLLBACK')
  assert.equal(queries.some((call) => call.sql === migrationSql), false)
  assertClientClosed(fake)
})

test('does not execute unrelated migrations', async () => {
  const fake = createFakeClient()
  await applyDirectMessagingMigration({
    connectionString,
    expectedDirectHost,
    clientFactory: () => fake.client,
  })

  const executedSql = fake.calls
    .filter((call) => call.type === 'query')
    .map((call) => call.sql)
  assert.equal(executedSql.filter((sql) => sql === migrationSql).length, 1)
  assert.equal(executedSql.some((sql) => sql.includes('ALTER TABLE game_rounds')), false)
  assert.equal(executedSql.some((sql) => sql.includes('INSERT INTO diamond_wallets')), false)
})

test('does not execute schema.sql in single-migration mode', async () => {
  const fake = createFakeClient()
  await applyDirectMessagingMigration({
    connectionString,
    expectedDirectHost,
    clientFactory: () => fake.client,
  })

  const executedSql = fake.calls
    .filter((call) => call.type === 'query')
    .map((call) => call.sql)
  assert.equal(executedSql.includes(schemaSql), false)
  assert.equal(executedSql.includes(migrationSql), true)
})

test('both migration commands use the same transaction-scoped advisory lock', () => {
  for (const source of [standardMigrationRunnerSource, dedicatedMigrationRunnerSource]) {
    assert.match(source, /import \{ acquireMigrationAdvisoryLock \} from '\.\/migrationAdvisoryLock\.js'/)
    const beginIndex = source.indexOf("await client.query('BEGIN')")
    const lockIndex = source.indexOf('await acquireMigrationAdvisoryLock(client)')
    assert.ok(beginIndex >= 0 && lockIndex > beginIndex)
  }
  assert.ok(
    standardMigrationRunnerSource.indexOf('await acquireMigrationAdvisoryLock(client)') <
      standardMigrationRunnerSource.indexOf("await client.query(await fs.readFile"),
  )
})

test('serializes concurrent dedicated migration attempts', async () => {
  const state = {
    lock: createLockState(),
    applied: false,
    activeMigrations: 0,
    maxActiveMigrations: 0,
    migrationExecutions: 0,
    failNextMigration: false,
  }
  const fakes = []
  const clientFactory = () => {
    const fake = createConcurrentFakeClient(state)
    fakes.push(fake)
    return fake.client
  }

  const results = await Promise.all([
    applyDirectMessagingMigration({ connectionString, expectedDirectHost, clientFactory }),
    applyDirectMessagingMigration({ connectionString, expectedDirectHost, clientFactory }),
  ])
  assert.equal(results.filter((result) => result.status === 'applied').length, 1)
  assert.equal(results.filter((result) => result.status === 'already-applied').length, 1)
  assert.equal(state.migrationExecutions, 1)
  assert.equal(state.maxActiveMigrations, 1)
  assert.equal(fakes.length, 2)
  for (const fake of fakes) {
    assert.equal(fake.calls.filter((call) => call === 'end').length, 1)
  }
})

test('releases the shared lock after rollback so a waiting migration can proceed', async () => {
  const state = {
    lock: createLockState(),
    applied: false,
    activeMigrations: 0,
    maxActiveMigrations: 0,
    migrationExecutions: 0,
    failNextMigration: true,
  }
  const fakes = []
  const clientFactory = () => {
    const fake = createConcurrentFakeClient(state)
    fakes.push(fake)
    return fake.client
  }
  const attempts = await Promise.allSettled([
    applyDirectMessagingMigration({ connectionString, expectedDirectHost, clientFactory }),
    applyDirectMessagingMigration({ connectionString, expectedDirectHost, clientFactory }),
  ])

  assert.equal(attempts.filter((attempt) => attempt.status === 'rejected').length, 1)
  assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1)
  assert.equal(state.migrationExecutions, 1)
  assert.equal(state.maxActiveMigrations, 1)
  assert.equal(fakes.length, 2)
  for (const fake of fakes) {
    assert.equal(fake.calls.filter((call) => call === 'end').length, 1)
  }
})
