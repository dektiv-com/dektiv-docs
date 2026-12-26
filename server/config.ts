export interface Config {
  port: number
  databaseUrl: string
  // The public address of this install, for example https://docs.example.com. No trailing slash.
  baseUrl: string
  production: boolean
  maxUploadBytes: number
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 3000)
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is not set')
  const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '')
  return {
    port,
    databaseUrl,
    baseUrl,
    production: env.NODE_ENV === 'production',
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 25) * 1024 * 1024,
  }
}
