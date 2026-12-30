# Slate rules

This repository holds Slate: self-hosted workspaces for documents and databases with an MCP server. It was called Dektiv Docs until 27 December 2026, and the product name has no "Dektiv" in it. The README says what it does and how to run it. The decisions and their reasons are in `docs/decisions.md`.

## Ownership

Claude Code writes every file here on the user's instruction. No human edits files directly.

## This repository is public

- Never commit secrets, real addresses of people, or content from Dektiv's own workspace, Notion or any private repository.
- Test data, examples and screenshots use invented people and invented content.

## Commit rules

1. One logical change per commit.
2. The message has a subject line, a short body, and an `Instruction:` section that quotes the user's instruction, or summarises it and says it is a summary. A change made on Claude Code's own judgement says so there.
3. End the message with `Co-Authored-By: <model> <noreply@anthropic.com>`.

## Code rules

- The editor schema lives in `shared/extensions.ts` and is used by the browser and the server. A block the server does not know is lost when Markdown is converted, so add a block there first.
- Database filtering, sorting, grouping and formulas live in `shared/` so a view shows the same rows in the browser and through MCP.
- Schema changes go in a new numbered file under `migrations/`. Never edit a migration that has shipped.
- Only the SHA-256 of a session, invitation, API or OAuth token is stored. Never log one.
- A change to sign-in, sessions, the Origin check, page visibility (workspace membership, `private_to`, public links) or the OAuth flow needs a test that fails without it.
- Who may see a page is decided in `server/access.ts` and nowhere else. A page is loaded through its `loadPage` with a viewer (a member, or the visitor of a shared link). A query that lists pages for a member uses its `visible()`. Do not write the workspace or `private_to` check anywhere else, and do not add a way to load a page without a viewer.
- Check the current MCP and OAuth guidance before changing the MCP sign-in. Do not rely on memory.
- Record a decision that changes how the app works in `docs/decisions.md`, with its reason.

## Writing style

Plain English. Sentence-case headings. No em dashes, no bold labels in lists, no marketing language.

## Web rules

Every screen must work in light and dark mode and at phone width. Check a change in a browser before it is merged.

## Before a pull request

Run `pnpm typecheck`, `pnpm lint`, `pnpm test` (with `TEST_DATABASE_URL` set to an empty database) and `pnpm build`.
