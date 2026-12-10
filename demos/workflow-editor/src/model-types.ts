export type NodeKind = 'start' | 'task' | 'decision' | 'group' | 'lane' | 'end';
export type FieldType = 'short' | 'long' | 'choice' | 'reference';
export type FieldMode = 'read' | 'record' | 'write';
export type Comparison = 'equals' | 'notEquals' | 'empty';
export type Point = { x: number; y: number };

export interface WorkflowNode {
  id: string;
  kind: NodeKind;
  title: string;
  owner: string;
  formId: string;
  parentId?: string;
}

export interface Transition {
  id: string;
  from: string;
  to: string;
  port: string;
  targetPort?: string;
  title: string;
  condition?: { fieldId: string; operator: Comparison; value: string };
  fallback?: boolean;
  rework?: boolean;
}

export interface Option {
  id: string;
  label: string;
}

export interface FormField {
  id: string;
  label: string;
  type: FieldType;
  mode: FieldMode;
  required: boolean;
  target: string;
  options: Option[];
}

export interface FormDefinition {
  id: string;
  name: string;
  fields: FormField[];
}

export interface Draft {
  version: 1;
  nodes: WorkflowNode[];
  transitions: Transition[];
  forms: FormDefinition[];
  layout: Record<string, Point>;
}
