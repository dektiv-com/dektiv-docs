export interface Config {
  port: number
  databaseUrl: string
  // The public address of this install, for example https://docs.example.com. No trailing slash.
  baseUrl: string
  production: boolean
  maxUploadBytes: number
  // Where a comment that mentions @Claude is sent. Null turns the mention off.
  claude: { fireUrl: string; token: string } | null
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 3000)
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is not set')
  const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '')
  const fireUrl = env.CLAUDE_FIRE_URL?.trim()
  const token = env.CLAUDE_FIRE_TOKEN?.trim()
  if (fireUrl && !/^https:\/\//.test(fireUrl) && env.NODE_ENV === 'production') throw new Error('CLAUDE_FIRE_URL must start with https://')
  return {
    port,
    databaseUrl,
    baseUrl,
    production: env.NODE_ENV === 'production',
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 25) * 1024 * 1024,
    claude: fireUrl && token ? { fireUrl, token } : null,
  }
}
