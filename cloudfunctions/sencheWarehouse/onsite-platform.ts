import { createOnsiteReleaseService, MAX_BYTES } from './onsite-release.ts';
import type { OnsiteReleaseDependencies, ReleaseCatalog, ReleaseCatalogData, ReleaseObjects } from './onsite-release.ts';
import type { onsiteFormForShelves, parseOnsiteActionValues, parseOnsiteRelease } from './workflow/onsite-definition.ts';

type CatalogStorageRow = { _id: string; payload: string; revision: number };
type CatalogCollection = {
  where(query: { _id: string; revision?: number }): {
    limit(count: number): { get(): Promise<{ data: CatalogStorageRow[] }> };
    update(input: { data: Omit<CatalogStorageRow, '_id'> }): Promise<{ stats: { updated: number } }>;
  };
  add(input: { data: CatalogStorageRow }): Promise<unknown>;
};
type CosSettings = { SecretId: string; SecretKey: string; SecurityToken: string; Timeout: number };
type CosAddress = { Bucket: string; Region: string; Key: string };
type CosCallback<T> = (error: unknown, response?: T) => void;
type CosReadResponse = { Body?: string | Buffer };
type CosWriteResponse = { VersionId?: string; headers?: Record<string, string | undefined> };
type CosClient = {
  getObject(input: CosAddress & { VersionId: string; Range: string }, callback: CosCallback<CosReadResponse>): void;
  putObject(input: CosAddress & { Body: string; ContentType: string }, callback: CosCallback<CosWriteResponse>): void;
};
type OnsiteContract = {
  parseOnsiteRelease: typeof parseOnsiteRelease;
  onsiteFormForShelves: typeof onsiteFormForShelves;
  parseOnsiteActionValues: typeof parseOnsiteActionValues;
};
type PlatformOptions = Pick<OnsiteReleaseDependencies, 'readWarehouse' | 'commitWarehouse' | 'phoneAdmission'> & {
  database: { collection(name: string): CatalogCollection };
  deployment: { functionName: string };
  demoRelease?: { envId: string } | null;
  runningFunction?: string;
  env?: NodeJS.ProcessEnv;
  createCos(credentials: CosSettings): CosClient;
  contract: OnsiteContract;
};

export function createOnsitePlatform({ database, deployment, demoRelease, runningFunction, readWarehouse, commitWarehouse,
  phoneAdmission, createCos, contract, env = process.env }: PlatformOptions) {
  const envId = demoRelease?.envId || env.SENCHE_ONSITE_ENV_ID;
  const bucket = env.SENCHE_ONSITE_BUCKET;
  const region = env.SENCHE_ONSITE_BUCKET_REGION;
  const publisher = demoRelease ? 'sencheOnsitePublisherDemo' : 'sencheOnsitePublisher';
  const collectionName = demoRelease ? 'senche_demo_onsite_releases' : 'senche_erp_onsite_releases';
  if (!envId || !/^[a-z0-9-]{2,80}$/.test(envId) || !bucket || !/^[a-z0-9-]+-\d+$/.test(bucket) ||
      !region || !/^[a-z0-9-]+$/.test(region) || env.SENCHE_ONSITE_RELEASE_COLLECTION !== collectionName ||
      !runningFunction || ![deployment.functionName, publisher].includes(runningFunction)) return null;

  const collection = database.collection(collectionName);
  const docId = (workspaceId: string) => `onsite-${workspaceId}`;
  const catalog: ReleaseCatalog = {
    async read(workspaceId) {
      const { data } = await collection.where({ _id: docId(workspaceId) }).limit(1).get();
      const row = data[0];
      if (!row) return null;
      const payload = JSON.parse(row.payload) as ReleaseCatalogData;
      return { ...payload, revision: row.revision };
    },
    async commit(workspaceId, revision, data) {
      const payload = JSON.stringify(data);
      if (Buffer.byteLength(payload) > 384 * 1024) throw Object.assign(new Error('现场发布目录已达容量上限。'), { onsiteCode: 'CAPACITY' });
      if (revision === 0) {
        try { await collection.add({ data: { _id: docId(workspaceId), revision: 1, payload } }); return true; }
        catch (error) {
          if (!await catalog.read(workspaceId)) throw error;
          return false;
        }
      }
      const { stats } = await collection.where({ _id: docId(workspaceId), revision })
        .update({ data: { revision: revision + 1, payload } });
      return stats.updated === 1;
    },
  };

  function client() {
    const { TENCENTCLOUD_SECRETID: SecretId, TENCENTCLOUD_SECRETKEY: SecretKey, TENCENTCLOUD_SESSIONTOKEN: SecurityToken } = env;
    if (!SecretId || !SecretKey || !SecurityToken) throw new Error('COS role is not configured');
    return createCos({ SecretId, SecretKey, SecurityToken, Timeout: 8000 });
  }
  const address = (key: string): CosAddress => ({ Bucket: bucket, Region: region, Key: `${envId}/${key}` });
  function callCos<T>(send: (cos: CosClient, callback: CosCallback<T>) => void) {
    return new Promise<T>((resolve, reject) => {
      send(client(), (error, response) => {
        if (error) reject(error);
        else if (response === undefined) reject(new Error('COS returned no response'));
        else resolve(response);
      });
    });
  }
  const objects: ReleaseObjects = {
    async read(key, versionId) {
      const response = await callCos<CosReadResponse>((cos, done) => cos.getObject({ ...address(key),
        VersionId: versionId, Range: `bytes=0-${MAX_BYTES}` }, done));
      return response.Body;
    },
    async write(key, contents) {
      const response = await callCos<CosWriteResponse>((cos, done) => cos.putObject({ ...address(key),
        Body: contents, ContentType: 'application/json; charset=utf-8' }, done));
      const versionId = response.VersionId || response.headers?.['x-cos-version-id'];
      if (!versionId || versionId === 'null') throw new Error('COS bucket versioning is required');
      return versionId;
    },
  };
  const { parseOnsiteRelease, onsiteFormForShelves, parseOnsiteActionValues } = contract;
  const service = createOnsiteReleaseService({ objects, catalog, parseRelease: parseOnsiteRelease,
    readWarehouse, commitWarehouse, phoneAdmission });
  return { ...service, formForShelves: onsiteFormForShelves, parseActionValues: parseOnsiteActionValues, publisher, envId };
}
