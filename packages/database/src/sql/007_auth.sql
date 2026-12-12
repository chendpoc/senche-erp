ALTER TABLE sys_user ADD COLUMN username text UNIQUE;
ALTER TABLE sys_user_identity ADD COLUMN unionid_digest text;
CREATE UNIQUE INDEX sys_wechat_unionid ON sys_user_identity (provider,unionid_digest)
  WHERE deleted_at IS NULL AND unionid_digest IS NOT NULL;
CREATE UNIQUE INDEX sys_wechat_user ON sys_user_identity (user_id)
  WHERE provider='wechat_openid_sha256' AND deleted_at IS NULL;

ALTER TABLE sys_mp_allowlist
  ADD COLUMN valid_from timestamptz,
  ADD COLUMN preset_name text,
  ADD COLUMN bind_status text GENERATED ALWAYS AS
    (CASE WHEN bound_user_id IS NULL THEN 'unbound' ELSE 'bound' END) STORED;
CREATE UNIQUE INDEX sys_mp_bound_user ON sys_mp_allowlist (bound_user_id)
  WHERE deleted_at IS NULL AND bound_user_id IS NOT NULL;

ALTER TABLE sys_user_access_token
  ADD COLUMN token_version integer NOT NULL DEFAULT 1,
  ADD COLUMN refresh_expires_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN identity_digest text;
CREATE INDEX sys_session_active_user ON sys_user_access_token (user_id) WHERE revoked_at IS NULL;

CREATE TABLE sys_web_login_code (
  digest text PRIMARY KEY,
  user_id text NOT NULL REFERENCES sys_user,
  identity_digest text NOT NULL,
  token_version integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sys_web_login_code_expiry ON sys_web_login_code (expires_at);

CREATE TABLE sys_login_challenge (
  id text PRIMARY KEY,
  answer_digest text NOT NULL,
  source_digest text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sys_login_challenge_expiry ON sys_login_challenge (expires_at);

CREATE TABLE sys_login_rate (
  bucket text PRIMARY KEY,
  attempts integer NOT NULL,
  resets_at timestamptz NOT NULL
);
CREATE INDEX sys_login_rate_expiry ON sys_login_rate (resets_at);
