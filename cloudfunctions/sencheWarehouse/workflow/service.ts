import { errorCode } from '@senche/constants';
import { createHash } from 'node:crypto';
import { chooseRoute, collectValues, id, nodeActions, nodeForm, object, parseDefinition, requireThat, runtimeValues, text, validatePublished, WorkflowError } from './definition.ts';
import type { Definition } from './definition.ts';
import type { BusinessValues } from '@senche/utils/form-schema';

const api = ['getDraft', 'saveDraft', 'publish', 'getInstance', 'getDatasetRows', 'getRuntime', 'getProgress', 'start', 'complete'] as const;
type Operation = typeof api[number];
type Receipt = { requestId: string; digest: string; revision: number };
type Template = {
  draft: Definition | null;
  published: { version: number; definition: Definition; actorId: string; at: string } | null;
};
type Instance = {
  sampleId: string;
  definition: Definition;
  templateVersion: number;
  currentNodeId: string;
  status: 'active' | 'finished';
  completed: Record<string, string[]>;
  sampleFields: Record<string, string>;
  events: {
    actorId: string; at: string; nodeId: string; target: string; taskId?: string;
    transitionId?: string; reason?: string; reopened?: string[]; action?: string; approverName?: string;
    datasetRows?: { datasetId: string; formId: string; values: BusinessValues }[];
    fields: BusinessValues; writes: Record<string, string>;
  }[];
};
type Entry<T> = { revision: number; state: T; receipts: Receipt[] };
export type Document = Entry<Template | Instance>;
export interface WorkflowStore {
  read(key: string): Promise<Document | null>;
  insert(key: string, record: Document): Promise<boolean>;
  update(key: string, expectedRevision: number, record: Document): Promise<boolean>;
  updateApproval?(key: string, expectedRevision: number, record: Document, expectedWarehouseRevision: number): Promise<boolean>;
}
export type Context = {
  workspaceId: string;
  actorId: string;
  isAdmin: boolean;
  sampleIds: ReadonlySet<string>;
  actorName?: string;
  approvalSampleIds?: ReadonlySet<string>;
  approvalCandidates?: ReadonlySet<string>;
  warehouseRevision?: number;
};

const blankTemplate = (): Template => ({ draft: null, published: null });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const keyFor = (context: Context, sampleId?: string) =>
  digest(JSON.stringify([context.workspaceId, sampleId === undefined ? 'template' : 'instance', sampleId ?? '']));
const stamp = () => new Date().toISOString();

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') {
    const input = object(value);
    return Object.fromEntries(Object.keys(input).sort().map(key => [key, ordered(input[key])]));
  }
  return value;
}

function revision(value: unknown) {
  requireThat(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, '缺少预期版本。');
  return value;
}

function currentState<T extends Template | Instance>(existing: Document | null): Entry<T> | null {
  if (!existing) return null;
  return existing as Entry<T>;
}

async function commit<T extends Template | Instance>(store: WorkflowStore, key: string, record: Entry<T> | null,
  state: T, operation: Receipt, expectedWarehouseRevision?: number) {
  const next = { revision: operation.revision, state, receipts: [...(record?.receipts ?? []), operation] };
  requireThat(Buffer.byteLength(JSON.stringify(next)) <= 240 * 1024, '工作流记录达到容量限制。', 'WORKFLOW_CAPACITY');
  let ok;
  if (expectedWarehouseRevision === undefined) {
    ok = record ? await store.update(key, record.revision, next) : await store.insert(key, next);
  } else {
    requireThat(record && store.updateApproval, '审核需要仓库权限与流程的原子校验。', errorCode.workflowSetup);
    ok = await store.updateApproval(key, record.revision, next, revision(expectedWarehouseRevision));
  }
  if (!ok) {
    const current = await store.read(key);
    const replay = findReceipt(current, operation.requestId, operation.digest);
    requireThat(replay, '流程已更新，请刷新后重试。', errorCode.workflowConflict);
    return { revision: replay.revision, replayed: true };
  }
  return { revision: next.revision, replayed: false };
}

function findReceipt(record: Document | null, requestId: string, fingerprint: string) {
  const replay = record?.receipts.find(item => item.requestId === requestId);
  requireThat(!replay || replay.digest === fingerprint, '操作编号已被其他内容使用。', errorCode.workflowConflict);
  return replay;
}

function templateView(record: Entry<Template> | null) {
  return { revision: record?.revision ?? 0, draft: record?.state.draft ?? null, publishedVersion: record?.state.published?.version ?? 0 };
}

