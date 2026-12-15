-- Apply the same projection to the table, drill-down and XLSX.
CREATE FUNCTION audit_mask_v1(value text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT regexp_replace(value,'\m(1[3-9][0-9])[0-9]{4}([0-9]{4})\M','\1****\2','g')
$$;

CREATE FUNCTION audit_detail_v1(value jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE STRICT
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  CASE jsonb_typeof(value)
    WHEN 'object' THEN RETURN (SELECT coalesce(jsonb_object_agg(k,audit_detail_v1(v)),'{}'::jsonb)
      FROM jsonb_each(value) AS e(k,v) WHERE k !~* '(password|token|secret|credential|invite_?code|digest|hash)');
    WHEN 'array' THEN RETURN (SELECT coalesce(jsonb_agg(audit_detail_v1(v) ORDER BY n),'[]'::jsonb)
      FROM jsonb_array_elements(value) WITH ORDINALITY AS a(v,n));
    WHEN 'string' THEN RETURN to_jsonb(audit_mask_v1(value #>> '{}'));
    WHEN 'number' THEN IF value::text ~ '^1[3-9][0-9]{9}$' THEN RETURN to_jsonb(audit_mask_v1(value::text)); END IF;
    ELSE RETURN value;
  END CASE;
  RETURN value;
END $$;
REVOKE ALL ON FUNCTION audit_mask_v1(text),audit_detail_v1(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION stage_audit_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  blind boolean:=stage_sample_blind(uid);
  permission text:=CASE operation WHEN 'audit.list' THEN 'audit:log:view' WHEN 'audit.export' THEN 'audit:log:export' ELSE NULL END;
  page_no integer:=coalesce((input->>'page')::integer,1);
  page_size integer:=coalesce((input->>'pageSize')::integer,50);
  cap integer:=coalesce((input->>'limit')::integer,5000);
  rows_found jsonb;
  has_more boolean;
BEGIN
  IF permission IS NULL OR jsonb_typeof(input) IS DISTINCT FROM 'object' OR
    input-ARRAY['actorId','action','module','objectId','from','to','page','pageSize','limit']<>'{}' OR
    (operation='audit.list' AND (page_no NOT BETWEEN 1 AND 100000 OR page_size NOT BETWEEN 1 AND 200)) OR
    (operation='audit.export' AND cap NOT BETWEEN 1 AND 5000) OR
    (input ? 'from' AND input ? 'to' AND (input->>'from')::timestamptz>(input->>'to')::timestamptz)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission) WHERE data_scope='ALL') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF blind AND input ? 'actorId' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  WITH found AS (
    SELECT a.*,u.name actor_name FROM sys_audit_log a LEFT JOIN sys_user u ON u.id=a.actor_id
    WHERE a.deleted_at IS NULL AND (input->>'actorId' IS NULL OR a.actor_id=input->>'actorId')
      AND (input->>'module' IS NULL OR split_part(a.action,'.',1)=input->>'module')
      AND (input->>'action' IS NULL OR a.action=input->>'action')
      AND (input->>'objectId' IS NULL OR a.object_id=input->>'objectId')
      AND (input->>'from' IS NULL OR a.created_at>=(input->>'from')::timestamptz)
      AND (input->>'to' IS NULL OR a.created_at<(input->>'to')::timestamptz)
    ORDER BY a.created_at DESC,a.id
    LIMIT CASE WHEN operation='audit.export' THEN cap ELSE page_size+1 END
    OFFSET CASE WHEN operation='audit.export' THEN 0 ELSE (page_no-1)*page_size END
  ), numbered AS (SELECT *,row_number() OVER(ORDER BY created_at DESC,id) n FROM found)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'actorId',CASE WHEN NOT blind THEN audit_mask_v1(actor_id) END,'actorName',CASE WHEN NOT blind THEN audit_mask_v1(actor_name) END,'action',action,
    'objectId',CASE WHEN NOT blind THEN audit_mask_v1(object_id) END,
    'detail',CASE WHEN blind THEN '{}'::jsonb ELSE audit_detail_v1(detail) END,'createdAt',created_at) ORDER BY n)
    FILTER(WHERE operation='audit.export' OR n<=page_size),'[]'),bool_or(operation='audit.list' AND n>page_size)
    INTO rows_found,has_more FROM numbered;
  IF operation='audit.export' THEN RETURN jsonb_build_object('rows',rows_found); END IF;
  RETURN jsonb_build_object('rows',rows_found,'page',page_no,'pageSize',page_size,'hasMore',coalesce(has_more,false));
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
