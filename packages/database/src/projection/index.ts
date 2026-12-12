import { projectFields, type FormSchema, type NodeConfig, type Values } from '../flow-fields.ts';

const legacyFieldNames: Record<string, string> = {
  category_id: 'categoryId',
  owner_id: 'ownerId',
  delivery_mode: 'deliveryMode',
};

interface ActorView {
  node: NodeConfig;
  form: FormSchema;
  values: Values;
  roleIds: string[];
}

export function projectSampleForActor(sample: { id: string; status: string }, actorView: ActorView): Values {
  const { node, form, values, roleIds } = actorView;
  const fields = projectFields(node, form, values, roleIds);
  const targets = new Map(form.fields.map(field => [field.field_key, field.storage_target.split(':')[1]]));
  const record: Values = {
    id: sample.id,
    status: sample.status,
    workflowManaged: true,
    images: [],
    units: [],
    exceptions: [],
    receipts: [],
    arrivalSummary: {},
    category: [],
  };
  for (const field of fields) {
    const target = targets.get(field.field_key)!;
    record[legacyFieldNames[target] ?? target] = field.value;
  }
  return record;
}
