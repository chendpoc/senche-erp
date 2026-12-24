type Values = Record<string, string>;
export declare function dossierFields<T extends {
    group: string;
    when?: string;
    equals?: string;
}>(fields: T[], group: string, values: Values): any;
export declare function dossierVersion(row: {
    version: number;
    revision: number;
    template: number;
}): {
    version: number;
    revision: number;
    template: number;
};
export declare function reviewSummary(key: string, values: Values): string;
export declare function dossierChanges(fields: {
    key: string;
}[], draft: Values, saved: Values): any;
export declare function showRejoin(row: {
    decisions: Values;
    round: string | null;
    done: boolean;
}): boolean;
export {};
