import type { DeliveryMode, SampleStatus, WarehouseRole } from '@senche/constants';

export type Role = WarehouseRole;
export type WarehouseStatus = SampleStatus;
export type Extra = { [key: string]: unknown };

export interface User extends Extra {
  id: string;
  name: string;
  role: Role;
  active: boolean;
  department?: string;
  sensitiveView?: boolean;
}

export interface CategoryNode extends Extra {
  id: string;
  parentId: string;
  name: string;
  path?: string[];
  hasChildren?: boolean;
  hasSamples?: boolean;
}

export interface Sheet extends Extra {
  name: string;
  fileId?: string;
  visibility: 'admin' | 'public';
}

export interface WarehouseType extends Extra {
  id: string;
  code: string;
  name: string;
  nextUnit: number;
  spec?: string;
  category?: string[];
  categoryId?: string;
  ownerId?: string | null;
  visibility?: 'public' | 'private';
  archived?: boolean;
}

export interface OnsiteFact extends Extra {
  id: string;
  actorId: string;
  actor: string;
  at: string;
  requestId: string;
  digest: string;
  revision: number;
  quantity: number | null;
  reviewReason?: string;
  shelfId?: string;
  shelfName?: string;
}

export interface OnsiteWorkflow extends Extra {
  releaseId: string;
  currentNodeId: string;
  revision: number;
  receipt?: OnsiteFact;
  stock?: OnsiteFact;
}

export interface Receipt extends Extra {
  id: string;
  sampleId: string;
  quantity: number;
  shelfId: string;
  shelfName?: string;
  commandId?: string;
  commandBy?: string;
}

export interface ShortCloseSnapshot extends Extra {
  declared: number;
  received: number;
  shortage: number;
}

export interface Sample extends Extra {
  id: string;
  code: string;
  typeId: string;
  submitterId: string;
  ownerId: string;
  quantity: number;
  status: WarehouseStatus;
  settled: boolean;
  category: string[];
  categoryId?: string;
  name: string;
  deleted?: boolean;
  deliveryMode?: DeliveryMode;
  parcelId?: string;
  carrier?: string;
  trackingNo?: string;
  handoverPending?: boolean;
  sheet?: Sheet;
  images?: string[];
  imageKinds?: string[];
  receipt?: Receipt | null;
  onsiteWorkflow?: OnsiteWorkflow;
  shortCloseSnapshot?: ShortCloseSnapshot;
}

export interface Parcel extends Extra {
  id: string;
  carrier: string;
  trackingNo: string;
}

export interface Unit extends Extra {
  id: string;
  code: string;
  typeId: string;
  sampleId: string;
  status: string;
  shelfId?: string;
  arrivalId?: string;
  arrivalKind?: 'replacement' | 'excess';
  correction?: { reason: string; previous?: string; [key: string]: unknown };
}

export interface WarehouseException extends Extra {
  id: string;
  status: 'open' | 'resolved';
  assigneeId: string;
  parcelId?: string;
  sampleId?: string;
  kind: string;
  handoverPending?: boolean;
  notes?: Array<Record<string, unknown>>;
}

export interface Shelf extends Extra {
  id: string;
  name: string;
  code?: string;
  deleted?: boolean;
}

export interface Arrival extends Extra {
  id: string;
  sampleId: string;
  parcelId: string;
  evidenceRef: string;
  quantity: number;
}

export interface LogEntry extends Extra {
  id: string;
  sampleId: string;
  action: string;
  changes?: Array<Record<string, unknown>>;
}

export interface CommandRecord extends Extra {
  fingerprint: string;
  result: unknown;
  v?: number;
}

export interface WarehouseState extends Extra {
  users: User[];
  samples: Sample[];
  types: WarehouseType[];
  parcels: Parcel[];
  receipts: Receipt[];
  units: Unit[];
  exceptions: WarehouseException[];
  logs: LogEntry[];
  shelves: Shelf[];
  arrivals?: Arrival[];
  categoryNodes?: CategoryNode[];
  sequence: number;
  logSequence: number;
  commands: Record<string, CommandRecord>;
  userId: string;
  numberPrefixes?: { sample?: string; type?: string };
  presentationMode?: boolean;
  sensitiveLocked?: boolean;
}

export interface ReadPrincipal {
  roleIds: string[];
  scopeIds?: string[];
  permissions: string[];
}

export interface CategoryCommand extends Extra {
  operation?: string;
  id?: string;
  parentId?: string;
  name?: unknown;
  previousName?: unknown;
}

export interface ShelfCommand extends Extra {
  operation?: string;
  id?: string;
  name?: unknown;
  previousName?: unknown;
}

export interface SampleInput extends Extra {
  name?: unknown;
  brand?: unknown;
  category?: unknown;
  categoryId?: unknown;
  spec?: unknown;
  quantity?: unknown;
  supplier?: unknown;
  description?: unknown;
  sellingPoints?: unknown;
  carrier?: unknown;
  trackingNo?: unknown;
  images?: unknown;
  photoKinds?: unknown;
  deliveryMode?: unknown;
  typeId?: unknown;
  cost?: unknown;
  contact?: unknown;
  sheetChange?: unknown;
}

export interface ExceptionInput extends Extra {
  kind?: unknown;
  note?: unknown;
  assigneeId?: unknown;
}

export interface OnsiteInput extends Extra {
  command: string;
  sampleId: string;
  operationId: string;
  requestId: string;
  digest: string;
  releaseId?: string;
  nodeId?: string;
  expectedRevision?: number;
  nextNodeId?: string;
  reviewNodeId?: string;
  values?: {
    note?: unknown;
    receivedQuantity?: unknown;
    receiptDecision?: unknown;
    stockQuantity?: unknown;
    shelfId?: unknown;
  };
}

export type ObjectFields = Record<string, unknown>;
export interface ArrivalSummary extends Extra {
  declaredQty: number;
  actualArrivalQty: number;
  closedShortageQty: number | null;
  unfilledQty: number | null;
  excessPendingQty: number;
  availableQty: number;
}
export interface SampleView extends Sample {
  units: Array<Unit & { shelfName?: string; statusLabel?: string }>;
  receipts: Receipt[];
  exceptions: WarehouseException[];
  arrivals: Array<Record<string, unknown>>;
  receivedQuantity: number;
  remainingQuantity: number;
  receivableQuantity: number;
  historicalGap: number;
  stockQuantity: number;
  arrivalSummary: ArrivalSummary;
  statusLabel?: string;
  shelfName?: string;
}
