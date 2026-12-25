import { reportAttachmentMime, sampleStatusLabels } from '@senche/constants';
import {
  canWriteWorkflowField,
  emptyWorkflowValue,
  workflowChoices, reviewChoice,
  workflowHistoryAction,
  type ReviewEntry,
  type ReviewField,
  type WorkflowAction,
} from '@senche/utils/workflow-stage';
import {
  buyerIdentityField,
  projectFields,
  type FormSchema,
  type NodeConfig,
  type FieldDiff,
  type Values,
} from '../flow-fields.ts';
import type { Context } from './context.ts';

export interface ReviewFacts {
  blind: boolean;
  definitionNumber: number;
  historyPage: number;
  hasMoreHistory: boolean;
  selected: string | null;
  tasks: {
    id: string;
    node: string;
    round: number;
    status: string;
    role?: string;
    assignee?: string;
  }[];
  schemas: Record<string, FormSchema>;
  refs: Record<string, { id: string; name: string }>;
  files: Record<
    string,
    {
      mime?: string;
      bytes: number;
      name?: string | null;
      field?: string;
      task?: string;
      form?: string;
    }
  >;
  submissions: Submission[];
}

interface Submission {
  id: string;
  task_id: string;
  form_version_id: string | null;
  at: string;
  ordinal: number;
  action_type: WorkflowAction | 'skip';
  source_client: string | null;
  actor: string | null;
  extra: boolean;
  note: string | null;
  incoming_from: string | null;
  payload: Values;
  field_diffs: FieldDiff[];
}

type Projected = ReturnType<typeof projectFields>[number];

// Restrict both the live fields and each historic revision before formatting or returning anything.
export function reviewFields(
  node: NodeConfig,
  schema: FormSchema,
  values: Values,
  roles: string[],
  blind: boolean,
  allowTaskInputs = false,
) {
  const fields = projectFields(node, schema, values, roles);
  if (!blind) return fields;
  const schemaByKey = new Map(schema.fields.map((field) => [field.field_key, field]));
  return fields.filter((field) => {
    const source = schemaByKey.get(field.field_key);
    if (!source || buyerIdentityField(source)) return false;
    // A specialist can enter their own findings. Buyer-supplied free text and
    // attachments remain masked even when the task permits reading them.
    if (allowTaskInputs && canWriteWorkflowField(field, 'submit')) return true;
    return ['select', 'multi_select', 'number', 'decimal', 'date'].includes(source.type);
  });
}

function display(c: Context, facts: ReviewFacts, field: Projected, value: unknown): string {
  if (emptyWorkflowValue(value)) return '未填写';
  if (field.type === 'image' || field.type === 'file')
    return (Array.isArray(value) ? value.length : 1) + ' 个附件';
  if (Array.isArray(value)) return value.map((item) => display(c, facts, field, item)).join('、');
  if (field.type === 'reference') {
    const ref = !facts.blind && field.reference && facts.refs[field.reference];
    return ref && ref.id === value ? ref.name : '已关联';
  }
  if (typeof value === 'object') return '已记录';
  const code = String(value);
  if (field.field_key === 'stage_code') {
    const stage = c.nodes.get(code) ?? c.instance.graph.nodes.find((n) => n.stage_code === code);
    if (stage) return stage.title;
    return Object.hasOwn(sampleStatusLabels, code)
      ? sampleStatusLabels[code as keyof typeof sampleStatusLabels]
      : '已记录';
  }
  if (['select', 'multi_select'].includes(field.type) && Object.hasOwn(workflowChoices, code))
    return reviewChoice(field.field_key,code);
  return code;
}

export function reviewField(
  c: Context,
  f: Projected,
  facts: ReviewFacts,
  diff?: FieldDiff,
  binding?: { task: string; form: string },
): ReviewField {
  const value = diff ? diff.new_value : f.value;
  const files =
    ['file', 'image'].includes(f.type) && !emptyWorkflowValue(value)
      ? (Array.isArray(value) ? value : [value])
          .filter((id): id is string => typeof id === 'string')
          .flatMap((id, index) => {
            const file = !facts.blind && Object.hasOwn(facts.files, id) && facts.files[id];
            if (!file) return [];
            if (
              file.field &&
              (file.field !== f.field_key ||
                file.form !== binding?.form ||
                file.task !== binding?.task)
            )
              return [];
            const suffix = id.split('.').pop()?.toLowerCase();
            const mime =
              file.mime ??
              (suffix && Object.hasOwn(reportAttachmentMime, suffix)
                ? reportAttachmentMime[suffix as keyof typeof reportAttachmentMime]
                : undefined);
            if (!mime) return [];
            return [{ id, label: file.name || '查看附件 ' + (index + 1), mime, bytes: file.bytes }];
          })
      : [];
  return {
    id: f.field_key,
    label: f.label,
    value: (diff ? display(c, facts, f, diff.old_value) + ' → ' : '') + display(c, facts, f, value),
    ...(f.required && emptyWorkflowValue(value) ? { missing: true } : {}),
    ...(files.length ? { files } : {}),
  };
}

export function reviewHistory(
  c: Context,
  n: NodeConfig,
  facts: ReviewFacts,
  roles: string[],
  extraId?: string,
) {
  const rounds = new Map(
    facts.tasks.filter((t) => t.node === n.node_key).map((t) => [t.id, t.round]),
  );
  return facts.submissions.flatMap((s): ReviewEntry[] => {
    if (s.extra !== !!extraId || (extraId && s.form_version_id !== extraId)) return [];
    const round = rounds.get(s.task_id);
    if (!round) return [];
    const schema = extraId
      ? facts.schemas[extraId]
      : s.form_version_id &&
          [n.form_version_id, ...Object.values(n.category_forms ?? {})].includes(s.form_version_id)
        ? c.forms.get(s.form_version_id)
        : undefined;
    // Historical values can be partial. Only explicit fields and recorded changes belong to this entry.
    const changes = new Map(s.field_diffs.map((d) => [d.field_key, d]));
    const values = {
      ...s.payload,
      ...Object.fromEntries(s.field_diffs.map((d) => [d.field_key, d.new_value])),
    };
    const fields = schema
      ? reviewFields(n, schema, values, roles, facts.blind)
          .filter((f) => Object.hasOwn(values, f.field_key))
          .map((f) =>
            reviewField(
              c,
              { ...f, value: values[f.field_key] ?? null },
              facts,
              changes.get(f.field_key),
              extraId ? { task: s.task_id, form: extraId } : undefined,
            ),
          )
      : [];
    const action = s.incoming_from
      ? (c.nodes.get(s.incoming_from)?.title ?? '上一步') + '退回'
      : s.extra && s.action_type === 'update'
        ? '暂存'
        : workflowHistoryAction(
            n.node_key,
            s.action_type,
            undefined,
            fields.some((f) => f.id === 'order_decision')
              ? (s.payload.order_decision ?? values.order_decision)
              : undefined,
          ).label;
    const targets = Array.isArray(s.payload.returnNodeKeys)
      ? s.payload.returnNodeKeys.flatMap((key) => c.nodes.get(key)?.title ?? [])
      : [];
    return [
      {
        id: s.id,
        round,
        at: s.at,
        action,
        fields,
        targets,
        actor: facts.blind ? '' : s.actor || '未记录办理人',
        source:
          s.source_client === 'web'
            ? 'Web'
            : s.source_client === 'miniprogram'
              ? '小程序'
              : s.source_client === 'excel_import'
                ? 'Excel 导入'
                : undefined,
        note: facts.blind ? undefined : s.note || undefined,
      },
    ];
  });
}
