import { useEffect, useState, type FormEvent } from 'react'
import { del, get, patch, post, put } from './api.ts'
import { newWorkspace, WorkspaceTile } from './Sidebar.tsx'
import { loadMembers, loadWorkspaces, navigate, setState, useLive, useStore, type Member, type Workspace } from './store.ts'
import { Avatar, guard, timeAgo, toast } from './ui.tsx'

const SECTIONS = [
  ['account', 'My account'],
  ['workspaces', 'Workspaces'],
  ['members', 'Members'],
  ['connections', 'Connect AI apps'],
] as const

export function Settings({ section }: { section: string }) {
  useEffect(() => {
    document.title = 'Settings · Slate'
  }, [])
  return (
    <div className="page-scroll">
      <div className="page-body">
        <h1>Settings</h1>
        <div className="tabs" role="tablist">
          {SECTIONS.map(([id, label]) => (
            <button
              type="button"
              key={id}
              role="tab"
              aria-selected={section === id}
              className={`tab ${section === id ? 'active' : ''}`}
              onClick={() => navigate(`/settings/${id}`)}
            >
              {label}
            </button>
          ))}
        </div>
        {section === 'workspaces' ? (
          <Workspaces />
        ) : section === 'members' ? (
          <Members />
        ) : section === 'connections' ? (
          <Connections />
        ) : (
          <Account />
        )}
      </div>
    </div>
  )
}

const COLORS = ['#4f7cff', '#e0603c', '#2e9e6b', '#b254d6', '#d49a1c', '#d6457f', '#1c9aa8', '#6b7280']

function Account() {
  const user = useStore((s) => s.user)!
  const [name, setName] = useState(user.name)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const saveProfile = async (body: Record<string, string>) => {
    if ((await guard(patch('/me', body))) === undefined) return
    setState({ user: { ...user, ...body } })
    loadMembers()
    toast('Saved')
  }
  const changePassword = async (e: FormEvent) => {
    e.preventDefault()
    if ((await guard(patch('/me', { currentPassword: current, password: next }))) === undefined) return
    setCurrent('')
    setNext('')
    toast('Password changed. Other devices were signed out.')
  }
  return (
    <div className="settings">
      <section>
        <h2>Profile</h2>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            saveProfile({ name })
          }}
        >
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label>
            Email
            <input value={user.email} readOnly disabled />
          </label>
          <div>
            <span className="label">Cursor colour, shown to others while you type</span>
            <div className="swatches">
              {COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  className={`color-dot ${user.color === c ? 'on' : ''}`}
                  style={{ background: c }}
                  aria-label={`Colour ${c}`}
                  onClick={() => saveProfile({ color: c })}
                />
              ))}
            </div>
          </div>
          <button className="btn primary">Save</button>
        </form>
      </section>
      <section>
        <h2>Password</h2>
        <form className="form" onSubmit={changePassword}>
          <input type="email" value={user.email} readOnly hidden autoComplete="username" />
          <label>
            Current password
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
          </label>
          <label>
            New password
            <input
              type="password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              autoComplete="new-password"
              minLength={10}
              required
            />
            <span className="muted small">At least 10 characters.</span>
          </label>
          <button className="btn">Change password</button>
        </form>
      </section>
    </div>
  )
}

function Workspaces() {
  const user = useStore((s) => s.user)!
  const workspaces = useStore((s) => s.workspaces)
  const members = useStore((s) => s.members)
  const isOwner = user.role === 'owner'
  return (
    <div className="settings">
      <section>
        <h2>Workspaces</h2>
        <p className="muted small">
          A workspace is a set of pages with its own members. Someone who is not in a workspace cannot see it, search it or open its pages.
          Owners can open every workspace.
        </p>
        {workspaces.map((w) => (
          <WorkspaceCard key={w.id} workspace={w} members={members} isOwner={isOwner} only={workspaces.length === 1} />
        ))}
        {workspaces.length === 0 && <p className="muted">You are not in a workspace yet.</p>}
        {isOwner ? (
          <button type="button" className="btn primary" onClick={newWorkspace}>
            New workspace
          </button>
        ) : (
          <p className="muted">Only an owner can make or change a workspace.</p>
        )}
      </section>
    </div>
  )
}

