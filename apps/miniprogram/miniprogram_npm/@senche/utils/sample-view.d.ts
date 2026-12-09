export interface ExcelTemplateNodes {
    layout_type?: string;
    target_node_key: string;
    fields?: {
        node_keys?: readonly string[];
    };
}
export declare function excelTemplateNodes(template: ExcelTemplateNodes | undefined, additionalLabels?: Readonly<Record<string, string>>): {
    id: string;
    name: string;
}[];
export declare function formatDatasetEntries(values: Record<string, unknown>): string[];
