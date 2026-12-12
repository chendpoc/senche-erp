import { canReadSample } from '@senche/database/warehouse';

// 详情、发码与扫码共用同一条档案可见规则：归档只有管理员还能打开
export const sampleOpen = <S extends { id: string }>(data: { state: { samples: S[] } }, sampleId: unknown, member: unknown) => {
  const sample = data.state.samples.find((entry) => entry.id === sampleId);
  return canReadSample(sample, member) ? sample : null;
};

export type Member = { id: string; role: string; name: string; sampleExport?: boolean };
export type Sample = { id: string; deleted?: boolean; handoverPending?: boolean; ownerId?: string; submitterId?: string;
  carrier?: string; trackingNo?: string; parcelId?: string; onsiteWorkflow?: unknown };
export type WarehouseAccess = { members: Record<string, string>; state: { users: Member[]; samples: Sample[] } };
