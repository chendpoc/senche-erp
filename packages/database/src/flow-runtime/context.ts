import { isBlindReviewNode } from '../projection/blind-review.ts';
import type { TransactionContext as Tx } from '../database.ts';
import { denied, type Actor } from '../rbac-access.ts';
import { fail, readFieldValues, type Values, type NodeConfig, type FlowDefinition, type FormSchema } from '../flow-fields.ts';
import { selectionDefinitionId, standardDefinitionId, pricingCategoryRouter } from '../flow-preset.ts';
import { live } from './policy.ts';

type FlowSample = Values & {
  id: string;
  version: number;
  status: string;
  owner_id: string | null;
  category_id: string | null;
  extra_data: Values & { typeId?: string; parcelId?: string };
};

type State = { activeNodes: string[]; completedNodes: string[]; skippedNodes?: string[] };

type Instance = {
  id: string;
  definition_id: string;
  graph: FlowDefinition;
  form_values?: Record<string, Values>;
  state: State;
  current_node_key: string;
  status: string;
};

type Task = {
  id: string;
  node_id: string;
  assignee_user_id: string | null;
  assignee_role_id: string | null;
  status: string;
};

const emptyForm: FormSchema = { fields: [] };

export const ownerTask = (t: Task, actor: Actor, roles: string[]) =>
  t.assignee_user_id === actor.userId || Boolean(t.assignee_role_id && roles.includes(t.assignee_role_id));

export async function contexts(tx: Tx, ids: string[]) {
  const instances = (
    await tx.query<Omit<Instance, 'graph' | 'definition_id'> & { sample_id: string; version_id: string }>(
      `SELECT id,sample_id,state,current_node_key,status,definition_version_id AS version_id,
        selection_form_values(id) AS form_values FROM wf_instance WHERE configured_flow AND deleted_at IS NULL AND sample_id=ANY($1::text[])`,
      [ids],
    )
  ).rows;
  if (!instances.length) return [];
  const versions = (
    await tx.query<{ id: string; definition_id: string; graph: FlowDefinition }>(
      'SELECT id,definition_id,snapshot AS graph FROM wf_definition_version WHERE id=ANY($1::text[])',
      [[...new Set(instances.map((i) => i.version_id))]],
    )
  ).rows;
  const forms = (
    await tx.query<{ id: string; snapshot: FormSchema }>(
      'SELECT id,snapshot FROM wf_form_version WHERE id=ANY($1::text[])',
      [[...new Set(versions.flatMap((v) => v.graph.nodes.flatMap((n) => [n.form_version_id, ...Object.values(n.category_forms ?? {})]).filter(Boolean)))]],
    )
  ).rows;
  const samples = (
    await tx.query<FlowSample>(
      'SELECT s.*,u.name AS owner_name,u.phone_masked AS buyer_phone FROM biz_sample s LEFT JOIN sys_user u ON u.id=s.owner_id WHERE s.id=ANY($1::text[])',
      [instances.map((i) => i.sample_id)],
    )
  ).rows;
  const tasks = (
    await tx.query<Task & { instance_id: string }>(
      'SELECT id,instance_id,node_id,status,assignee_user_id,assignee_role_id FROM wf_task WHERE instance_id=ANY($1::text[]) AND deleted_at IS NULL AND status IN ' +
        live +
        ' ORDER BY node_id',
      [instances.map((i) => i.id)],
    )
  ).rows;
  const categoryPaths = new Map<string, string[]>();
  if (versions.some((v) => [standardDefinitionId,selectionDefinitionId].includes(v.definition_id))) {
    const names = await tx.query(
      `WITH RECURSIVE ancestors(root,id,parent_id,name) AS (SELECT id,id,parent_id,name FROM biz_category WHERE id=ANY($1::text[]) UNION SELECT a.root,c.id,c.parent_id,c.name FROM biz_category c JOIN ancestors a ON a.parent_id=c.id) SELECT root,array_agg(name) AS path FROM ancestors GROUP BY root`,
      [[...new Set(samples.map((s) => s.category_id).filter(Boolean))]],
    );
    for (const r of names.rows) categoryPaths.set(r.root, r.path);
  }
  return decodeFlowContexts({instances,versions,forms,samples,tasks,categoryPaths:[...categoryPaths]});
}

const mainForm = (id?: string | null) => !!id && id.startsWith('standard-sample-form/');

// The shared template also serves legacy costing and Excel. Simplify the V2.1 business view.
function runtimeForm(definition: string, id: string, schema: FormSchema): FormSchema {
  if (definition !== selectionDefinitionId || !mainForm(id) ||
      schema.fields.some((field) => field.field_key === 'oa_contract_payment_days')) return schema;
  return {
    fields: schema.fields.filter(({ field_key, computed }) =>
      !computed && field_key !== 'final_price' &&
      !/^(buyer|pricing)_(food_|nonfood_|bom_(format|file|lines)$)/.test(field_key),
    ),
  };
}

