interface ActorSnapshot {
    permissions?: unknown;
}
interface WarehouseAccess<S> {
    usesRbac?(): boolean;
    hasPerm(code: string, snapshot: S): boolean;
}
export declare function withAuthGuard<S extends ActorSnapshot>(api: WarehouseAccess<S>, snapshot: S): (code: string, legacyAllowed: boolean | (() => boolean)) => boolean;
interface BusyPage {
    data: {
        busy: boolean;
    };
    setData(patch: Record<string, unknown>): void;
}
export declare function withSubmitLock(page: BusyPage, submit: () => Promise<void>, opening?: Record<string, unknown>, current?: () => boolean): Promise<void>;
export declare function beginPageRead(page: object): () => boolean;
export declare function cancelPageRead(page: object): void;
export {};
