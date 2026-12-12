-- Supplemental operational records used by the warehouse command handlers.
-- Users, samples, identities and the other canonical domain entities live in their own tables.
CREATE TABLE gateway_warehouse_fragment (
  path text NOT NULL,
  entry text NOT NULL,
  body jsonb NOT NULL,
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (path, entry)
);

CREATE TABLE gateway_tracking_quota (
  id text PRIMARY KEY,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  quota jsonb NOT NULL
);

CREATE TABLE gateway_export_receipt (
  id text PRIMARY KEY,
  record jsonb NOT NULL
);

CREATE TABLE gateway_release_catalog (
  id text PRIMARY KEY,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  catalog jsonb NOT NULL
);

ALTER TABLE wf_definition ADD COLUMN command_receipts jsonb NOT NULL DEFAULT '[]';
ALTER TABLE wf_instance ADD COLUMN command_receipts jsonb NOT NULL DEFAULT '[]';

-- All sample QR tokens share a namespace, including concurrent first issuance.
CREATE UNIQUE INDEX gateway_sample_qr_value ON gateway_warehouse_fragment (body)
  WHERE path='["root","sampleQrTokens"]' AND entry<>'';

CREATE INDEX gateway_sample_operations ON gateway_warehouse_fragment (path, (body->>'sampleId'))
  WHERE entry<>'';
CREATE SEQUENCE gateway_audit_order;
