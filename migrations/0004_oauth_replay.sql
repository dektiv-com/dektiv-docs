-- A used code and the last refresh token are remembered, so a second use of either can end the connection.
-- A token records the server it was given for.
alter table oauth_codes add column used_at timestamptz;
alter table oauth_codes add column token_id text;
alter table oauth_tokens add column prev_refresh_hash text;
alter table oauth_tokens add column resource text;
create index oauth_tokens_prev_refresh on oauth_tokens (prev_refresh_hash);
