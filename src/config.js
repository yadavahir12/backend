import { z } from 'zod'

const schema = z.object({
  PORT: z.coerce.number().default(4000),
  CLIENT_URL: z.string().default('http://127.0.0.1:5173'),
  DATABASE_URL: z.string().optional(),
  FIREBASE_SERVICE_ACCOUNT_JSON: z.string().optional(),
  TURN_URL: z.string().optional(),
  TURN_SHARED_SECRET: z.string().optional(),
  TURN_CREDENTIAL_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
  JWT_SECRET: z.string().min(16).default('development-only-change-me-please'),
  DEMO_MODE: z.enum(['true', 'false']).default('false'),
  OWNER_EMAIL: z.string().optional(),
})

export const config = schema.parse(process.env)
export const demoMode = config.DEMO_MODE === 'true' || !config.DATABASE_URL
