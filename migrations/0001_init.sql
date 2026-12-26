create table users (
  id text primary key,
  email text not null,
  name text not null,
  password_hash text not null,
  role text not null check (role in ('owner', 'member')),
  color text not null default '#4f7cff',
  created_at timestamptz not null default now(),
  deactivated_at timestamptz
);
create unique index users_email on users (lower(email));

create table sessions (
  token_hash text primary key,
  user_id text not null references users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table invites (
  token_hash text primary key,
  email text not null,
  role text not null check (role in ('owner', 'member')),
  created_by text references users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table settings (
  key text primary key,
  value jsonb not null
);

create table pages (
  id text primary key,
  parent_id text references pages (id) on delete cascade,
  kind text not null default 'page' check (kind in ('page', 'database')),
  is_row boolean not null default false,
  title text not null default '',
  icon text,
  cover text,
  props jsonb not null default '{}',
  position double precision not null default 0,
  ydoc bytea,
  content jsonb,
  content_text text not null default '',
  full_width boolean not null default false,
  locked boolean not null default false,
  is_template boolean not null default false,
  private_to text references users (id) on delete cascade,
  public_id text unique,
  created_by text references users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by text references users (id) on delete set null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by text references users (id) on delete set null,
  search tsvector generated always as (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', left(coalesce(content_text, ''), 200000)), 'B')
  ) stored
);
create index pages_parent on pages (parent_id, position);
create index pages_search on pages using gin (search);

create table databases (
  page_id text primary key references pages (id) on delete cascade,
  properties jsonb not null default '[]',
  description text not null default ''
);

create table views (
  id text primary key,
  database_id text not null references databases (page_id) on delete cascade,
  name text not null,
  type text not null,
  config jsonb not null default '{}',
  position double precision not null default 0
);
create index views_database on views (database_id, position);

create table page_versions (
  id text primary key,
  page_id text not null references pages (id) on delete cascade,
  title text not null,
  content jsonb not null,
  created_by text references users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index page_versions_page on page_versions (page_id, created_at desc);

create table comments (
  id text primary key,
  page_id text not null references pages (id) on delete cascade,
  thread_id text references comments (id) on delete cascade,
  quote text,
  body text not null,
  created_by text references users (id) on delete set null,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  resolved_at timestamptz
);
create index comments_page on comments (page_id, created_at);

create table favorites (
  user_id text not null references users (id) on delete cascade,
  page_id text not null references pages (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, page_id)
);

create table page_visits (
  user_id text not null references users (id) on delete cascade,
  page_id text not null references pages (id) on delete cascade,
  visited_at timestamptz not null default now(),
  primary key (user_id, page_id)
);

create table files (
  id text primary key,
  page_id text references pages (id) on delete set null,
  name text not null,
  mime text not null,
  size integer not null,
  data bytea not null,
  created_by text references users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table api_tokens (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  name text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table oauth_clients (
  id text primary key,
  name text not null,
  redirect_uris jsonb not null,
  created_at timestamptz not null default now()
);

create table oauth_codes (
  code_hash text primary key,
  client_id text not null,
  user_id text not null references users (id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scope text not null,
  resource text,
  expires_at timestamptz not null
);

create table oauth_tokens (
  id text primary key,
  client_id text not null,
  client_name text not null,
  user_id text not null references users (id) on delete cascade,
  access_hash text not null unique,
  refresh_hash text not null unique,
  scope text not null,
  created_at timestamptz not null default now(),
  access_expires_at timestamptz not null,
  refresh_expires_at timestamptz not null,
  last_used_at timestamptz
);
