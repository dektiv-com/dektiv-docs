# Decisions

Slate was built on 26 December 2026, under the name Dektiv Docs, from one instruction: build our own replacement for the document side of Notion, in a public repository, and make every decision along the way. Each decision below was made by Claude Code, not by the founders. Any of them can be changed.

## Scope

1. Build the document side of Notion only: pages, the editor, databases and their views, comments, history, search, sharing, import and export. Email, the calendar app and AI features are left out. Reason: that is what the instruction asked for. Calendar and board views of a database count as documents and are included.
2. Include an MCP server from the start. Reason: the tool this replaces was ruled out because its free edition had no MCP, so editing through an AI app is a requirement and not an extra.
3. One workspace per installation. Reason: the first users are two people in one company. More workspaces would add a permission layer nobody needs yet. Replaced by decision 37 on 27 December 2026.

## Stack

4. One Node process and one PostgreSQL database. Reason: it is the cheapest thing to host and the same shape as Dektiv's other services, so nothing new has to be learned to run it.
5. Hono for HTTP, `pg` with plain SQL migrations, no ORM. Reason: the same choices as the Dektiv accounts service, and the queries that matter here (page trees, search) are easier to read as SQL.
6. TipTap for the editor, with Yjs and Hocuspocus for live editing. Reason: writing a block editor and a merge algorithm from nothing would take months. These are open source, widely used and under permissive licences.
7. React and Vite for the web app, with one hand-written stylesheet and no component library. Reason: the editor already depends on React node views, and a small stylesheet using `light-dark()` covers both colour schemes without a build step for styles.
8. The editor schema, database filtering, sorting, grouping and formulas live in `shared/` and run on both sides. Reason: a view must show the same rows in the browser and through MCP, and the server must understand every block to turn Markdown into a page.

## Data

9. The source of truth for a page's content is its Yjs document, stored as bytes. The server also keeps the content as JSON and as plain text. Reason: the Yjs document merges simultaneous edits. The JSON makes exports and history cheap, and the text feeds search.
10. Search uses PostgreSQL full text search with the `simple` configuration. Reason: no second service to run, and `simple` does not assume the text is English.
11. A database is a page, and its rows are child pages with their property values in one JSON column keyed by property id. Reason: rows need page content, comments and history like any other page, and keying by id means renaming a property touches nothing else.
12. Filtering and sorting run in application code, not SQL. Reason: formulas and rollups have to be computed before they can be filtered on, and a workspace this size holds hundreds of rows per database, not millions. This is the first thing to revisit if a database grows past a few thousand rows.
13. Formulas use a small language written for this app and are never passed to `eval`. Reason: a formula is text that any member, or an AI app, can write.
14. Files are stored in PostgreSQL, 25 MB each at most. Reason: one thing to back up and no bucket to set up. Move files to object storage if the database grows past a few gigabytes.
15. A version of a page is saved at most every ten minutes while it changes, and the newest 100 are kept. Reason: enough to undo a bad afternoon without the history growing without limit.
16. Deleting moves a page and everything under it to the trash. Only "Delete for good" removes data. Reason: an AI app can delete pages too, and a mistake must be reversible.

## Sign-in and permissions

17. The app has its own sign-in: email and password, with scrypt hashes. The first account owns the workspace. Reason: Dektiv's accounts service could have held sign-in, but registering a new app there needs a setting this build could not change, and a public project should run without another service. Sign-in through an OpenID Connect provider can be added later.
18. No email is sent. An owner makes an invitation link and passes it on, and makes a new sign-in link for a member who forgot their password. Reason: sending email needs a provider and a domain, which would make the app harder to host. The cost is that a lone owner who forgets their password has to reset it in the database.
19. Every member can see and edit every page, except pages in someone's Private section. A page inherits privacy from the page above it. Reason: this is how a two-person workspace is used. Per-page guests and groups are not built.
20. A public link gives read-only access to a page and its sub pages, under a long random id. Reason: sharing one document with an outsider is common, and read-only keeps the risk small.
21. Only the SHA-256 of a session, invitation, API or OAuth token is stored. Reason: a leaked database then gives nobody a working token.
22. Requests that change data must carry the app's own origin. Reason: it stops other sites from acting with a member's cookie without needing a token in every form.
23. Uploaded files are sent as downloads, except common picture types. Reason: an uploaded HTML or SVG file shown in the app's own origin could run script as the member viewing it.
24. A public link with sub pages lists them as a menu, and `PUBLIC_HOME` can name one public link as the front page for visitors who are not signed in. Search engines may list the pages of that link only; every other page keeps its noindex tag. Reason: a help site can then be written in the app and served by it, with no second tool. The menu leaves out private and deleted pages and database rows. The number is out of order because decisions are numbered as they are made.

## MCP

