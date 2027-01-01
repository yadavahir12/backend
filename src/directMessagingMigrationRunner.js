import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'
import { acquireMigrationAdvisoryLock } from './migrationAdvisoryLock.js'

export const DIRECT_MESSAGING_MIGRATION = '20270101_add_direct_messaging.sql'

const migrationDirectory = new URL('../migrations/', import.meta.url)

const directMessagingTables = [
  'direct_conversations',
  'direct_conversation_participants',
  'direct_messages',
  'direct_message_attachments',
]

const directMessagingIndexes = [
  'direct_conversation_participants_user_idx',
  'direct_messages_conversation_created_idx',
  'direct_messages_unread_idx',
  'direct_message_attachments_conversation_idx',
]

const directMessagingFunctions = [
  'enforce_direct_conversation_participant_pair',
  'enforce_exactly_two_direct_conversation_participants',
]

const directMessagingTriggers = [
  'direct_conversation_participant_pair',
  'direct_conversation_exact_participants',
  'direct_participants_exact_count',
]

const providerDirectEndpointPatterns = [
  /^ep-[a-z0-9-]+(?:\.c-[a-z0-9-]+)?\.[a-z0-9-]+\.aws\.neon\.tech$/,
  /^db\.[a-z0-9]{20}\.supabase\.co$/,
  /^dpg-[a-z0-9-]+\.[a-z0-9-]+-postgres\.render\.com$/,
]

const usersIdSql = `
  SELECT c.relkind,
         a.atttypid = 'uuid'::regtype AS id_is_uuid,
         a.attnotnull AS id_is_not_null,
         EXISTS (
           SELECT 1
           FROM pg_index i
           WHERE i.indrelid = c.oid
             AND i.indisunique
             AND i.indisvalid
             AND i.indisready
             AND i.indpred IS NULL
             AND i.indexprs IS NULL
             AND i.indnkeyatts = 1
             AND i.indkey[0] = a.attnum
         ) AS id_is_unique
  FROM pg_class c
  JOIN pg_attribute a ON a.attrelid = c.oid
  WHERE c.oid = to_regclass('users')
    AND a.attname = 'id'
    AND a.attnum > 0
    AND NOT a.attisdropped
`

const existingObjectsSql = `
  SELECT 'relation' AS object_type, c.relname AS object_name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema()
    AND c.relname = ANY($1::text[])
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  UNION ALL
  SELECT 'index', c.relname
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema()
    AND c.relname = ANY($2::text[])
    AND c.relkind IN ('i', 'I')
  UNION ALL
  SELECT 'function', p.proname
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = current_schema()
    AND p.proname = ANY($3::text[])
  UNION ALL
  SELECT 'trigger', t.tgname
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema()
    AND t.tgname = ANY($4::text[])
    AND NOT t.tgisinternal
`

