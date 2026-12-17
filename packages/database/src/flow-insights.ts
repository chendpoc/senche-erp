import { webAction } from '@senche/constants';
import { pageWindow } from './db/query.ts';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';
import {
  accessibleSampleIds,
  assertSampleAccess,
  denied,
  loadAccess,
  RbacError,
  resolveDataScope,
  type Actor,
} from './rbac-access.ts';
import { standardPricing } from './flow-preset.ts';

async function lookup(tx: TransactionContext, actor: Actor, input: unknown) {
  const { code, mode } = z
    .strictObject({
      code: z.string().trim().min(1).max(160),
      mode: z.enum(['normal', 'presentation']).default('normal'),
    })
    .parse(input);
  const permission = mode === 'normal' ? 'sample:list:view' : 'sample:presentation:view';
  await resolveDataScope(tx, actor, permission);
  const opaque = code.startsWith('SENCHE:SQ1:');
  const token = /^SENCHE:SQ1:([0-9a-f]{32})$/.exec(code)?.[1];
  if (opaque && !token) throw new RbacError(404, 'QR_NOT_FOUND');
  const rows = await tx.query(
    `SELECT s.id,s.owner_id,s.name,s.code,s.status,s.extra_data,
 i.current_node_key,i.state,i.selection FROM biz_sample s LEFT JOIN LATERAL (
 SELECT current_node_key,state,EXISTS(SELECT FROM wf_definition_version v WHERE v.id=w.definition_version_id
 AND v.definition_id='standard-sample-v21') AS selection FROM wf_instance w WHERE configured_flow AND sample_id=s.id AND deleted_at IS NULL
 ORDER BY created_at DESC,id DESC LIMIT 1) i ON true WHERE s.deleted_at IS NULL AND ` +
      (opaque
        ? `EXISTS(SELECT 1 FROM gateway_warehouse_fragment f WHERE f.path='["root","sampleQrTokens"]'
 AND f.entry='/'||s.id AND f.body=to_jsonb($1::text))`
        : 's.code=$1'),
    [opaque ? token : code],
  );
  const s = rows.rows[0];
  if (!s) throw new RbacError(404, 'QR_NOT_FOUND');
  await assertSampleAccess(tx, actor, permission, s.id);
  const v = s.extra_data ?? {};
  if (mode === 'normal' && s.owner_id !== actor.userId && v.submitterId !== actor.userId) {
    const { roleIds } = await loadAccess(tx, actor.userId, actor.clientScope);
    if (!roleIds.some((role) => ['super_admin', 'warehouse_manager'].includes(role))) denied();
  }
  const completed: string[] = s.state?.completedNodes ?? [],
    active: string[] = s.state?.activeNodes ?? [];
  if (mode === 'normal' && !['N3_SAMPLE_AUDIT', 'N4_PRE_PRICING'].every((key) => completed.includes(key)))
    return { available: false, message: '未完成初审，暂不展示产品信息' };
  if (mode === 'presentation' && s.selection &&
      (s.current_node_key !== 'N5_PRODUCT_MEETING' || !completed.includes('N4_CONFIRM_MEETING'))) denied();
  const pricing = standardPricing(v);
  const external = (await loadAccess(tx, actor.userId, actor.clientScope)).roleIds.includes('external_buyer');
  const parameters = Object.fromEntries(
    ['product_parameters', 'length_mm', 'width_mm', 'height_mm', 'product_volume_m3', 'gross_weight_kg']
      .filter((k) => v[k] != null)
      .map((k) => [k, v[k]]),
  );
  return {
    available: true,
    mode,
    sample: {
      id: s.id,
      code: s.code,
      name: s.name,
      status: s.status,
      stage_code: s.current_node_key ?? s.status,
      progress: { activeNodes: active, completedNodes: completed },
      parameters,
      pricing_complete: !external && pricing.pricingComplete,
      buyer_quoted_price: v.buyer_quoted_price ?? null,
      pricing_guidance_price: external ? null : v.pricing_guidance_price ?? null,
      final_price: external ? null : pricing.final_price,
    },
  };
}
async function visibility(tx: TransactionContext, a: Actor, p: string) {
  return (await resolveDataScope(tx, a, p)).all ? null : accessibleSampleIds(tx, a, p);
}
export async function dispatchFlowInsight(
  tx: TransactionContext,
  actor: Actor,
  action: string,
  input: unknown,
) {
  if (action === webAction.flow.qrcodeResolve) return lookup(tx, actor, input);
  if (action === 'stats.hrMonthlyInbound') {
    const { month } = z
      .strictObject({ month: z.string().regex(/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/) })
      .parse(input);
    const ids = await visibility(tx, actor, 'stats:hr:view');
    const { rows } = await tx.query(
      `SELECT buyer_id,(array_agg(buyer_name ORDER BY received_at DESC,sample_id))[1] buyer_name,count(*)::int AS inbound_count FROM biz_sample_intake_event
 WHERE buyer_channel='labor' AND received_at>=($1::date::timestamp AT TIME ZONE 'Asia/Shanghai')
 AND received_at<(($1::date+interval '1 month') AT TIME ZONE 'Asia/Shanghai')
 AND ($2::text[] IS NULL OR sample_id=ANY($2)) GROUP BY buyer_id ORDER BY inbound_count DESC,buyer_id`,
      [month + '-01', ids],
    );
    return { month, rows };
  }
  if (action === 'stats.execDashboard') {
    const { page, pageSize } = z
      .strictObject({
        page: z.number().int().min(1).max(1000000).default(1),
        pageSize: z.number().int().min(1).max(200).default(50),
      })
      .parse(input ?? {});
    const ids = await visibility(tx, actor, 'stats:exec:view');
    const scoped = 's.deleted_at IS NULL AND ($1::text[] IS NULL OR s.id=ANY($1))';
    const categories = await tx.query(
      `SELECT s.category_id,c.name category_name,count(*)::int total_count,
 count(*) FILTER (WHERE chosen)::int selected_count,round(avg(chosen::int),4)::float8 selected_ratio FROM biz_sample s
 LEFT JOIN biz_category c ON c.id=s.category_id CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM wf_instance i
 WHERE i.sample_id=s.id AND i.configured_flow AND i.deleted_at IS NULL AND (i.state->'completedNodes') ? 'N5_SELECTED_CONFIRM') chosen) f
 WHERE ` +
        scoped +
        ' GROUP BY s.category_id,c.name ORDER BY total_count DESC,s.category_id',
      [ids],
    );
    const buyers = await tx.query(
      `SELECT coalesce(nullif(s.extra_data->>'submitterId',''),s.owner_id) buyer_id,u.name buyer_name,count(*)::int submitted_count FROM biz_sample s LEFT JOIN sys_user u ON u.id=coalesce(nullif(s.extra_data->>'submitterId',''),s.owner_id) WHERE ` +
        scoped +
        ' GROUP BY 1,2 ORDER BY submitted_count DESC,buyer_id',
      [ids],
    );
    const pool = await tx.query(
      `SELECT sample_id,sample_code,sample_name,category_id,received_at FROM biz_sample_intake_event
 WHERE ($1::text[] IS NULL OR sample_id=ANY($1)) ORDER BY received_at DESC,sample_id LIMIT $2 OFFSET $3`,
      [ids, ...pageWindow(page, pageSize)],
    );
    return {
      categories: categories.rows,
      buyers: buyers.rows,
      resource_pool: pool.rows.slice(0, pageSize),
      page,
      pageSize,
      hasMore: pool.rows.length > pageSize,
    };
  }
  throw new RbacError(404, 'UNKNOWN_ACTION');
}