function WorkspaceCard({
  workspace,
  members,
  isOwner,
  only,
}: {
  workspace: Workspace
  members: Member[]
  isOwner: boolean
  only: boolean
}) {
  const [name, setName] = useState(workspace.name)
  const [icon, setIcon] = useState(workspace.icon ?? '')
  useEffect(() => {
    setName(workspace.name)
    setIcon(workspace.icon ?? '')
  }, [workspace.name, workspace.icon])
  const people = members.filter((m) => !m.deactivated_at)
  const inside = (m: Member) => m.role === 'owner' || workspace.memberIds.includes(m.id)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if ((await guard(patch(`/workspaces/${workspace.id}`, { name, icon: icon.trim() || null }))) === undefined) return
    await loadWorkspaces()
    toast('Saved')
  }
  return (
    <div className="workspace-card">
      <div className="workspace-card-head">
        <WorkspaceTile workspace={{ id: workspace.id, name, icon: icon.trim() || null }} size={32} />
        {isOwner ? (
          <form className="inline-form grow" onSubmit={save}>
            <input
              className="icon-input"
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              maxLength={8}
              placeholder="🙂"
              aria-label={`Emoji for ${workspace.name}`}
              title="An emoji shown beside the name. Leave empty to show the first letter."
            />
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required aria-label="Workspace name" />
            <button className="btn small" disabled={name.trim() === workspace.name && icon.trim() === (workspace.icon ?? '')}>
              Save
            </button>
            <button
              type="button"
              className="btn small danger"
              disabled={only}
              title={only ? 'This is the only workspace.' : 'Only an empty workspace can be deleted.'}
              onClick={async () => {
                if (!confirm(`Delete the workspace “${workspace.name}”? This works only when it has no pages, also none in its trash.`))
                  return
                if ((await guard(del(`/workspaces/${workspace.id}`))) === undefined) return
                await loadWorkspaces()
                toast('Workspace deleted')
              }}
            >
              Delete
            </button>
          </form>
        ) : (
          <strong className="grow">{workspace.name}</strong>
        )}
      </div>
      <div className="workspace-people">
        <span className="label">Who can open it</span>
        {people.map((m) => (
          <label key={m.id} className="check-row">
            <input
              type="checkbox"
              checked={inside(m)}
              disabled={!isOwner || m.role === 'owner'}
              onChange={async (e) => {
                await guard(put(`/workspaces/${workspace.id}/members/${m.id}`, { on: e.target.checked }))
                loadWorkspaces()
              }}
            />
            <Avatar name={m.name} color={m.color} size={20} />
            <span>
              {m.name} {m.role === 'owner' && <span className="muted small">owner, opens every workspace</span>}
            </span>
          </label>
        ))}
      </div>
    </div>
  )
}

