CREATE TABLE gateway_workspace (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  workspace_id text NOT NULL CHECK (workspace_id ~ '^[0-9a-f]{16}$')
);