function instanceView(record: Entry<Instance>) {
  const { state, revision } = record;
  const nodes = state.definition.nodes;
  const current = nodes.find(node => node.id === state.currentNodeId);
  const taskIds = nodes.filter(node => node.parentId === current?.id).map(node => node.id);
  const done = state.completed[state.currentNodeId] ?? [];
  return {
    revision, sampleId: state.sampleId, templateVersion: state.templateVersion, status: state.status,
    definition: state.definition, currentNodeId: state.currentNodeId, pendingTasks: taskIds.filter(task => !done.includes(task)),
    sampleFields: state.sampleFields, events: state.events,
  };
}

function progressView(state: Instance, visibleNodes?: ReadonlySet<string>) {
  const attended = new Set(state.events.map((event) => event.nodeId));
  const taken = new Set(state.events.flatMap((event) => event.transitionId ? [event.transitionId] : []));
  const nodes = state.definition.nodes.filter(node => !visibleNodes || visibleNodes.has(node.id)).map((node) => {
    const current = state.currentNodeId === (node.parentId || node.id);
    const visited = node.parentId ? (state.completed[node.parentId] ?? []).includes(node.id)
      : attended.has(node.id) || (current && state.status === 'finished');
    const status = current && state.status === 'active' && (!node.parentId || !visited) ? 'active'
      : visited ? 'done' : state.status === 'finished' ? 'skipped' : 'waiting';
    let at = '';
    let approverName: string | undefined;
    if (status === 'done') {
      for (let index = state.events.length - 1; index >= 0; index -= 1) {
        const event = state.events[index];
        if (node.parentId ? event.taskId === node.id : (event.nodeId === node.id && event.target !== node.id)
          || (current && state.status === 'finished' && event.target === node.id)) {
          at = event.at;
          if (node.kind === 'approval') approverName = event.approverName;
          break;
        }
      }
    }
    return { id: node.id, title: node.title, kind: node.kind, parentId: node.parentId ?? '', status,
      at, ...(approverName ? { approverName } : {}) };
  });
  const transitions = state.definition.transitions.filter(transition => !visibleNodes ||
    (visibleNodes.has(transition.from) && visibleNodes.has(transition.to))).map(transition => ({
    id: transition.id, title: transition.title, from: transition.from, to: transition.to,
    rework: Boolean(transition.rework), taken: taken.has(transition.id),
  }));
  return { templateVersion: state.templateVersion, nodes, transitions };
}

function currentNode(state: Instance) {
  return state.definition.nodes.find(node => node.id === state.currentNodeId);
}

function canComplete(node: Definition['nodes'][number], context: Context, sampleId: string) {
  if (node.kind !== 'approval') return context.isAdmin;
  return (context.approvalSampleIds ?? context.sampleIds).has(sampleId) && node.candidateIds?.includes(context.actorId) === true;
}

function approvalNodesVisibleTo(state: Instance, context: Context) {
  const approved = new Set(state.events.filter(event => event.approverName).map(event => event.nodeId));
  return new Set(state.definition.nodes.filter(node => node.kind === 'approval' && canComplete(node, context, state.sampleId) &&
    (approved.has(node.id) || (state.status === 'active' && node.id === state.currentNodeId))).map(node => node.id));
}

function runtimeView(instance: Entry<Instance>, context: Context, visibleNodes?: ReadonlySet<string>) {
  const { state, revision } = instance;
  const progress = progressView(state, visibleNodes);
  const node = currentNode(state);
  const tasks = node && (!visibleNodes || visibleNodes.has(node.id)) && canComplete(node, context, state.sampleId) && state.status === 'active' ? (node.kind === 'group'
    ? state.definition.nodes.filter(item => item.parentId === node.id && !state.completed[node.id]?.includes(item.id))
    : [node]) : [];
  const actions = (node ? nodeActions(state.definition, node.id) : []).map(({ edge, value }) => {
    const reopenTasks = edge.rework
      ? state.definition.nodes.filter(item => item.parentId === edge.to && state.completed[edge.to]?.includes(item.id))
        .map(item => ({ id: item.id, title: item.title }))
      : [];
    return { value, title: edge.title, rework: Boolean(edge.rework), reopenTasks };
  });
  const currentNodeId = !visibleNodes || visibleNodes.has(state.currentNodeId) ? state.currentNodeId : '';
  return { ...progress, revision, status: state.status, currentNodeId,
    tasks: tasks.map(task => ({ id: task.id, title: task.title,
      ...(task.parentId ? { taskId: task.id } : {}), ...(task.kind === 'approval' ? { kind: 'approval' as const } : {}),
      form: nodeForm(state.definition, task), actions })) };
}