24. The MCP server speaks streamable HTTP without server-side sessions. Reason: every call carries its own token, so the server can restart or scale without breaking a connected app.
25. Apps sign in with OAuth 2.1: dynamic client registration, PKCE, a consent page, and refresh tokens that change on each use. Personal API tokens exist for tools that cannot open a browser. Reason: this is what the MCP specification asks of a remote server and what Claude's custom connectors expect.
26. An app acts as the member who approved it, with `read` and `write` scopes, and its edits are recorded under that member's name. Reason: there is one set of permission rules to get right, not two.
27. Page content crosses MCP as Markdown. Blocks Markdown has no syntax for are written as `:::name {attributes}` so that reading a page and writing it back keeps every block (decision 52 covers the formatting Markdown cannot carry). Reason: language models read and write Markdown well, and a lossy round trip would quietly damage pages.
28. Edits made through MCP go through the same live document as the browser. Reason: a person with the page open sees the change at once, and the two never overwrite each other.
29. A comment that mentions `@Claude` starts a Claude Code scheduled task through its API trigger, and the task answers in the thread through MCP. Reason: the answer comes from the same Claude that already works on the workspace, on the owner's subscription, with no API key or model code in this app. The other choices were a check every hour, which is slow and runs when nothing is new, and calling a model API from the server, which needs a paid key and a second place to define what Claude may do.
30. The request that starts Claude carries ids and the page address, not the comment or the page. Reason: Claude then reads the words through MCP under the usual permission checks, and nothing a member wrote is sent to an address held in a setting.
31. A comment written through MCP records the app's name, is shown as "via" that app, and never starts Claude. Reason: decision 26 records an app's work under the member's name, which would make Claude's answer look typed by the member. Not starting Claude from an app's comment also rules out a loop of answers.
32. The address and token that start Claude are environment variables, not a setting in the database. Reason: the token must be sent as it is, so it cannot be stored as a hash like the others, and the database should hold no secret that works when leaked.

## Import and export

33. Import takes Markdown, CSV and zip files, including Notion's "Markdown & CSV" export. Column types in a CSV file are guessed from the values. Reason: an export file needs no Notion API key and works for any other source too. Comments, history and view settings do not come across.
34. Export gives Markdown, HTML, CSV, or a zip of a page with everything under it. Reason: nobody should be locked in to this app either.

## Name and workspaces

The founder asked for these on 27 December 2026: a new name, "Slate", with no "Dektiv" in it, a more generic design, and more than one workspace. How each was done is Claude Code's decision.

36. The product is called Slate everywhere a person or an AI app sees it: the pages, the MCP server name, the package and the repository. The look uses cool grey and one slate blue accent, with a plain two-line mark, so it carries no company's colours. The session cookie is now `slate_session` and the old `dd_session` is still read. New API tokens start with `slate_` and old `ddk_` tokens still work, because a token is matched by its hash. Reason: an open source tool should not carry its first user's name, and nobody should be signed out or have a connection broken by a rename.
37. One install holds many workspaces. A page has a `workspace_id`, and a sub page, row, comment or file belongs to the workspace of the page above it. Page ids and `/p/<id>` addresses did not change, so old links, comments and connected apps keep working. An install that had pages got one workspace holding all of them, with every member in it. Reason: the founder runs two lines of work and wants their pages kept apart in one place.
38. A workspace has its own members. An owner can open every workspace, and a member only the ones they were added to. A page in another workspace answers "does not exist", the same as someone else's private page. Reason: without separate members a workspace would only be a top-level folder. Owners see everything because they manage the install and can add themselves anyway.
39. The roles stay as they were: owner and member, for the whole install. There is no owner of a single workspace. Reason: two roles are enough for a small team, and a third can be added when someone needs to manage one workspace without running the install.
40. The web app shows one workspace at a time and remembers it in the browser. Opening a page by its link switches the sidebar to that page's workspace. Reason: mixing two workspaces in one list is what the separation is meant to avoid.
41. MCP tools take a `workspace` argument, by id or name, and there is a `list_workspaces` tool. Without the argument, search and listing cover every workspace the member is in, and a new top-level page needs one named when there is a choice. The server does not tie a token to one workspace. Reason: one connection per person is simpler to set up than one per workspace, and an app told which workspace to use can pass it on each call. A token limited to one workspace is the next step if an app must be held to one.
42. Only an empty workspace can be deleted, and pages in its trash count. Reason: deleting a workspace should never be the step that loses pages.
43. A member sees the owners and the people who share a workspace with them, not everyone in the install. Reason: the list of who is in a workspace someone cannot open is not theirs to see.
44. A click on a link in a page's text opens it, also while the page can be edited. A link to a page of this install opens in place, and anything else opens in a new tab. Ctrl or Cmd click always opens a new tab. Only web, email and phone addresses are opened. To change a link, select its text and use the link button. Reason: the editor only placed the cursor, so a link did nothing when clicked, and people expect a link to open.
45. Who may see a page is decided in one module, `server/access.ts`. A viewer is a signed-in member or a visitor holding a shared link, and every route, tool and file download passes the viewer in. There is no way to load a page with no viewer. Reason: the rule used to be restated at each caller, and a missing user switched every check off, which let through the four cases in the next three decisions.
46. Beside a database, a member sees the owners, the members of the database's workspace and the people its rows name. A visitor of a shared link sees only the people its rows name, and never an email address. A person given by name when a row is saved is looked for among the same people. Reason: decision 43, which the database view did not follow.
47. Related rows and rollups are read only when the viewer may open the database they are in. Otherwise the relation shows no titles and the rollup is empty. Reason: after a database moves to another workspace, or when only one of two related databases is under a shared link, its row titles are not the viewer's to see.
48. A file opens for anyone who may see its page: a member of the workspace, or anyone holding a shared link that covers the page, signed in or not. Files on pages in the trash are not served through a link. Reason: a signed-in member of another workspace got a 404 for pictures on a shared page, and a visitor could fetch files of a trashed sub page.
49. A second use of an authorization code, or of a refresh token that was already swapped, ends the connection it belongs to. The swap of a refresh token is one statement. Reason: OAuth 2.1 asks for it (4.1.3 and 4.3.1). A second use means a copy leaked, and the server cannot tell which holder is the app.
50. A token records the server it was given for, the token endpoint refuses a `resource` that is not this server, and the MCP endpoint accepts only tokens given for it. A token from before this was recorded still counts. Reason: the MCP authorization rules say a server must check that a token was issued for it.
51. Registering, asking for tokens and revoking are limited per address (20 an hour, 60 a minute, 60 a minute). An app must name itself to refresh or revoke, and can revoke only its own tokens. A return address may not carry a name and password, and a loopback address may differ from the registered one in its port only. The 401 answer names the scopes to ask for. Reason: Best CV's and Silent Coach's servers already had these rules and this one did not.