const schemaValidationSql = `
  WITH expected_columns(table_name, column_name, udt_name, is_nullable) AS (
    VALUES
      ('direct_conversations', 'id', 'uuid', 'NO'),
      ('direct_conversations', 'user_a_id', 'uuid', 'NO'),
      ('direct_conversations', 'user_b_id', 'uuid', 'NO'),
      ('direct_conversations', 'created_at', 'timestamptz', 'NO'),
      ('direct_conversations', 'updated_at', 'timestamptz', 'NO'),
      ('direct_conversation_participants', 'conversation_id', 'uuid', 'NO'),
      ('direct_conversation_participants', 'user_id', 'uuid', 'NO'),
      ('direct_conversation_participants', 'joined_at', 'timestamptz', 'NO'),
      ('direct_messages', 'id', 'uuid', 'NO'),
      ('direct_messages', 'conversation_id', 'uuid', 'NO'),
      ('direct_messages', 'sender_id', 'uuid', 'NO'),
      ('direct_messages', 'client_message_id', 'uuid', 'NO'),
      ('direct_messages', 'text', 'text', 'NO'),
      ('direct_messages', 'created_at', 'timestamptz', 'NO'),
      ('direct_messages', 'delivered_at', 'timestamptz', 'YES'),
      ('direct_messages', 'read_at', 'timestamptz', 'YES'),
      ('direct_messages', 'deleted_at', 'timestamptz', 'YES'),
      ('direct_messages', 'reply_to_message_id', 'uuid', 'YES'),
      ('direct_message_attachments', 'id', 'uuid', 'NO'),
      ('direct_message_attachments', 'message_id', 'uuid', 'NO'),
      ('direct_message_attachments', 'conversation_id', 'uuid', 'NO'),
      ('direct_message_attachments', 'content_type', 'text', 'NO'),
      ('direct_message_attachments', 'byte_size', 'int4', 'NO'),
      ('direct_message_attachments', 'content', 'bytea', 'NO'),
      ('direct_message_attachments', 'created_at', 'timestamptz', 'NO')
  ),
  expected_defaults(table_name, column_name, default_expression) AS (
    VALUES
      ('direct_conversations', 'created_at', 'now'),
      ('direct_conversations', 'updated_at', 'now'),
      ('direct_conversation_participants', 'joined_at', 'now'),
      ('direct_messages', 'text', $$''::text$$),
      ('direct_messages', 'created_at', 'now'),
      ('direct_message_attachments', 'created_at', 'now')
  ),
  required_indexes(index_name, table_name, key_names, descending_keys, nulls_first_keys, predicate_definition) AS (
    VALUES
      ('direct_conversation_participants_user_idx', 'direct_conversation_participants', ARRAY['user_id', 'conversation_id']::text[], ARRAY[false, false]::boolean[], ARRAY[false, false]::boolean[], NULL::text),
      ('direct_messages_conversation_created_idx', 'direct_messages', ARRAY['conversation_id', 'created_at', 'id']::text[], ARRAY[false, true, true]::boolean[], ARRAY[false, true, true]::boolean[], NULL::text),
      ('direct_messages_unread_idx', 'direct_messages', ARRAY['conversation_id', 'read_at']::text[], ARRAY[false, false]::boolean[], ARRAY[false, false]::boolean[], 'read_atisnullanddeleted_atisnull'),
      ('direct_message_attachments_conversation_idx', 'direct_message_attachments', ARRAY['conversation_id', 'id']::text[], ARRAY[false, false]::boolean[], ARRAY[false, false]::boolean[], NULL::text)
  ),
  required_triggers(trigger_name, table_name, function_name, trigger_type, is_deferrable, is_initially_deferred, update_columns, is_constraint_trigger) AS (
    VALUES
      ('direct_conversation_participant_pair', 'direct_conversation_participants', 'enforce_direct_conversation_participant_pair', 23, false, false, true, false),
      ('direct_conversation_exact_participants', 'direct_conversations', 'enforce_exactly_two_direct_conversation_participants', 21, true, true, false, true),
      ('direct_participants_exact_count', 'direct_conversation_participants', 'enforce_exactly_two_direct_conversation_participants', 29, true, true, false, true)
  ),
  required_constraint_counts(table_name, expected_count) AS (
    VALUES
      ('direct_conversations', 5),
      ('direct_conversation_participants', 3),
      ('direct_messages', 8),
      ('direct_message_attachments', 6)
  ),
  expected_constraints(table_name, definition, alternate_definition) AS (
    VALUES
      ('direct_conversations', 'primarykeyid', NULL::text),
      ('direct_conversations', 'foreignkeyuser_a_idreferencesusersidondeletecascade', NULL::text),
      ('direct_conversations', 'foreignkeyuser_b_idreferencesusersidondeletecascade', NULL::text),
      ('direct_conversations', 'checkuser_a_id<user_b_id', NULL::text),
      ('direct_conversations', 'uniqueuser_a_id,user_b_id', NULL::text),
      ('direct_conversation_participants', 'primarykeyconversation_id,user_id', NULL::text),
      ('direct_conversation_participants', 'foreignkeyconversation_idreferencesdirect_conversationsidondeletecascade', NULL::text),
      ('direct_conversation_participants', 'foreignkeyuser_idreferencesusersidondeletecascade', NULL::text),
      ('direct_messages', 'primarykeyid', NULL::text),
      ('direct_messages', 'foreignkeyconversation_idreferencesdirect_conversationsidondeletecascade', NULL::text),
      ('direct_messages', 'foreignkeysender_idreferencesusersid', NULL::text),
      ('direct_messages', 'checklengthtext<=2000', NULL::text),
      ('direct_messages', 'checkread_atisnullordelivered_atisnotnull', NULL::text),
      ('direct_messages', 'uniqueid,conversation_id', NULL::text),
      ('direct_messages', 'uniquesender_id,client_message_id', NULL::text),
      ('direct_messages', 'foreignkeyreply_to_message_id,conversation_idreferencesdirect_messagesid,conversation_id', NULL::text),
      ('direct_message_attachments', 'primarykeyid', NULL::text),
      ('direct_message_attachments', 'uniquemessage_id', NULL::text),
      ('direct_message_attachments', $$checkcontent_typein'image/png','image/jpeg','image/webp'$$, $$checkcontent_type=anyarray['image/png'::text,'image/jpeg'::text,'image/webp'::text]$$),
      ('direct_message_attachments', 'checkbyte_sizebetween1and1048576', 'checkbyte_size>=1andbyte_size<=1048576'),
      ('direct_message_attachments', 'checkoctet_lengthcontent=byte_size', NULL::text),
      ('direct_message_attachments', 'foreignkeymessage_id,conversation_idreferencesdirect_messagesid,conversation_idondeletecascade', NULL::text)
  ),
  expected_function_sources(function_name, source) AS (
    SELECT expected.function_name, expected.source
    FROM jsonb_to_recordset($2::jsonb) AS expected(function_name text, source text)
  ),
  actual_constraints AS (
    SELECT c.relname AS table_name,
           regexp_replace(
             regexp_replace(lower(pg_get_constraintdef(con.oid)), '[[:space:]()"]', '', 'g'),
             '[a-z_][a-z0-9_]*\\.',
             '',
             'g'
           ) AS definition
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = ANY($1::text[])
      AND con.contype IN ('p', 'f', 'u', 'c')
      AND con.convalidated
  )
  SELECT
    (SELECT count(*) = 4
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema()
       AND c.relname = ANY($1::text[])
       AND c.relkind IN ('r', 'p')) AS tables_complete,
    (SELECT count(*) = 25
     FROM expected_columns e
     JOIN information_schema.columns c
       ON c.table_schema = current_schema()
      AND c.table_name = e.table_name
      AND c.column_name = e.column_name
      AND c.udt_name = e.udt_name
      AND c.is_nullable = e.is_nullable) AS columns_complete,
    (SELECT count(*) = 25
     FROM information_schema.columns c
     WHERE c.table_schema = current_schema()
       AND c.table_name = ANY($1::text[])) AS column_sets_complete,
    (SELECT count(*) = 6
     FROM expected_defaults e
     JOIN information_schema.columns c
       ON c.table_schema = current_schema()
      AND c.table_name = e.table_name
      AND c.column_name = e.column_name
      AND regexp_replace(lower(coalesce(c.column_default, '')), '[[:space:]()]', '', 'g')
          = e.default_expression) AS defaults_complete,
    (SELECT count(*) = 6
     FROM information_schema.columns c
     WHERE c.table_schema = current_schema()
       AND c.table_name = ANY($1::text[])
       AND c.column_default IS NOT NULL) AS default_sets_complete,
    (SELECT count(*) = 4
     FROM required_indexes r
     JOIN pg_class table_class ON table_class.relname = r.table_name
     JOIN pg_namespace n ON n.oid = table_class.relnamespace
     JOIN pg_index i ON i.indrelid = table_class.oid
     JOIN pg_class index_class ON index_class.oid = i.indexrelid
     JOIN pg_am am ON am.oid = index_class.relam
     WHERE n.nspname = current_schema()
       AND index_class.relname = r.index_name
       AND index_class.relkind = 'i'
       AND am.amname = 'btree'
       AND i.indisvalid
       AND i.indisready
       AND i.indnatts = cardinality(r.key_names)
       AND i.indnkeyatts = cardinality(r.key_names)
       AND NOT i.indisunique
       AND r.key_names = ARRAY(
         SELECT a.attname::text
         FROM generate_series(0, i.indnkeyatts - 1) AS key_column(key_position)
         LEFT JOIN pg_attribute a
           ON a.attrelid = i.indrelid
          AND a.attnum = i.indkey[key_column.key_position]
         ORDER BY key_column.key_position
       )
       AND r.descending_keys = ARRAY(
         SELECT (i.indoption[key_column.key_position] & 1) <> 0
         FROM generate_series(0, i.indnkeyatts - 1) AS key_column(key_position)
         ORDER BY key_column.key_position
       )
       AND r.nulls_first_keys = ARRAY(
         SELECT (i.indoption[key_column.key_position] & 2) <> 0
         FROM generate_series(0, i.indnkeyatts - 1) AS key_column(key_position)
         ORDER BY key_column.key_position
       )
       AND (
         (r.predicate_definition IS NULL AND i.indpred IS NULL)
         OR (
           r.predicate_definition IS NOT NULL
           AND i.indpred IS NOT NULL
           AND regexp_replace(lower(pg_get_expr(i.indpred, i.indrelid)), '[[:space:]()]', '', 'g')
               = r.predicate_definition
         )
       )) AS indexes_complete,
    ((SELECT count(*) = 22 FROM actual_constraints)
     AND
     (SELECT count(*) = 22
      FROM expected_constraints e
      WHERE EXISTS (
        SELECT 1
        FROM actual_constraints a
        WHERE a.table_name = e.table_name
          AND (a.definition = e.definition OR a.definition = e.alternate_definition)
      ))) AS constraints_complete,
    (SELECT count(*) = 2
     FROM expected_function_sources e
     JOIN pg_proc p ON p.proname = e.function_name
                   AND regexp_replace(p.prosrc, '^[[:space:]]+|[[:space:]]+$', '', 'g') = e.source
     JOIN pg_namespace n ON n.oid = p.pronamespace
     JOIN pg_language l ON l.oid = p.prolang
     WHERE n.nspname = current_schema()
       AND p.pronargs = 0
       AND p.prorettype = 'trigger'::regtype
       AND l.lanname = 'plpgsql'
       AND NOT p.prosecdef) AS functions_complete,
    (SELECT count(*) = 4
     FROM (
       SELECT r.table_name
       FROM required_constraint_counts r
       LEFT JOIN pg_class c ON c.relname = r.table_name
       LEFT JOIN pg_namespace n ON n.oid = c.relnamespace
                                AND n.nspname = current_schema()
       LEFT JOIN pg_constraint con ON con.conrelid = c.oid
                                  AND con.contype IN ('p', 'f', 'u', 'c')
                                  AND con.convalidated
       WHERE n.nspname = current_schema()
       GROUP BY r.table_name, r.expected_count
       HAVING count(con.oid) = r.expected_count
     ) verified_constraints) AS constraint_counts_complete,
    (SELECT count(*) = 3
     FROM required_triggers r
     JOIN pg_class c ON c.relname = r.table_name
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname = r.trigger_name
     JOIN pg_proc p ON p.oid = t.tgfoid AND p.proname = r.function_name
     WHERE n.nspname = current_schema()
       AND NOT t.tgisinternal
       AND t.tgenabled = 'O'
       AND t.tgtype = r.trigger_type
       AND t.tgdeferrable = r.is_deferrable
       AND t.tginitdeferred = r.is_initially_deferred
       AND t.tgqual IS NULL
       AND (
         (NOT r.update_columns AND cardinality(t.tgattr::smallint[]) = 0)
         OR (
           r.update_columns
           AND cardinality(t.tgattr::smallint[]) = 2
           AND t.tgattr::smallint[] @> ARRAY[
             (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'conversation_id'),
             (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'user_id')
           ]::smallint[]
         )
       )
       AND (
         (r.is_constraint_trigger AND t.tgconstraint <> 0)
         OR (NOT r.is_constraint_trigger AND t.tgconstraint = 0)
       )) AS triggers_complete
`

