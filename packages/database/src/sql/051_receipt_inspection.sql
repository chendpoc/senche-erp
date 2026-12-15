SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- A reinspection appends an event to the same receipt. Each receipt owns its own history.
CREATE TABLE biz_receipt_inspection (
  receipt_id text NOT NULL REFERENCES biz_receipt_batch(id),
  revision integer NOT NULL CHECK (revision > 0),
  outcome text NOT NULL CHECK (outcome IN ('passed','failed','closed')),
  reason text NOT NULL DEFAULT '',
  actor_id text NOT NULL REFERENCES sys_user(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (receipt_id,revision),
  CHECK (outcome='passed' OR length(btrim(reason)) > 0)
);
