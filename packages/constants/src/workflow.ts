export const flowNodeKind = {
  start: 'start',
  task: 'task',
  approval: 'approval',
  decision: 'decision',
  parallelFork: 'parallel_fork',
  parallelJoin: 'parallel_join',
  end: 'end',
} as const;

export const flowNodeKindLabels = {
  [flowNodeKind.start]: '开始',
  [flowNodeKind.task]: '办理',
  [flowNodeKind.approval]: '审批',
  [flowNodeKind.decision]: '条件分支',
  [flowNodeKind.parallelFork]: '并行分支',
  [flowNodeKind.parallelJoin]: '并行汇合',
  [flowNodeKind.end]: '结束',
} as const;

export const flowCanvasDefaults = {
  width: 176,
  height: 64,
  originX: 40,
  originY: 40,
  columnWidth: 224,
  rowHeight: 104,
  columns: 4,
  viewportHeight: 440,
} as const;