function complete(state: Instance, input: Record<string, unknown>, context: Context) {
  requireThat(state.status === 'active', '该流程已结束。', errorCode.workflowConflict);
  const node = currentNode(state);
  requireThat(node && id(input.nodeId) === node.id, '当前节点已变化。', errorCode.workflowConflict);
  requireThat(canComplete(node, context, state.sampleId), '当前成员没有此节点的办理权限。', errorCode.workflowAccess);
  let approverName: string | undefined;
  if (node.kind === 'approval') {
    requireThat(!Object.keys(object(input.values ?? {})).length && input.selectedAction === undefined && (input.formId ?? '') === '',
      '审核通过无需填写表单或选择分支。');
    approverName = text(context.actorName);
  }
  const isGroup = node.kind === 'group';
  const taskId = isGroup ? id(input.taskId) : undefined;
  requireThat(isGroup || input.taskId === undefined, '当前节点没有并行任务。');
  const task = isGroup ? state.definition.nodes.find(entry => entry.id === taskId && entry.parentId === node.id) : node;
  requireThat(task, '无法办理该并行任务。');
  const siblings = state.definition.nodes.filter(entry => entry.parentId === node.id);
  const previous = state.completed[node.id] ?? [];
  requireThat(!taskId || !previous.includes(taskId), '任务已办结。', errorCode.workflowConflict);
  const collected = collectValues(state.definition, task, input.runtime === true ? runtimeValues(state.definition, task, input) : input.values ?? {});
  const done = taskId ? [...previous, taskId] : [];
  const waiting = isGroup && siblings.some(sibling => !done.includes(sibling.id));
  const route = waiting ? null : chooseRoute(state.definition, node.id, collected.values);
  requireThat(waiting || route, '没有可匹配的分支。');
  const target = route ? state.definition.nodes.find(item => item.id === route.to) : node;
  requireThat(target, '分支目标节点不存在。');
  const completed = { ...state.completed };
  if (isGroup) completed[node.id] = done;
  let reopened: string[] | undefined;
  const reason = route?.rework ? text(input.reason, 240) : undefined;
  if (target.kind === 'group' && route) {
    if (route.rework) {
      requireThat(Array.isArray(input.reopenTaskIds) && input.reopenTaskIds.length > 0 && input.reopenTaskIds.length <= 24, '请选择需要退回的子任务。');
      reopened = input.reopenTaskIds.map(id);
      const old = completed[target.id] ?? [];
      requireThat(new Set(reopened).size === reopened.length && reopened.every(entry => old.includes(entry)), '只能退回已完成的对应子任务。');
      completed[target.id] = old.filter(entry => !reopened?.includes(entry));
    } else completed[target.id] = [];
  }
  const event: Instance['events'][number] = {
    actorId: context.actorId, at: stamp(), nodeId: node.id, target: target.id,
    ...(approverName ? { approverName } : {}),
    ...(taskId ? { taskId } : {}),
    ...(route ? { transitionId: route.id } : {}),
    ...(reason ? { reason } : {}),
    ...(reopened ? { reopened } : {}),
    ...(collected.values.action ? { action: collected.values.action } : {}),
    ...(collected.datasetRows?.length ? { datasetRows: collected.datasetRows } : {}),
    fields: collected.records, writes: collected.writes,
  };
  return {
    ...state, completed, currentNodeId: target.id, status: target.kind === 'end' ? 'finished' as const : 'active' as const,
    sampleFields: { ...state.sampleFields, ...collected.writes }, events: [...state.events, event],
  };
}

