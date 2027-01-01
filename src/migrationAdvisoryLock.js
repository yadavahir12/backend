export async function acquireMigrationAdvisoryLock(client) {
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [74124, 20270101])
}
