-- via: the name of the app that wrote a comment through MCP, so a reply from an AI app is not shown as typed by the member.
-- claude_state: 'sent' or 'failed' once a comment that mentions @Claude has been passed on.
alter table comments add column via text;
alter table comments add column claude_state text;