export function createWorkflowService(store: WorkflowStore) {
  return async (name: string, argument: unknown, context: Context) => {
    try {
      requireThat(name.startsWith('workflow.'), '未知流程操作。');
      const action = api.find(item => item === name.slice('workflow.'.length)) as Operation | undefined;
      requireThat(action, '未知流程操作。');
      const participantAction = action === 'getProgress' || action === 'getRuntime' || action === 'complete';
      requireThat(participantAction || action === 'getDatasetRows' || context.isAdmin, '当前成员没有流程办理权限。', errorCode.workflowAccess);
      const input = object(argument ?? {});
      const isTemplate = action === 'getDraft' || action === 'saveDraft' || action === 'publish';
      const sampleId = isTemplate ? undefined : id(input.sampleId);
      const inSampleScope = !sampleId || context.sampleIds.has(sampleId);
      requireThat(inSampleScope || (sampleId && participantAction && context.approvalSampleIds?.has(sampleId)),
        '样品不存在、已归档或无访问权限。', errorCode.workflowAccess);
      const key = keyFor(context, sampleId);
      const record = await store.read(key);
      const template = isTemplate ? currentState<Template>(record) : null;
      const instance = isTemplate ? null : currentState<Instance>(record);
      let visibleNodes: ReadonlySet<string> | undefined;
      if (!inSampleScope || (action === 'complete' && !context.isAdmin)) {
        const approvalNodes = instance ? approvalNodesVisibleTo(instance.state, context) : undefined;
        requireThat(approvalNodes?.size, '当前成员没有流程办理权限。', errorCode.workflowAccess);
        if (!inSampleScope) visibleNodes = approvalNodes;
      }
      if (action === 'getDraft') return { ok: true, data: templateView(template) };
      if (action === 'getProgress') return { ok: true, data: instance ? progressView(instance.state, visibleNodes) : null };
      if (action === 'getRuntime') return { ok: true, data: instance ? runtimeView(instance, context, visibleNodes) : null };
      if (action === 'getDatasetRows') return { ok: true, data: instance?.state.events.flatMap(event =>
        (event.datasetRows ?? []).map(row => ({ datasetId: row.datasetId, nodeId: event.taskId || event.nodeId,
          at: event.at, values: row.values, ...(context.isAdmin ? { actorId: event.actorId } : {}) }))) ?? [] };
      if (action === 'getInstance') return { ok: true, data: instance ? instanceView(instance) : null };

      const requestId = id(input.requestId);
      requireThat(requestId.length >= 16, '操作编号无效。');
      const fingerprint = digest(JSON.stringify(ordered([context.actorId, action, input])));
      const replay = findReceipt(record, requestId, fingerprint);
      if (replay) return { ok: true, data: { revision: replay.revision, replayed: true } };
      const previousRevision = record?.revision ?? 0;
      requireThat(action === 'start' ? !record : revision(input.expectedRevision) === previousRevision, '流程已更新，请刷新后重试。', errorCode.workflowConflict);
      const receipt = { requestId, digest: fingerprint, revision: previousRevision + 1 };

      if (action === 'saveDraft') {
        const state = { ...(template?.state ?? blankTemplate()), draft: parseDefinition(input.draft) };
        return { ok: true, data: await commit(store, key, template, state, receipt) };
      }
      if (action === 'publish') {
        const current = template?.state;
        const definition = input.definition === undefined ? current?.draft : parseDefinition(input.definition);
        requireThat(definition, '请先保存草稿。');
        validatePublished(definition);
        for (const node of definition.nodes) {
          if (node.kind === 'approval') {
            requireThat(node.candidateIds?.every(candidate => !/^mock-/i.test(candidate) && context.approvalCandidates?.has(candidate)),
              `「${node.title}」的候选人须为当前启用的仓库成员，示例成员仅供试办。`);
          }
        }
        const version = (current?.published?.version ?? 0) + 1;
        const state = { ...(current ?? blankTemplate()), published: {
          version, definition, actorId: context.actorId, at: stamp(),
        } };
        const saved = await commit(store, key, template, state, receipt);
        return { ok: true, data: { ...saved, publishedVersion: version } };
      }
      if (action === 'start') {
        const published = currentState<Template>(await store.read(keyFor(context)))?.state.published;
        requireThat(published && sampleId, '请先发布流程模板。');
        requireThat(input.templateVersion === published.version, '流程模板已更新，请刷新后重试。', errorCode.workflowConflict);
        const start = published.definition.nodes.find(node => node.kind === 'start');
        requireThat(start, '发布模板缺少开始节点。');
        const state: Instance = {
          sampleId, definition: published.definition, templateVersion: published.version, currentNodeId: start.id,
          status: 'active', completed: {}, sampleFields: {}, events: [
            { actorId: context.actorId, at: stamp(), nodeId: start.id, target: start.id, fields: {}, writes: {} },
          ],
        };
        return { ok: true, data: await commit(store, key, null, state, receipt) };
      }
      requireThat(instance, '该样品还没有启动流程。');
      const warehouseRevision = currentNode(instance.state)?.kind === 'approval' ? context.warehouseRevision : undefined;
      const next = complete(instance.state, input, context);
      return { ok: true, data: await commit(store, key, instance, next, receipt, warehouseRevision) };
    } catch (error) {
      if (error instanceof WorkflowError) return { ok: false, code: error.code, message: error.message };
      return { ok: false, code: 'WORKFLOW_STORAGE', message: '暂时无法访问流程存储，请稍后重试。' };
    }
  };
}
