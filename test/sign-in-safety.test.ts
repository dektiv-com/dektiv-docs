import { randomBytes, scryptSync } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashPassword, needsRehash, verifyPassword } from '../server/auth.ts'
import { loadConfig } from '../server/config.ts'
import { Client, harness, owner, type Harness } from './helpers.ts'

let h: Harness

beforeAll(async () => {
  h = await harness()
  await owner(h)
})
afterAll(() => h.close())

// A hash as the app wrote it before decision 58: Node's default scrypt cost, and no cost in the text.
function oldHash(password: string): string {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('base64')}$${scryptSync(password.normalize('NFKC'), salt, 64).toString('base64')}`
}

const storedHash = async (email: string) =>
  (await h.ctx.db.query('select password_hash from users where email = $1', [email])).rows[0].password_hash as string

describe('password hashes', () => {
  it('are written with the cost in the text and verify', async () => {
    const hash = await hashPassword('correct horse battery')
    expect(hash).toMatch(/^scrypt\$N=32768,r=8,p=3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/)
    expect(await verifyPassword('correct horse battery', hash)).toBe(true)
    expect(await verifyPassword('correct horse batterY', hash)).toBe(false)
    expect(needsRehash(hash)).toBe(false)
  })

  it('still verify when they were made before the cost was raised', async () => {
    const hash = oldHash('an older password')
    expect(await verifyPassword('an older password', hash)).toBe(true)
    expect(await verifyPassword('another password', hash)).toBe(false)
    expect(needsRehash(hash)).toBe(true)
  })

  it('are refused when the text is not a hash or names a cost out of bounds', async () => {
    const [, , salt, key] = (await hashPassword('x'.repeat(12), { N: 1024, r: 8, p: 1 })).split('$')
    for (const stored of [
      '',
      'x',
      'scrypt$only-two',
      `bcrypt$${salt}$${key}`,
      `scrypt$N=${2 ** 21},r=8,p=1$${salt}$${key}`,
      `scrypt$N=1000,r=8,p=1$${salt}$${key}`,
      `scrypt$N=1024,r=99,p=1$${salt}$${key}`,
      `scrypt$N=1024,r=8,p=1$${salt}$`,
    ]) {
      expect(await verifyPassword('x'.repeat(12), stored), stored.slice(0, 40)).toBe(false)
    }
  })

  it('are replaced at the next sign-in when they are old, and the password still works', async () => {
    await h.ctx.db.query('update users set password_hash = $1 where email = $2', [oldHash('correct horse battery'), 'ada@example.com'])
    const signIn = (password: string) => new Client(h.app).raw('POST', '/api/auth/sign-in', { email: 'ada@example.com', password })

    expect((await signIn('wrong password')).status).toBe(401)
    expect(needsRehash(await storedHash('ada@example.com'))).toBe(true)

    expect((await signIn('correct horse battery')).status).toBe(200)
    const replaced = await storedHash('ada@example.com')
    expect(replaced).toMatch(/^scrypt\$N=32768,r=8,p=3\$/)
    expect((await signIn('correct horse battery')).status).toBe(200)
    expect(await storedHash('ada@example.com')).toBe(replaced)
  })
})

describe("the caller's address for the sign-in limit", () => {
  // Ten failed sign-ins from one address are allowed in 15 minutes. The eleventh is refused.
  const fail = (email: string, headers: Record<string, string>) =>
    new Client(h.app).raw('POST', '/api/auth/sign-in', { email, password: 'wrong password' }, headers)

  it('reads only the header the install names, so a caller cannot choose its own', async () => {
    // X-Forwarded-For changes on every call and makes no difference: the calls count as one address.
    for (let i = 0; i < 10; i += 1) {
      const res = await fail(`a${i}@example.com`, { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': `198.51.100.${i}` })
      expect(res.status).toBe(401)
    }
    expect((await fail('a10@example.com', { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.99' })).status).toBe(429)
    // Another address, as the proxy reports it, is counted on its own.
    expect((await fail('b@example.com', { 'x-real-ip': '203.0.113.8' })).status).toBe(401)
  })

  it('reads no header when the install names none', async () => {
    // The test harness names x-real-ip, as an install behind a proxy would.
    h.ctx.config.clientIpHeader = null
    for (let i = 0; i < 10; i += 1) {
      const res = await fail(`c${i}@example.com`, { 'x-real-ip': `203.0.113.${20 + i}`, 'x-forwarded-for': `198.51.100.${20 + i}` })
      // Earlier tests in this file already used some of the ten, so a refusal may come early. It never comes late.
      expect([401, 429]).toContain(res.status)
    }
    expect((await fail('c10@example.com', { 'x-real-ip': '203.0.113.99', 'x-forwarded-for': '198.51.100.99' })).status).toBe(429)
  })

  it('takes the header name from CLIENT_IP_HEADER', () => {
    const env = { DATABASE_URL: 'postgres://localhost/x' }
    expect(loadConfig(env).clientIpHeader).toBeNull()
    expect(loadConfig({ ...env, CLIENT_IP_HEADER: ' X-Real-IP ' }).clientIpHeader).toBe('x-real-ip')
    expect(() => loadConfig({ ...env, CLIENT_IP_HEADER: 'x real ip' })).toThrow()
  })
})
