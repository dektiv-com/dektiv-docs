export interface Config {
  port: number
  databaseUrl: string
  // The public address of this install, for example https://docs.example.com. No trailing slash.
  baseUrl: string
  production: boolean
  // The lower-case name of the request header in which this install's proxy gives the caller's address, such as
  // x-real-ip. Null when no proxy is in front: the address of the connection is used.
  clientIpHeader: string | null
  maxUploadBytes: number
  // Where a comment that mentions @Claude is sent. Null turns the mention off.
  claude: { fireUrl: string; token: string } | null
  // The id of a public link that is this install's front page for visitors who are not signed in. Null for none.
  publicHome: string | null
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 3000)
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is not set')
  const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '')
  const fireUrl = env.CLAUDE_FIRE_URL?.trim()
  const token = env.CLAUDE_FIRE_TOKEN?.trim()
  if (fireUrl && !/^https:\/\//.test(fireUrl) && env.NODE_ENV === 'production') throw new Error('CLAUDE_FIRE_URL must start with https://')
  const clientIpHeader = env.CLIENT_IP_HEADER?.trim().toLowerCase() || null
  if (clientIpHeader && !/^[a-z0-9-]+$/.test(clientIpHeader)) throw new Error('CLIENT_IP_HEADER must be the name of a request header')
  return {
    port,
    databaseUrl,
    baseUrl,
    production: env.NODE_ENV === 'production',
    clientIpHeader,
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 25) * 1024 * 1024,
    claude: fireUrl && token ? { fireUrl, token } : null,
    publicHome: /^[0-9a-f]{16,}$/.test(env.PUBLIC_HOME?.trim() ?? '') ? env.PUBLIC_HOME!.trim() : null,
  }
}
