import { createHash } from 'node:crypto';
import type { OnsiteRelease } from './workflow/onsite-definition.ts';

export const MAX_BYTES = 60_000;
const WORKSPACE = /^[a-f0-9]{16}$/;
const HASH = /^[a-f0-9]{64}$/;
const REQUEST = /^[a-z0-9-]{16,96}$/i;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const matches = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value);

type OnsiteErrorCode = 'ONSITE_ACCESS' | 'ONSITE_CONFLICT' | 'ONSITE_INVALID' | 'ONSITE_SETUP' | 'CAPACITY';
type Input = Record<string, unknown>;
export type WarehouseDocument = { principal?: {userId:string;identity:string;permissions:string[]}; payload?: string; revision: number; authorize?(identity:string, userId?:string, phone?:string, webKey?:string):void };
type WarehouseMember = { id: string; role: string; active?: boolean };
type WarehouseData = {
  state: { users: WarehouseMember[] };
  members: Record<string, string | undefined>;
  people?: { phones?: Record<string,string> };
  webAccess?: Record<string, { kind: string; identity: string; expires: number } | undefined>;
  onsiteRelease?: { releaseId: string; revision: number; requestId: string; actorId: string; activatedAt: string };
};
export type PhoneAdmission = (data: WarehouseData, identity: string, member: WarehouseMember) => unknown;
type ReleaseEntry = {
  releaseId: string;
  releaseTag: string;
  key: string;
  digest: string;
  versionId: string;
  schemaVersion: OnsiteRelease['schemaVersion'];
  publishedAt: string;
  publisherId: string;
};
export type ReleaseCatalogData = {
  releases: Record<string, ReleaseEntry>;
  requests: Record<string, { fingerprint: string; releaseId: string }>;
};
export type ReleaseCatalog = {
  read(workspaceId: string): Promise<(ReleaseCatalogData & { revision: number }) | null>;
  commit(workspaceId: string, revision: number, data: ReleaseCatalogData): Promise<boolean>;
};
export type ReleaseObjects = {
  read(key: string, versionId: string): Promise<string | Buffer | undefined>;
  write(key: string, contents: string): Promise<string>;
};
export type OnsiteReleaseDependencies = {
  objects: ReleaseObjects;
  catalog: ReleaseCatalog;
  parseRelease: (input: unknown) => OnsiteRelease;
  readWarehouse: () => Promise<WarehouseDocument | null | undefined>;
  commitWarehouse: (revision: number, payload: string) => Promise<boolean>;
  phoneAdmission: PhoneAdmission;
  now?: () => number;
  warehousePayloadLimit?: number;
};

function fail(code: OnsiteErrorCode, message: string): never {
  throw Object.assign(new Error(message), { onsiteCode: code });
}

function serialize(value: OnsiteRelease) {
  const contents = JSON.stringify(value);
  if (!contents || Buffer.byteLength(contents) > MAX_BYTES) fail('ONSITE_INVALID', '流程和表单合计不能超过 60 KB。');
  return contents;
}

function rootFor(workspaceId: string) {
  if (!WORKSPACE.test(workspaceId)) fail('ONSITE_ACCESS', '无权使用此发布空间。');
  return `senche-onsite/${workspaceId}`;
}

function webPublisher(doc: WarehouseDocument | null | undefined, credential: unknown, now: number, phoneAdmission: PhoneAdmission) {
  if (!doc?.payload || !matches(credential, HASH)) fail('ONSITE_ACCESS', '发布需要有效的网页管理员会话。');
  const data = JSON.parse(doc.payload) as WarehouseData;
  if(doc.principal){
    const member = data.state.users.find(user=>user.id===doc.principal?.userId);
    if(!member?.active) fail('ONSITE_ACCESS','发布需要启用的账号');
    doc.authorize?.(doc.principal.identity,member.id,data.people?.phones?.[member.id]);
    return {data,member,revision:doc.revision};
  }
  const grant = data.webAccess?.[sha256(credential)];
  if (grant?.kind !== 'session' || typeof grant.identity !== 'string' || !Number.isSafeInteger(grant.expires) || grant.expires <= now) {
    fail('ONSITE_ACCESS', '当前网页成员没有发布权限。');
  }
  const member = data.state.users.find(user => user.id === data.members[grant.identity]);
  if (member?.role !== 'admin' || phoneAdmission(data, grant.identity, member)) fail('ONSITE_ACCESS', '当前网页成员没有发布权限。');
  doc.authorize?.(grant.identity, member.id, data.people?.phones?.[member.id], sha256(credential));
  return { data, member, revision: doc.revision };
}

