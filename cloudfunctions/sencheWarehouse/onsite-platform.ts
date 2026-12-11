import { runtimeEnvironment } from './config/env.ts';
import { createOnsiteReleaseService, MAX_BYTES } from './onsite-release.ts';
import type { OnsiteReleaseDependencies, ReleaseCatalog, ReleaseObjects } from './onsite-release.ts';
import type { onsiteFormForShelves, parseOnsiteActionValues, parseOnsiteRelease } from './workflow/onsite-definition.ts';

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
  catalog: ReleaseCatalog;
  deployment: { functionName: string };
  demoRelease?: { envId: string } | null;
  runningFunction?: string;
  env?: NodeJS.ProcessEnv;
  createCos(credentials: CosSettings): CosClient;
  contract: OnsiteContract;
};

export function createOnsitePlatform({ catalog, deployment, demoRelease, runningFunction, readWarehouse, commitWarehouse,
  phoneAdmission, createCos, contract, env = runtimeEnvironment() }: PlatformOptions) {
  const envId = demoRelease?.envId || env.SENCHE_ONSITE_ENV_ID;
  const bucket = env.SENCHE_ONSITE_BUCKET;
  const region = env.SENCHE_ONSITE_BUCKET_REGION;
  const publisher = demoRelease ? 'sencheOnsitePublisherDemo' : 'sencheOnsitePublisher';
  if (!envId || !/^[a-z0-9-]{2,80}$/.test(envId) || !bucket || !/^[a-z0-9-]+-\d+$/.test(bucket) ||
      !region || !/^[a-z0-9-]+$/.test(region) ||
      !runningFunction || ![deployment.functionName, publisher].includes(runningFunction)) return null;

  function client() {
    const { TENCENTCLOUD_SECRETID: SecretId, TENCENTCLOUD_SECRETKEY: SecretKey, TENCENTCLOUD_SESSIONTOKEN: SecurityToken } = env;
    if (!SecretId || !SecretKey) throw new Error('COS role is not configured');
    return createCos({ SecretId, SecretKey, SecurityToken: SecurityToken || '', Timeout: 8000 });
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
    readWarehouse, commitWarehouse, phoneAdmission, warehousePayloadLimit: Infinity });
  return { ...service, formForShelves: onsiteFormForShelves, parseActionValues: parseOnsiteActionValues, publisher, envId };
}
