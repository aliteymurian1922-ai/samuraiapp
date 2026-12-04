-- Idempotent migration: team invitation tokens
-- Safe to re-run; existing objects are skipped.

CREATE TABLE IF NOT EXISTS invitation_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email varchar(255) NOT NULL,
  role membership_role NOT NULL DEFAULT 'member',
  token_hash varchar(255) NOT NULL,
  inviter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS invitation_tokens_token_hash_idx
  ON invitation_tokens (token_hash);

CREATE INDEX IF NOT EXISTS invitation_tokens_workspace_email_idx
  ON invitation_tokens (workspace_id, email);

CREATE INDEX IF NOT EXISTS invitation_tokens_expires_idx
  ON invitation_tokens (expires_at);
