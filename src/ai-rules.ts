/**
 * The rules `njc init --cursor` writes for AI coding tools (TGL-1527): a Cursor
 * rule at `.cursor/rules/naijacloud-backend.mdc` and the same guidance as a
 * section of `AGENTS.md`, which Claude Code, Codex, Copilot and Cursor itself
 * read.
 *
 * The text lives here so the npm package and the standalone binary carry it
 * without reading a file at run time. templates/cursor/naijacloud-backend.mdc
 * is the same text for people who copy it by hand; a test keeps the two equal.
 */

/** The guidance itself, shared by both files. */
export const BACKEND_RULES = `# Naijacloud Backend

This project uses a Naijacloud Backend: Postgres with auth, an instant REST API,
storage, realtime and functions around it, on the same paths as Supabase
(\`/auth/v1\`, \`/rest/v1\`, \`/storage/v1\`, \`/realtime/v1\`, \`/functions/v1\`).
supabase-js works unchanged; \`@naijacloud/backend\` is the native SDK.

## Connection

- \`SUPABASE_URL\`: the Backend's address, \`https://<name>.backend.naijacloud.app\`.
- \`SUPABASE_ANON_KEY\`: the anon (publishable) key. Safe in browser code: policies decide what it can read.
- \`SUPABASE_SERVICE_ROLE_KEY\`: bypasses every row-level security policy. Server-side only. Never ship it
  to a browser, never give it a \`NEXT_PUBLIC_\` / \`VITE_\` / \`EXPO_PUBLIC_\` name, never commit it.
- \`DATABASE_URL\`: a direct Postgres connection string, as the database's owner (bypasses RLS). Server-side
  only, for server code and ORMs.
- "Connect to an app" in the dashboard writes these to a Naijacloud app. \`@naijacloud/backend\` also reads
  \`NAIJACLOUD_BACKEND_URL\` / \`NAIJACLOUD_BACKEND_KEY\`. Browser code needs the framework's public prefix
  (\`NEXT_PUBLIC_SUPABASE_URL\`, \`VITE_SUPABASE_URL\`, …) for the URL and the anon key only.
- Read them from the environment. Never hard-code a URL or key in source.

## Auth

- Use \`supabase.auth\` (or \`auth\` from \`@naijacloud/backend/auth\`): email codes, magic links, passwords,
  Google and GitHub. Do not build your own password table or session cookies.
- In SQL, the signed-in user is \`auth.uid()\`; their JWT claims are \`auth.jwt()\`. Users live in
  \`auth.users\`: reference it (\`references auth.users(id) on delete cascade\`), never write to it.

## Row-level security

- Every new table in \`public\` gets row-level security switched on automatically. With no policy it
  answers nothing through the API. That is intended: write a policy for each table the app reads or writes.
- Write narrow policies, for example
  \`create policy "own rows" on public.todos for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());\`
- Never \`disable row level security\` and never write \`using (true)\` for \`anon\` on user data to make an
  error go away. Never use the service-role key in client code to get around a policy.

## Storage

- Use \`supabase.storage\` (\`@naijacloud/backend/storage\`). Buckets are private unless made public;
  access is decided by policies on \`storage.objects\`, the same way as tables. Use signed URLs for
  private files. Store the object path in your tables, not the full URL.

## Changing the schema

- Change the schema ONLY through migrations: one new \`.sql\` file per change in \`supabase/migrations/\`
  (or \`migrations/\`), named \`<UTC timestamp>_<what>.sql\`, e.g. \`20260101120000_create_todos.sql\`.
- Apply them with the Naijacloud MCP tool \`run_migrations\` (\`dry_run: true\` first) or
  \`njc db migrate --dry-run\` then \`njc db migrate\`. Check state with \`list_migrations\` / \`njc db migrations\`.
- Never change the schema by hand: not in the dashboard's SQL editor, not with \`njc db query\`, not with
  ad-hoc SQL through \`DATABASE_URL\`. A change made by hand is missing from every other environment.
- Never edit a migration that was already applied; the run is refused if its checksum changed. Write a new
  file instead. All pending files run in one transaction, so do not put \`BEGIN\` / \`COMMIT\` in a file, and
  avoid \`CREATE INDEX CONCURRENTLY\` (it cannot run in a transaction).
- Put the tables, their row-level security policies and their grants in the same migration.

Docs: https://naijacloud.com/docs/backend
`;

/** The Cursor rule: front matter, then the rules. */
export const CURSOR_RULE = `---
description: How to use this project's Naijacloud Backend (Postgres, auth, storage, row-level security, migrations)
globs:
alwaysApply: true
---

${BACKEND_RULES}`;

/** Where in AGENTS.md the section sits, so a re-run replaces it instead of adding a second. */
export const AGENTS_START = "<!-- naijacloud:backend:start -->";
export const AGENTS_END = "<!-- naijacloud:backend:end -->";

export const AGENTS_SECTION = `${AGENTS_START}\n${BACKEND_RULES.replace(/^# /, "## ").replace(/^## (?!Naijacloud Backend)/gm, "### ")}${AGENTS_END}\n`;

/** AGENTS.md with the section added, or replaced when it is there already. */
export function withAgentsSection(existing: string | null): string {
  if (existing === null || existing.trim() === "") return `# AGENTS.md\n\n${AGENTS_SECTION}`;
  const start = existing.indexOf(AGENTS_START);
  const end = existing.indexOf(AGENTS_END);
  if (start !== -1 && end > start) {
    return existing.slice(0, start) + AGENTS_SECTION + existing.slice(end + AGENTS_END.length).replace(/^\n/, "");
  }
  return `${existing.replace(/\n*$/, "\n\n")}${AGENTS_SECTION}`;
}