function publicRelease(entry: ReleaseEntry) {
  return { releaseId: entry.releaseId, releaseTag: entry.releaseTag, publishedAt: entry.publishedAt };
}

export function createOnsiteReleaseService({ objects, catalog, parseRelease, readWarehouse, commitWarehouse, phoneAdmission,
  now = Date.now, warehousePayloadLimit = 384 * 1024 }: OnsiteReleaseDependencies) {
  const authorized = (doc: WarehouseDocument | null | undefined, credential: unknown) => webPublisher(doc, credential, now(), phoneAdmission);

  function normalize(definition: unknown) {
    try { return parseRelease(definition); }
    catch (error) { fail('ONSITE_INVALID', error instanceof Error ? error.message : '现场办理定义无效。'); }
  }

  async function readObject(key: string, versionId: string, digest: string) {
    const contents = await objects.read(key, versionId);
    if (!contents || Buffer.byteLength(contents) > MAX_BYTES || sha256(contents) !== digest) {
      fail('ONSITE_SETUP', '流程文件不可用或摘要不一致。');
    }
    return normalize(JSON.parse(typeof contents === 'string' ? contents : contents.toString('utf8')));
  }

  async function loadRelease(workspaceId: string, releaseId: string) {
    if (!matches(releaseId, HASH)) fail('ONSITE_SETUP', '批次缺少有效的流程版本。');
    const root = rootFor(workspaceId);
    const row = (await catalog.read(workspaceId))?.releases?.[releaseId];
    if (!row || row.releaseId !== releaseId || row.key !== `${root}/releases/${releaseId}/${row.digest}.json` ||
        !HASH.test(row.digest || '') || typeof row.versionId !== 'string' || !row.versionId) {
      fail('ONSITE_SETUP', '找不到批次绑定的流程版本。');
    }
    return { ...publicRelease(row), definition: await readObject(row.key, row.versionId, row.digest) };
  }

  async function publish(workspaceId: string, input: Input, credential: unknown, root: string) {
    const { draftId, draftVersionId, releaseTag, requestId } = input;
    if (!matches(draftId, HASH) || typeof draftVersionId !== 'string' || !draftVersionId ||
        !matches(releaseTag, TAG) || !matches(requestId, REQUEST)) fail('ONSITE_INVALID', '请选择已核对的草稿并填写版本标签。');
    const fingerprint = sha256(JSON.stringify([draftId, draftVersionId, releaseTag]));
    const releaseId = sha256(JSON.stringify([workspaceId, releaseTag]));
    let stored: ReleaseEntry | undefined;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { member } = authorized(await readWarehouse(), credential);
      const current = await catalog.read(workspaceId);
      const requestKey = sha256(JSON.stringify([member.id, requestId]));
      const previous = current?.requests?.[requestKey];
      if (current && previous) {
        if (previous.fingerprint !== fingerprint) fail('ONSITE_CONFLICT', '此发布请求编号已用于其他内容。');
        return publicRelease(current.releases[previous.releaseId]);
      }
      if (current?.releases?.[releaseId]) fail('ONSITE_CONFLICT', '此版本标签已发布，请使用新的标签。');
      if (!stored) {
        const definition = await readObject(`${root}/drafts/${draftId}.json`, draftVersionId, draftId);
        const contents = serialize(definition);
        const digest = sha256(contents);
        const key = `${root}/releases/${releaseId}/${digest}.json`;
        const versionId = await objects.write(key, contents);
        await readObject(key, versionId, digest);
        stored = { releaseId, releaseTag, key, digest, versionId, schemaVersion: definition.schemaVersion,
          publishedAt: new Date(now()).toISOString(), publisherId: member.id };
      }
      authorized(await readWarehouse(), credential);
      const next = { releases: { ...current?.releases, [releaseId]: stored },
        requests: { ...current?.requests, [requestKey]: { fingerprint, releaseId } } };
      if (await catalog.commit(workspaceId, current?.revision ?? 0, next)) return publicRelease(stored);
    }
    fail('ONSITE_CONFLICT', '发布目录正在更新，请使用原编号重试。');
  }

  async function activate(workspaceId: string, input: Input, credential: unknown) {
    const { releaseId, expectedRevision, requestId } = input;
    if (!matches(releaseId, HASH) || !matches(requestId, REQUEST) || typeof expectedRevision !== 'number' ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      fail('ONSITE_INVALID', '请选择有效的发布版本并刷新启用状态。');
    }
    let verified = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { data, member, revision: warehouseRevision } = authorized(await readWarehouse(), credential);
      const publication = data.onsiteRelease;
      if (publication?.requestId === requestId && publication.actorId === member.id) {
        if (publication.releaseId !== releaseId || publication.revision !== expectedRevision + 1) fail('ONSITE_CONFLICT', '此启用请求编号已用于其他内容。');
        return { releaseId, revision: publication.revision };
      }
      if ((publication?.revision ?? 0) !== expectedRevision) fail('ONSITE_CONFLICT', '生效版本已变化，请刷新后重试。');
      if (!verified) {
        await loadRelease(workspaceId, releaseId);
        verified = true;
        continue; // Recheck the session and warehouse version after reading COS.
      }
      const revision = expectedRevision + 1;
      data.onsiteRelease = { releaseId, revision, requestId, actorId: member.id, activatedAt: new Date(now()).toISOString() };
      const payload = JSON.stringify(data);
      if (Buffer.byteLength(payload) > warehousePayloadLimit) fail('CAPACITY', '试点仓库已达容量上限。');
      if (await commitWarehouse(warehouseRevision, payload)) return { releaseId, revision };
    }
    fail('ONSITE_CONFLICT', '仓库正在更新，请使用原编号重试。');
  }

  async function manage(workspaceId: string, action: string, input: unknown, credential: unknown) {
    try {
      const root = rootFor(workspaceId);
      const { data } = authorized(await readWarehouse(), credential);
      if (action === 'onsite.listReleases') {
        const releases = Object.values((await catalog.read(workspaceId))?.releases ?? {}).map(publicRelease);
        return { ok: true, data: { releases, activeReleaseId: data.onsiteRelease?.releaseId || '', revision: data.onsiteRelease?.revision ?? 0 } };
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('ONSITE_INVALID', '现场发布参数无效。');
      const request = input as Input;
      if (action === 'onsite.saveDraft') {
        const definition = normalize(request.definition);
        const contents = serialize(definition);
        const draftId = sha256(contents);
        const key = `${root}/drafts/${draftId}.json`;
        const draftVersionId = await objects.write(key, contents);
        await readObject(key, draftVersionId, draftId);
        return { ok: true, data: { draftId, draftVersionId, nodeCount: definition.nodes.length, actionCount: definition.actions.length } };
      }
      if (action === 'onsite.publish') return { ok: true, data: await publish(workspaceId, request, credential, root) };
      if (action === 'onsite.activate') return { ok: true, data: await activate(workspaceId, request, credential) };
      return { ok: false, code: 'ACTION', message: '不支持此操作。' };
    } catch (error) {
      const domainError = error instanceof Error && 'onsiteCode' in error && typeof error.onsiteCode === 'string';
      return domainError ? { ok: false, code: error.onsiteCode, message: error.message }
        : { ok: false, code: 'ONSITE_SETUP', message: '现场发布暂时不可用，请稍后核实。' };
    }
  }

  return { loadRelease, manage };
}