function Members() {
  const user = useStore((s) => s.user)!
  const workspaces = useStore((s) => s.workspaces)
  const current = useStore((s) => s.workspaceId)
  const [joins, setJoins] = useState<string[] | null>(null)
  // A new member joins the workspace on screen unless the owner ticks others.
  const chosen = joins ?? (current ? [current] : [])
  const [data, setData] = useState<{
    members: Member[]
    invites: Array<{ id: string; email: string; role: string; expires_at: string }>
  } | null>(null)
  const [email, setEmail] = useState('')
  const [link, setLink] = useState<{ email: string; link: string } | null>(null)
  useLive('members', undefined, () => get('/members'), setData, [])
  const isOwner = user.role === 'owner'
  const invite = async (address: string, role = 'member') => {
    const r = await guard(post('/invites', { email: address, role, workspaceIds: chosen }))
    if (r) setLink({ email: address, link: r.link })
  }
  return (
    <div className="settings">
      <section>
        <h2>People</h2>
        <div className="table-list">
          {data?.members.map((m) => (
            <div key={m.id} className={`member-row ${m.deactivated_at ? 'off' : ''}`}>
              <Avatar name={m.name} color={m.color} size={28} />
              <div className="grow">
                <div>
                  {m.name} {m.id === user.id && <span className="muted small">(you)</span>}
                </div>
                <div className="muted small">
                  {m.email}
                  {workspaces.length > 1 &&
                    ` · ${
                      m.role === 'owner'
                        ? 'every workspace'
                        : workspaces
                            .filter((w) => m.workspace_ids.includes(w.id))
                            .map((w) => w.name)
                            .join(', ') || 'no workspace'
                    }`}
                </div>
              </div>
              <span className="tag">{m.deactivated_at ? 'Removed' : m.role === 'owner' ? 'Owner' : 'Member'}</span>
              {isOwner && m.id !== user.id && (
                <>
                  {!m.deactivated_at && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => guard(patch(`/members/${m.id}`, { role: m.role === 'owner' ? 'member' : 'owner' }))}
                    >
                      Make {m.role === 'owner' ? 'member' : 'owner'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => invite(m.email, m.role)}
                    title="Makes a link that lets them set a new password"
                  >
                    Reset link
                  </button>
                  <button
                    type="button"
                    className={`btn small ${m.deactivated_at ? '' : 'danger'}`}
                    onClick={() => {
                      if (
                        !m.deactivated_at &&
                        !confirm(`Remove ${m.name}? They are signed out everywhere and cannot sign in. Their pages and comments stay.`)
                      )
                        return
                      guard(patch(`/members/${m.id}`, { active: !!m.deactivated_at }))
                    }}
                  >
                    {m.deactivated_at ? 'Let back in' : 'Remove'}
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      </section>
      {isOwner ? (
        <section>
          <h2>Invite someone</h2>
          <p className="muted small">
            This makes a link that works once, for seven days. No email is sent: copy the link and send it yourself.
          </p>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault()
              invite(email).then(() => setEmail(''))
            }}
          >
            <input
              type="email"
              placeholder="name@example.com"
              aria-label="Email to invite"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <button className="btn primary">Make invite link</button>
          </form>
          {workspaces.length > 1 && (
            <fieldset className="join-list">
              <legend className="label">Workspaces they join</legend>
              {workspaces.map((w) => (
                <label key={w.id} className="check-row">
                  <input
                    type="checkbox"
                    checked={chosen.includes(w.id)}
                    onChange={(e) => setJoins(e.target.checked ? [...chosen, w.id] : chosen.filter((id) => id !== w.id))}
                  />
                  {w.name}
                </label>
              ))}
              <span className="muted small">Change this later under Workspaces.</span>
            </fieldset>
          )}
          {link && (
            <div className="notice">
              <div>
                Link for <strong>{link.email}</strong>. It is shown only now.
              </div>
              <div className="copy-row">
                <input readOnly value={link.link} onFocus={(e) => e.target.select()} aria-label="Invite link" />
                <button
                  type="button"
                  className="btn small"
                  onClick={() => navigator.clipboard.writeText(link.link).then(() => toast('Link copied'))}
                >
                  Copy
                </button>
              </div>
            </div>
          )}
          {data && data.invites.length > 0 && (
            <>
              <h3>Waiting to join</h3>
              {data.invites.map((i) => (
                <div key={i.id} className="member-row">
                  <div className="grow">
                    {i.email} <span className="muted small">link ends {new Date(i.expires_at).toLocaleDateString('en-GB')}</span>
                  </div>
                  <button type="button" className="btn small" onClick={() => guard(del(`/invites/${i.id}`))}>
                    Cancel
                  </button>
                </div>
              ))}
            </>
          )}
        </section>
      ) : (
        <p className="muted">Only an owner can invite or remove people.</p>
      )}
    </div>
  )
}

interface ConnectionData {
  mcpUrl: string
  tokens: Array<{ id: string; name: string; created_at: string; last_used_at: string | null }>
  apps: Array<{ id: string; name: string; scope: string; created_at: string; last_used_at: string | null }>
}

function Connections() {
  const [data, setData] = useState<ConnectionData | null>(null)
  const [name, setName] = useState('')
  const [fresh, setFresh] = useState<string | null>(null)
  const load = () => get<ConnectionData>('/connections').then(setData)
  useEffect(() => void load(), [])
  if (!data) return null
  const used = (t: { last_used_at: string | null }) => (t.last_used_at ? `last used ${timeAgo(t.last_used_at)}` : 'never used')
  return (
    <div className="settings">
      <section>
        <h2>MCP server</h2>
        <p>
          An AI app such as Claude can read and edit your workspaces as you, through the Model Context Protocol. Add this address as a
          custom connector in the app, then approve it on the page that opens.
        </p>
        <div className="copy-row">
          <input readOnly value={data.mcpUrl} onFocus={(e) => e.target.select()} aria-label="MCP server address" />
          <button
            type="button"
            className="btn small"
            onClick={() => navigator.clipboard.writeText(data.mcpUrl).then(() => toast('Address copied'))}
          >
            Copy
          </button>
        </div>
        <p className="muted small">
          A connected app sees what you see in every workspace you are in, including your Private pages, and its edits are recorded under
          your name. Its tools take a workspace name, so you can tell it to work in one workspace only.
        </p>
      </section>
      <section>
        <h2>Connected apps</h2>
        {data.apps.length === 0 && <p className="muted small">No app is connected.</p>}
        {data.apps.map((a) => (
          <div key={a.id} className="member-row">
            <div className="grow">
              {a.name}
              <div className="muted small">
                {a.scope.includes('write') ? 'Can read and edit' : 'Can read'}, connected {timeAgo(a.created_at)}, {used(a)}
              </div>
            </div>
            <button type="button" className="btn small danger" onClick={() => guard(del(`/connections/app/${a.id}`)).then(load)}>
              Disconnect
            </button>
          </div>
        ))}
      </section>
      <section>
        <h2>API tokens</h2>
        <p className="muted small">
          For tools that cannot sign in through the browser, such as Claude Code. A token acts as you with full read and edit access, so
          treat it like a password.
        </p>
        {data.tokens.map((t) => (
          <div key={t.id} className="member-row">
            <div className="grow">
              {t.name}
              <div className="muted small">
                made {timeAgo(t.created_at)}, {used(t)}
              </div>
            </div>
            <button type="button" className="btn small danger" onClick={() => guard(del(`/connections/token/${t.id}`)).then(load)}>
              Delete
            </button>
          </div>
        ))}
        <form
          className="inline-form"
          onSubmit={async (e) => {
            e.preventDefault()
            const r = await guard(post('/tokens', { name }))
            if (!r) return
            setFresh(r.token)
            setName('')
            load()
          }}
        >
          <input placeholder="What is it for?" aria-label="Token name" value={name} onChange={(e) => setName(e.target.value)} required />
          <button className="btn">Make a token</button>
        </form>
        {fresh && (
          <div className="notice">
            <div>Copy this token now. It is not shown again.</div>
            <div className="copy-row">
              <input readOnly value={fresh} onFocus={(e) => e.target.select()} aria-label="New API token" />
              <button
                type="button"
                className="btn small"
                onClick={() => navigator.clipboard.writeText(fresh).then(() => toast('Token copied'))}
              >
                Copy
              </button>
            </div>
            <pre className="code-sample">{`claude mcp add --transport http slate ${data.mcpUrl} \\\n  --header "Authorization: Bearer <token>"`}</pre>
          </div>
        )}
      </section>
    </div>
  )
}
