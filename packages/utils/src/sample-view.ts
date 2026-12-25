const nodeLabels: Record<string, string> = {
  N2_WAREHOUSE_IN: "收样入库",
  N3_SAMPLE_AUDIT: "样品初审",
  N4_PRE_PRICING: "初筛核价",
  N6A_BUYER_DETAIL: "买手补录与报价",
  N6C_QC_AUDIT: "品控验厂",
  N6D_DESIGN: "设计打样",
  N6E_LOGISTICS: "仓配测算",
  N7_EXEC_OFFICE: "总办排期",
};

export interface ExcelTemplateNodes {
  layout_type?: string;
  target_node_key: string;
  fields?: { node_keys?: readonly string[] };
}

export function excelTemplateNodes(
  template: ExcelTemplateNodes | undefined,
  additionalLabels?: Readonly<Record<string, string>>,
): { id: string; name: string }[] {
  if (!template?.fields?.node_keys?.length ||
      (template.layout_type !== 'list_table' && template.layout_type !== 'structured_form')) return [];
  return [template.target_node_key, ...template.fields.node_keys].map(id => ({
    id,
    name: additionalLabels?.[id] || nodeLabels[id] || id,
  }));
}

export function formatDatasetEntries(values: Record<string, unknown>): string[] {
  return Object.entries(values).map(([key, value]) =>
    key + '：' + (typeof value === 'object' ? JSON.stringify(value) : String(value)),
  );
}
