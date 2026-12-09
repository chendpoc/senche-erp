export type DocumentWrite = {
  revision: number;
  warehousePayloadLimit: number;
  commit: (revision: number, payload: string) => Promise<boolean>;
  report: (stage: string, details: { code: string }) => void;
};