export function validateDirectMessagingMigrationName(name, migrationFiles) {
  if (name !== DIRECT_MESSAGING_MIGRATION) {
    throw new Error(`Only ${DIRECT_MESSAGING_MIGRATION} may be selected`)
  }
  if (!Array.isArray(migrationFiles) || !migrationFiles.includes(name)) {
    throw new Error(`Migration file is missing from the repository: ${DIRECT_MESSAGING_MIGRATION}`)
  }
}

function assertDirectConnection(connectionString, expectedDirectHost) {
  let url
  try {
    url = new URL(connectionString)
  } catch {
    throw new Error('DATABASE_URL_UNPOOLED must be a PostgreSQL connection URL')
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL_UNPOOLED must be a PostgreSQL connection URL')
  }
  if (!expectedDirectHost || url.hostname.toLowerCase() !== expectedDirectHost.toLowerCase()) {
    throw new Error('DATABASE_URL_UNPOOLED hostname must match DATABASE_URL_UNPOOLED_HOST')
  }
  const hostname = url.hostname.toLowerCase()
  const port = Number(url.port || 5432)
  if (/pooler|pgbouncer|transaction/.test(hostname) || [6432, 6543].includes(port)) {
    throw new Error('Use a direct PostgreSQL connection, not a pooled connection')
  }
  if (
    port !== 5432 ||
    !providerDirectEndpointPatterns.some((pattern) => pattern.test(hostname))
  ) {
    throw new Error('DATABASE_URL_UNPOOLED is not a recognized provider-direct endpoint')
  }
}

