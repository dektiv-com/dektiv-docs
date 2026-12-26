import { EventEmitter } from 'node:events'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { Collab } from './collab.ts'

export interface User {
  id: string
  email: string
  name: string
  role: 'owner' | 'member'
  color: string
}

// What changed, so open browsers know what to load again. Ids only, no content.
export interface ChangeEvent {
  type: 'tree' | 'page' | 'database' | 'comments' | 'members'
  id?: string
}

export class Hub {
  private emitter = new EventEmitter().setMaxListeners(0)
  emit(e: ChangeEvent) {
    this.emitter.emit('change', e)
  }
  subscribe(fn: (e: ChangeEvent) => void): () => void {
    this.emitter.on('change', fn)
    return () => this.emitter.off('change', fn)
  }
}

export interface Ctx {
  config: Config
  db: Db
  hub: Hub
  collab: Collab
}
