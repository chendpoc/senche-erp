export declare const fieldLabels: {
    readonly text: "单行文本";
    readonly textarea: "多行文本";
    readonly number: "数字";
    readonly date: "日期";
    readonly select: "下拉选择";
    readonly radio: "单选";
    readonly checkbox: "多选";
    readonly file: "附件";
    readonly repeat: "明细表";
};
export type FieldType = keyof typeof fieldLabels;
export type ScalarType = Exclude<FieldType, 'repeat'>;
type Option = {
    label: string;
    value: string;
};
type BaseField = {
    id: string;
    key: string;
    label: string;
    required: boolean;
    width: 'full' | 'half';
};
export type ScalarField = BaseField & {
    type: ScalarType;
    placeholder?: string;
    options?: Option[];
    min?: number;
    max?: number;
};
export type DetailField = BaseField & {
    type: 'repeat';
    columns: ScalarField[];
};
export type DesignerField = ScalarField | DetailField;
export type FormSchema = {
    schemaVersion: 1;
    id: string;
    title: string;
    description: string;
    fields: DesignerField[];
};
export declare const maxSchemaBytes = 512000;
export declare const maxFields = 60;
export declare const maxColumns = 12;
export declare const maxRows = 20;
export declare const maxChoices = 24;
export declare const hasOptions: (type: FieldType) => type is "select" | "radio" | "checkbox";
export declare const hasPlaceholder: (type: FieldType) => type is "number" | "text" | "textarea" | "select";
export declare function parseSchema(value: unknown): FormSchema;
export declare function fieldError(field: ScalarField, values: (string | {
    name: string;
})[]): string | undefined;
export type AttachmentInput = {
    name: string;
    size: number;
    tempFilePath: string;
};
type BusinessScalar = string | number | string[];
type DetailRow = Record<string, BusinessScalar>;
export type BusinessValues = Record<string, BusinessScalar | DetailRow[]>;
export type FormSubmission = {
    schemaVersion: FormSchema['schemaVersion'];
    formId: string;
    values: BusinessValues;
    attachments: {
        fieldPath: string;
        file: AttachmentInput;
    }[];
};
export declare function buildFormSubmission(schema: FormSchema, input: Record<string, unknown>): {
    errors: Record<string, string>;
    submission?: undefined;
} | {
    submission: FormSubmission;
    errors?: undefined;
};
export {};
