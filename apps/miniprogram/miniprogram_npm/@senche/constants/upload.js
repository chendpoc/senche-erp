"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reportAttachmentMime = exports.officeMime = exports.uploadLimit = exports.samplePhotoKinds = exports.storageBucket = void 0;
exports.storageBucket = 'senche-erp';
exports.samplePhotoKinds = ['样品实拍', '包装', '标签', '资质', '检测报告'];
exports.uploadLimit = {
    samplePhotoBytes: 5000000,
};
exports.officeMime = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    xls: 'application/vnd.ms-excel',
    ppt: 'application/vnd.ms-powerpoint',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
exports.reportAttachmentMime = { ...exports.officeMime, jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
