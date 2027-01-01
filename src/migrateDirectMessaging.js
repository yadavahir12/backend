import { applyDirectMessagingMigration, DIRECT_MESSAGING_MIGRATION } from './directMessagingMigrationRunner.js'

function safeErrorMessage(error) {
  const message = error instanceof Error ? error.message : 'Unknown error'
  return message.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[redacted PostgreSQL URL]')
}

try {
  if (process.argv.length > 2) {
    throw new Error('This command does not accept a migration filename or filesystem path')
  }

  const result = await applyDirectMessagingMigration()
  if (result.status === 'already-applied') {
    console.log(`${DIRECT_MESSAGING_MIGRATION} is already applied; no migration SQL was executed`)
  } else {
    console.log(`Applied ${DIRECT_MESSAGING_MIGRATION}`)
  }
} catch (error) {
  console.error(`Single migration failed: ${safeErrorMessage(error)}`)
  process.exitCode = 1
}