async function validateUsersTable(client) {
  const result = await client.query(usersIdSql)
  const userId = result.rows[0]
  if (
    !userId ||
    !['r', 'p'].includes(userId.relkind) ||
    userId.id_is_uuid !== true ||
    userId.id_is_not_null !== true ||
    userId.id_is_unique !== true
  ) {
    throw new Error('Required users table with a non-null, unique UUID id column was not found')
  }
}

async function findExistingDirectMessagingObjects(client) {
  const result = await client.query(existingObjectsSql, [
    directMessagingTables,
    directMessagingIndexes,
    directMessagingFunctions,
    directMessagingTriggers,
  ])
  return result.rows
}

function getExpectedFunctionSources(migrationSql) {
  return directMessagingFunctions.map((functionName) => {
    const functionSql = new RegExp(
      `CREATE OR REPLACE FUNCTION\\s+${functionName}\\s*\\(\\)\\s+RETURNS\\s+trigger\\s+LANGUAGE\\s+plpgsql\\s+AS\\s+\\$\\$([\\s\\S]*?)\\$\\$;`,
      'i',
    ).exec(migrationSql)
    if (!functionSql) {
      throw new Error(`Expected trigger function is missing from ${DIRECT_MESSAGING_MIGRATION}`)
    }
    return { function_name: functionName, source: functionSql[1].trim() }
  })
}

