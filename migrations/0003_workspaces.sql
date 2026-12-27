-- Workspaces: separate sets of pages in one install. A page belongs to one workspace, and so does
-- everything under it. An owner can open every workspace; a member opens the ones they were added to.
create table workspaces (
  id text primary key,
  name text not null,
  icon text,
  position double precision not null default 0,
  created_at timestamptz not null default now()
);

create table workspace_members (
  workspace_id text not null references workspaces (id) on delete cascade,
  user_id text not null references users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_members_user on workspace_members (user_id);

-- An install that already has people or pages gets one workspace holding every page, with every member in it.
insert into workspaces (id, name, position)
select substr(md5(random()::text || clock_timestamp()::text), 1, 24), 'Workspace', 1
where exists (select 1 from users) or exists (select 1 from pages);

insert into workspace_members (workspace_id, user_id) select w.id, u.id from workspaces w cross join users u;

-- No cascade: a workspace that still holds pages cannot be deleted by accident.
alter table pages add column workspace_id text references workspaces (id);
update pages set workspace_id = (select id from workspaces limit 1);
alter table pages alter column workspace_id set not null;
create index pages_workspace on pages (workspace_id, parent_id, position);

-- The workspaces a new member joins when they accept the invitation.
alter table invites add column workspace_ids jsonb not null default '[]';
