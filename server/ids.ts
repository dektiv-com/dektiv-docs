import { createHash, randomBytes } from 'node:crypto'

export const newId = () => randomBytes(12).toString('hex')
export const newToken = (prefix = '') => prefix + randomBytes(32).toString('base64url')
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