async function getFailedSchemaChecks(client, expectedFunctionSources) {
  const result = await client.query(schemaValidationSql, [
    directMessagingTables,
    JSON.stringify(expectedFunctionSources),
  ])
  const validation = result.rows[0]
  if (!validation) return ['validation_result_missing']
  return Object.entries(validation)
    .filter(([, value]) => value !== true)
    .map(([checkName]) => checkName)
}

export async function applyDirectMessagingMigration({
  connectionString = process.env.DATABASE_URL_UNPOOLED,
  expectedDirectHost = process.env.DATABASE_URL_UNPOOLED_HOST,
  migrationName = DIRECT_MESSAGING_MIGRATION,
  clientFactory = (options) => new pg.Client(options),
} = {}) {
  const migrationFiles = await readdir(migrationDirectory)
  validateDirectMessagingMigrationName(migrationName, migrationFiles)

  if (!connectionString) {
    throw new Error('Set DATABASE_URL_UNPOOLED to a direct PostgreSQL connection')
  }
  if (!expectedDirectHost) {
    throw new Error('Set DATABASE_URL_UNPOOLED_HOST to the provider-confirmed direct endpoint hostname')
  }
  assertDirectConnection(connectionString, expectedDirectHost)

  const migrationSql = await readFile(new URL(migrationName, migrationDirectory), 'utf8')
  const expectedFunctionSources = getExpectedFunctionSources(migrationSql)
  const client = clientFactory({ connectionString, connectionTimeoutMillis: 10000 })
  let transactionStarted = false

  try {
    await client.connect()
    await client.query('BEGIN')
    transactionStarted = true
    await acquireMigrationAdvisoryLock(client)
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    )

    const appliedResult = await client.query(
      'SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE name = $1) AS applied',
      [migrationName],
    )
    if (appliedResult.rows[0]?.applied) {
      const failedChecks = await getFailedSchemaChecks(client, expectedFunctionSources)
      if (failedChecks.length > 0) {
        throw new Error(
          `Migration is recorded as applied, but its schema is incomplete or incompatible. Failed validation checks: ${failedChecks.join(', ')}`,
        )
      }
      await client.query('COMMIT')
      transactionStarted = false
      return { status: 'already-applied', migrationName }
    }

    await validateUsersTable(client)

    const existingObjects = await findExistingDirectMessagingObjects(client)
    if (existingObjects.length > 0) {
      const names = [...new Set(existingObjects.map((object) => object.object_name))].join(', ')
      throw new Error(
        `Unrecorded direct messaging objects already exist (${names}); inspect and reconcile them before retrying`,
      )
    }

    await client.query(migrationSql)
    const failedChecks = await getFailedSchemaChecks(client, expectedFunctionSources)
    if (failedChecks.length > 0) {
      throw new Error(
        `Direct messaging migration did not produce the expected schema. Failed validation checks: ${failedChecks.join(', ')}`,
      )
    }

    await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migrationName])
    await client.query('COMMIT')
    transactionStarted = false
    return { status: 'applied', migrationName }
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK')
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'Migration failed and the transaction rollback also failed',
        )
      }
    }
    throw error
  } finally {
    await client.end()
  }
}