export function decodeFlowContexts(data: {
  instances: (Omit<Instance,'graph'|'definition_id'> & {sample_id:string;version_id:string})[];
  versions: {id:string;definition_id:string;graph:FlowDefinition}[];
  forms: {id:string;snapshot:FormSchema}[];
  samples: FlowSample[];
  tasks: (Task & {instance_id:string})[];
  categoryPaths: [string,string[]][];
}) {
  const {instances,versions,forms,samples,tasks}=data;
  const categoryPaths=new Map(data.categoryPaths);
  const bindings = new Map(
    versions.map((v) => [
      v.id,
      {
        ...v,
        nodes: new Map(v.graph.nodes.map((n) => [n.node_key, n])),
        forms: new Map(
          forms
            .filter((f) => v.graph.nodes.some((n) => n.form_version_id === f.id || Object.values(n.category_forms ?? {}).includes(f.id)))
            .map((f) => [f.id, runtimeForm(v.definition_id, f.id, f.snapshot)]),
        ),
      },
    ]),
  );
  const byId = new Map(samples.map((s) => [s.id, s]));
  const byInstance = new Map<string, Task[]>();
  for (const task of tasks) {
    const list = byInstance.get(task.instance_id) ?? [];
    list.push(task);
    byInstance.set(task.instance_id, list);
  }
  return instances.map((i) => {
    const binding = bindings.get(i.version_id)!,
      sample = byId.get(i.sample_id)!;
    const values = binding.definition_id === selectionDefinitionId
      ? {
          ...readFieldValues(
            [[...binding.forms.entries()].find(([formId]) => mainForm(formId))?.[1] ?? emptyForm],
            sample,
          ),
          ...i.form_values?.$standard,
        }
      : readFieldValues([...binding.forms.values()], sample);
    const main = [...binding.forms.entries()].find(([formId]) => mainForm(formId))?.[1];
    if (binding.definition_id === selectionDefinitionId &&
      main?.fields.some((field) => field.field_key === 'oa_contract_payment_days')) {
      values.design_days ??= 5;
      values.sample_days ??= 5;
      values.inspection_days ??= 5;
      values.oa_contract_payment_days ??= 5;
      values.transport_days ??= 1;
      values.schedule_buffer_days ??= 2;
    }
    if ([standardDefinitionId,selectionDefinitionId].includes(binding.definition_id))
      Object.assign(values, {
        owner_id: sample.owner_id,
        owner_name: sample.owner_name,
        buyer_phone: sample.buyer_phone,
        sample_code: sample.code,
        category_family:
          pricingCategoryRouter(sample.category_id, categoryPaths.get(sample.category_id ?? '') ?? []) ===
          'pricing_food'
            ? 'food'
            : 'nonfood',
      });
    return {
      instance: { ...i, graph: binding.graph, definition_id: binding.definition_id },
      nodes: new Map([...binding.nodes].map(([key,n]) => {
        const id = sample.category_id && n.category_forms?.[sample.category_id];
        return [key,id ? {...n,form_version_id:id} : n];
      })),
      forms: binding.forms,
      sample,
      values,
      tasks: byInstance.get(i.id) ?? [],
    };
  });
}

export async function context(tx: Tx, id: string) {
  return (await contexts(tx, [id]))[0] ?? null;
}

export type Context = Awaited<ReturnType<typeof contexts>>[number];

export function nodeValues(c: Context, n: NodeConfig) {
  if (c.instance.definition_id !== selectionDefinitionId || !n.form_version_id ||
      mainForm(n.form_version_id)) return c.values;
  return c.instance.form_values?.[n.node_key] ?? {};
}

export function form(c: Context, n: NodeConfig) {
  const schema = n.form_version_id
    ? (c.forms.get(n.form_version_id) ?? fail('FORM_VERSION_MISSING', '流程表单版本缺失'))
    : emptyForm;
  if (![standardDefinitionId,selectionDefinitionId].includes(c.instance.definition_id)) return schema;
  const optionalField = n.node_key === 'N1_SUBMIT' ? 'buyer_quoted_price'
    : n.node_key === 'N2_WAREHOUSE_IN' ? 'shelf_id' : undefined;
  if (!optionalField) return schema;
  // Stock location belongs to the receipt and can be assigned after confirmation.
  return { ...schema, fields: schema.fields.map(field => field.field_key === optionalField
    ? { ...field, validation: { ...field.validation, required: false } } : field) };
}

export function node(c: Context, k: string) {
  return c.nodes.get(k) ?? fail('NODE_UNKNOWN', '流程节点无效');
}

export function selectNode(c: Context, actor: Actor, roles: string[], key?: string) {
  const assigned = c.tasks.filter((t) => ownerTask(t, actor, roles));
  if (key) {
    if (assigned.length ? !assigned.some((t) => t.node_id === key) : key !== c.instance.current_node_key)
      denied();
    return node(c, key);
  }
  const blind = assigned.find((t) => isBlindReviewNode(t.node_id));
  return node(c, blind?.node_id ?? assigned[0]?.node_id ?? c.instance.current_node_key);
}