## Edits by tools and locked pages

Asked for on 30 December 2026 after a review of the code (issue 11). How each was done is Claude Code's decision.

52. When a tool changes part of a page (`update_page` with `edits` or `append_markdown`), the server keeps every block the change does not touch exactly as it is stored. It parses the page's Markdown before and after the change, and whatever is the same in both is taken from the stored page, not from the Markdown. Inside a changed paragraph the same rule runs letter by letter and mark by mark. Reason: decision 27 was wrong about "loses nothing". Markdown has no form for a comment's highlight, text colour, highlight colour, alignment, picture sizes or column widths, so every small edit by a tool stripped them from the whole page. Giving each of them a Markdown form was the other way. It was not taken because it would fill the Markdown a model reads with markup it has to copy back without a slip, and one slip would lose a comment's anchor.
53. Replacing a whole page with new Markdown (`update_page` with `markdown`) still drops what Markdown cannot carry, and the tool's description says so. Reason: with all the text new there is nothing to line the old marks up with, and a guess could tie a comment to the wrong words.
54. A locked page is locked on the server. Its title, icon, cover, content and, for a database row, its property values cannot be changed through the web app, the API, the live editing connection or MCP, and a version cannot be restored over it. The answer is HTTP 423 with a sentence that says to unlock the page. Reason: only the browser checked the lock, so a tool or a direct call could change a page someone had locked.
55. Unlocking is a page setting any member who sees the page can change in the browser or with the API, and one call may unlock a page and change it. There is no MCP tool that unlocks. Reason: a lock is a person saying "leave this as it is", and a tool that could lift it would make the lock mean nothing for tools. The API has to allow unlocking, because the web app uses it.
56. A lock does not stop comments, moving the page, the trash, sharing, favourites, full width or the template setting. Locking a database page protects its title, icon and cover. Its rows and properties can still change, and a row is locked on its own. Reason: this is what the web app already did, and a lock is about the words on a page, not where the page sits.

Asked for on 30 December 2026 after the same review ("fix all"). How each was done is Claude Code's decision.

57. The caller's address, which the sign-in and OAuth limits count by, is the address of the connection unless the install names the request header its proxy sets, in `CLIENT_IP_HEADER`. The header is used only when it holds one IP address. `X-Forwarded-For` is no longer read by default. Reason: a caller can send any header, and the leftmost `X-Forwarded-For` entry is the caller's to choose behind a proxy that appends to it. Slate runs on many hosts, so it cannot know which header to believe. A test on Railway showed its proxy replaces a caller's `X-Forwarded-For` and `X-Real-IP`, so installs there were not open to this. Railway documents `X-Real-IP`, which is the value to set there.
58. A new password hash uses scrypt at N=2^15, r=8, p=3 and writes the cost into the text (`scrypt$N=32768,r=8,p=3$salt$key`). A hash without a cost in it is an older one, made at Node's default (N=2^14, r=8, p=1). It still verifies, and the next successful sign-in replaces it. Reason: Node's default is below the cost OWASP lists for scrypt. A hash cannot be made stronger without the password, so sign-in is the one moment to do it. The cost read from a stored hash is bounded, so a changed row cannot exhaust the server's memory.

## Not built

Synced blocks, maths blocks, buttons, forms, charts, automations, per-page guest and group permissions, workspace-level owners, tokens limited to one workspace, email notifications, sign-in through another provider, an importer that uses the Notion API, and a mobile app.
