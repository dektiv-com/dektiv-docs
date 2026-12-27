import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { get, post } from './api.ts'
import { navigate, setState, signedIn } from './store.ts'

function Card({ title, children, intro }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="center-screen">
      <div className="auth-card">
        <div className="brand">
          <img src="/favicon.svg" alt="" width="28" height="28" /> Slate
        </div>
        <h1>{title}</h1>
        {intro && <p className="muted">{intro}</p>}
        {children}
      </div>
    </div>
  )
}

function useSubmit(run: () => Promise<void>) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await run()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { error, busy, submit }
}

async function enter(user: unknown) {
  setState({ user: user as never, setupNeeded: false })
  await signedIn()
  const next = new URLSearchParams(location.search).get('next')
  if (next && next.startsWith('/') && !next.startsWith('//')) location.assign(next)
  else if (location.pathname.startsWith('/invite/') || location.pathname === '/sign-in') navigate('/', { replace: true })
}

export function SignIn() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { error, busy, submit } = useSubmit(async () => enter((await post('/auth/sign-in', { email, password })).user))
  return (
    <Card title="Sign in">
      <form onSubmit={submit}>
        <label>
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          Sign in
        </button>
      </form>
      <p className="muted small">Forgotten your password? Ask an owner for a new sign-in link.</p>
    </Card>
  )
}

export function Setup() {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [workspace, setWorkspace] = useState('')
  const { error, busy, submit } = useSubmit(async () => enter((await post('/auth/setup', { name, email, password, workspace })).user))
  return (
    <Card
      title="Set up Slate"
      intro="Nobody has an account here yet. The first account is the owner: it can make workspaces and invite other people."
    >
      <form onSubmit={submit}>
        <label>
          Your name
          <input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoFocus />
        </label>
        <label>
          Email
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </label>
        <label>
          Password
          <input
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          <span className="muted small">At least 10 characters.</span>
        </label>
        <label>
          Name of the first workspace
          <input value={workspace} onChange={(e) => setWorkspace(e.target.value)} placeholder="Workspace" maxLength={80} />
          <span className="muted small">A workspace is a set of pages with its own members. You can rename it and add more later.</span>
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          Create the account
        </button>
      </form>
    </Card>
  )
}

export function Invite({ token }: { token: string }) {
  const [invite, setInvite] = useState<{ email: string; existing: boolean } | null | undefined>(undefined)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  useEffect(() => {
    get(`/auth/invite/${token}`).then(setInvite, () => setInvite(null))
  }, [token])
  const { error, busy, submit } = useSubmit(async () => enter((await post('/auth/accept-invite', { token, name, password })).user))
  if (invite === undefined) return <div className="center-screen muted">Loading…</div>
  if (invite === null)
    return (
      <Card title="This link no longer works" intro="It has expired or was already used. Ask the person who sent it for a new one.">
        <a className="btn" href="/">
          Go to sign in
        </a>
      </Card>
    )
  return (
    <Card title={invite.existing ? 'Set a new password' : 'Join Slate'} intro={`For ${invite.email}`}>
      <form onSubmit={submit}>
        {!invite.existing && (
          <label>
            Your name
            <input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoFocus />
          </label>
        )}
        <input type="email" value={invite.email} readOnly hidden autoComplete="username" />
        <label>
          Password
          <input
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          <span className="muted small">At least 10 characters.</span>
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          {invite.existing ? 'Save and sign in' : 'Join'}
        </button>
      </form>
    </Card>
  )
}
