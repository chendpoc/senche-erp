type FlowRecord = Record<string, unknown>;
interface FlowField extends FlowRecord {
  field_key: string;
  label: string;
  type: string;
  storage_target: string;
  excel_column_key: string;
}
interface NodeSpec extends FlowRecord {
  node_key: string;
  title: string;
  kind: string;
  stage_code: string;
  form_version_id?: string;
  assignee_policy: { kind: string; id?: string };
  allowed_actions: string[];
  field_permissions: Record<string, string>;
  role_permissions?: Record<string, Record<string, string>>;
}
interface EdgeSpec extends FlowRecord {
  from: string;
  to: string;
}
interface EditableDraft<T> {
  id: string;
  name: string;
  version: number;
  state: string;
  active_version_id?: string;
  draft: T;
}
type Design = EditableDraft<{ nodes: NodeSpec[]; transitions: EdgeSpec[] }>;
type FormDesign = EditableDraft<{ fields: FlowField[] }>;
const permissionChoices = [
  { id: "hidden", name: "隐藏" },
  { id: "readonly", name: "只读" },
  { id: "fill_once", name: "仅填一次" },
  { id: "supplement_only", name: "只可补空" },
  { id: "editable", name: "可更新" },
];
const flowNames = {
  submit: "提交",
  supplement: "补录",
  update: "更新",
  approve: "审批",
  reject: "退回",
};
const actionChoices = Object.entries(flowNames).map(([id, name]) => ({
  id,
  name,
}));
let designs: Design[] = [],
  formDesigns: FormDesign[] = [],
  selectedDesign = "",
  selectedForm = "",
  selectedField = "",
  selectedNode = "";
let roleOverride = "";
const scopeOf = () => state?.workspace?.id + "|" + state?.user.id;
async function readDesigns() {
  const [w, f] = await Promise.all([
    flowApi.workflowList<{ rows: Design[] }>([{}]),
    flowApi.formList<{ rows: FormDesign[] }>([{}]),
  ]);
  designs = w.rows;
  formDesigns = f.rows;
}
const selected = () => designs.find((row) => row.id === selectedDesign);
const chosenForm = () => formDesigns.find((row) => row.id === selectedForm);
function codeChoices(keys: string[]) {
  return keys.map((id) => ({ id, name: id }));
}
function labeledSelect(
  name: string,
  label: string,
  list: Choice[],
  value = "",
) {
  return "<label>" + label + select(name, list, "请选择", value) + "</label>";
}
