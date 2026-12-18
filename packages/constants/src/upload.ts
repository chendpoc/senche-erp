export const storageBucket = 'senche-erp';

export const samplePhotoKinds = ['样品实拍', '包装', '标签', '资质', '检测报告'] as const;

export const uploadLimit = {
  samplePhotoBytes: 5_000_000,
} as const;

export const officeMime = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;

export const reportAttachmentMime = { ...officeMime, jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;
