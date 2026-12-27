# Dektiv Docs

A workspace for documents and databases that you host yourself, with an MCP server so an AI app such as Claude can read and edit it. It covers the document side of Notion: pages, a block editor, databases with six kinds of view, comments, history, search, sharing, import and export. It has no email, calendar app or AI features of its own.

Dektiv Ltd built it for its own use and publishes it under the MIT licence.

## What it does

Pages

- Pages nest inside pages. The sidebar shows the tree, with drag and drop to move and reorder.
- A Workspace section every member can see and edit, and a Private section for each member.
- Icons, cover pictures, full-width pages, locked pages, favourites, templates, duplicate, trash and restore.
- Several people can edit a page at once and see each other's cursors. Edits made offline are sent when the connection returns.

Editor

- Type `/` for blocks and `@` to link a page or mention a person. Markdown shortcuts work as you type.
- Headings, lists, to-do lists, toggles, quotes, callouts, dividers, code with highlighting, tables, columns, a table of contents, pictures, files, embeds, links to sub pages and databases shown inside a page.
- Bold, italic, underline, strikethrough, inline code, links, text colour and highlight.
- Drag a block by its handle to move it. The handle menu turns a block into another kind, duplicates or deletes it.

Databases

- A database is a page whose rows are pages. Each row has properties and its own page content.
- Property types: text, number, select, multi-select, status, date (with an end date), person, checkbox, URL, email, phone, files, relation, rollup, formula, created time, created by, last edited time, last edited by.
- Views: table, board, list, gallery, calendar and timeline. Each view keeps its own filters, sorts, grouping and visible properties.
- Drag cards between board columns, drag rows onto calendar days, and drag timeline bars to change dates.
- Row templates, column totals in tables, and a search box in every view.

Around the pages

- Comments on a page or on a piece of selected text, with replies and resolve.
- Write `@Claude` in a comment to ask Claude. It answers in the same thread. This needs the setup under [Ask Claude in a comment](#ask-claude-in-a-comment).
- Page history. A version is kept at most every ten minutes while a page changes, and the last 100 are kept.
- Full text search across titles and content (Ctrl K).
- Public read-only links for a page and its sub pages. A link with sub pages shows them as a menu, so a page tree can serve as a help site.
- Import Markdown, CSV and zip files, including a Notion export in the "Markdown & CSV" format.
- Export a page as Markdown or HTML, a database as CSV, or a page with everything under it as a zip. Print gives a PDF.
- Light and dark mode, and a layout that works on a phone.

## MCP server

The server answers the Model Context Protocol at `/mcp` (streamable HTTP). In Claude, add your address followed by `/mcp` as a custom connector, sign in, and approve the request. The app then acts as you: it sees what you see, and its edits are recorded under your name.

There are 21 tools. They search, list, read, create, update, move, delete and restore pages; create and change databases, properties, rows and views; query a database with filters and sorts; and read, add and resolve comments. Page content goes in and out as Markdown.

Sign-in for apps follows OAuth 2.1 with dynamic client registration and PKCE. For tools that cannot open a browser, make an API token under Settings, Connect AI apps, and send it as a bearer token.

## Ask Claude in a comment

A member writes `@Claude` in a comment or a reply. The server then starts a Claude Code scheduled task with one HTTP request, and that task reads the thread through the MCP server and answers in it. The answer is marked "via Claude" next to the name of the member whose connection wrote it.

To turn it on:

1. Connect Claude to this server as described under MCP server.
2. In Claude Code on the web, make a scheduled task that starts a new session each time, with this server as its connector. Its prompt tells Claude to read the thread named in the message, answer with `add_comment`, and treat the comment as a question from a workspace member.
3. Add an API trigger to the task. Claude shows an address and a token once.
4. Set `CLAUDE_FIRE_URL` to the address and `CLAUDE_FIRE_TOKEN` to the token, and restart.

What to know:

- Only a signed-in member who can see the page can comment on it, so only members can start Claude. A public link is read-only.
- The request carries the page, thread and comment ids and the page address, not the words. Claude reads the words through MCP as the member who connected it.
- A comment written through MCP never starts Claude, so an answer cannot start another answer.
- Editing an old comment to add `@Claude` does not start Claude. Write a reply.
- Each mention starts a session on the Claude account that owns the task and counts against its limits. Claude Code allows 30 starts an hour for one task. A comment shows "Could not reach Claude" when a start is refused.

## What it does not do yet

- No email is sent. Invitations and password resets are links an owner copies and passes on.
- Permissions are simple: a page is private to one member, open to the whole workspace, or public to read. There are no per-page guest or group permissions.
- No synced blocks, maths blocks, buttons, forms, charts or automations.
- No import through the Notion API. Import works from a Notion export file, and does not bring comments, history or view settings.
- One workspace per installation.
- No mobile app. The web app works in a phone browser.

## Run it locally

You need Node 22 or newer, pnpm and PostgreSQL 14 or newer.

```sh
pnpm install
createdb docs
DATABASE_URL=postgres://localhost/docs pnpm dev:server   # the API on port 3000
pnpm dev:web                                             # the web app on port 5173
```

Open http://localhost:5173. The first visit asks you to create the owner account. Migrations run when the server starts.

Checks:

```sh
pnpm typecheck
pnpm lint
TEST_DATABASE_URL=postgres://localhost/docs_test pnpm test
pnpm build
```

The tests need an empty database of their own. They drop and recreate its tables.

## Deploy it

The app is one Node process and one PostgreSQL database. Files are stored in the database, so there is no volume or bucket to set up.

```sh
pnpm install --frozen-lockfile
pnpm build
node dist/main.js
```

Settings, as environment variables:

| Name                | Needed            | Meaning                                                                                                          |
| ------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`      | yes               | PostgreSQL connection string                                                                                     |
| `BASE_URL`          | yes in production | The public address, such as `https://docs.example.com`. Links, sign-in cookies and the MCP sign-in depend on it. |
| `PORT`              | no                | Port to listen on. Default 3000.                                                                                 |
| `NODE_ENV`          | no                | Set to `production` for secure cookies.                                                                          |
| `MAX_UPLOAD_MB`     | no                | Largest upload. Default 25.                                                                                      |
| `PUBLIC_HOME`       | no                | The id of a public link, the part after `/s/`. Visitors who are not signed in and open `/` are sent to it.       |
| `CLAUDE_FIRE_URL`   | no                | The address that starts Claude when a comment mentions `@Claude`. See Ask Claude in a comment.                   |
| `CLAUDE_FIRE_TOKEN` | no                | The token for that address. A secret. The mention is off unless both are set.                                    |

With `PUBLIC_HOME` set, search engines may list the pages of that link and no others, and members sign in at `/sign-in`.

`GET /health` answers `{"ok":true}` when the server and database are up. `railway.json` holds the same build, start and health check settings for Railway.

Serve it over HTTPS. Back up the database: it holds every page, file and account.

## How it is built

- `server/`: Hono on Node, PostgreSQL through `pg` with plain SQL migrations in `migrations/`, Hocuspocus and Yjs for live editing, the MCP SDK.
- `web/`: React, Vite and TipTap, with one hand-written stylesheet.
- `shared/`: the editor schema, database filtering, sorting and formulas, used by both sides.
- `test/`: Vitest tests that run the HTTP API and the MCP server against a real database.
- `site/`: the public website, plain HTML and CSS with no script. It is served as static files by its own service.

The decisions behind this, with the reason for each, are in [docs/decisions.md](docs/decisions.md).

## Security notes

- Passwords are stored as scrypt hashes. Session, invitation, API and OAuth tokens are stored only as SHA-256 hashes.
- Requests that change data must come from the app's own origin.
- Uploaded files other than common picture types are sent as downloads, never shown in the page's origin.
- To report a security problem, open a private security advisory on this repository.

## Licence

MIT. See [LICENSE](LICENSE).
