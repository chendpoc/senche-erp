const { deliveryMode } = require('../../miniprogram_npm/@senche/constants/sample-status');
const { photoSections } = require('../../services/page-utils') as {
  photoSections(images: string[], kinds: string[] | undefined, previews: string[]): PhotoGroup[];
};

type DocumentRecord = {
  name: string;
  path?: string;
  fileId?: string;
  kind?: string;
  uploadError?: string;
};

type SampleForm = {
  deliveryMode: string;
  typeId: string;
  name: string;
  brand: string;
  category: string[];
  categoryId?: string;
  spec: string;
  quantity: string;
  supplier: string;
  cost: string;
  contact: string;
  description: string;
  sellingPoints: string;
  factoryEndorsement: string;
  capacity: string;
  carrier: string;
  trackingNo: string;
  images: string[];
  imageKinds?: string[];
  qualifications: unknown[];
  documents: DocumentRecord[];
};

type PhotoRow = {
  index: number;
  src: string;
  state?: string;
  uploadError?: string;
};

type PhotoGroup = {
  name: string;
  rows: PhotoRow[];
};

type ImageUpload = {
  state: 'pending' | 'uploading' | 'ready' | 'error';
  uploadError: string;
};

type ValidationInput = {
  form: SampleForm;
  progressiveIntake: boolean;
  id: string;
  draftTypeId: string;
};

type UploadError = {
  message?: string;
  diagnostic?: { origin?: string };
};

const defaults = (): SampleForm => ({
  deliveryMode: deliveryMode.courier,
  typeId: '',
  name: '',
  brand: '',
  category: [],
  spec: '',
  quantity: '1',
  supplier: '',
  cost: '',
  contact: '',
  description: '',
  sellingPoints: '',
  factoryEndorsement: '',
  capacity: '',
  carrier: '顺丰速运',
  trackingNo: '',
  images: [],
  qualifications: [],
  documents: [],
});

const isStoredImage = (path: string) => /^(?:cloud:\/\/|material\/)/.test(path || '');

const initialImageUpload = (path: string): ImageUpload => ({
  state: isStoredImage(path) ? 'ready' : 'pending',
  uploadError: '',
});

function renderPhotoSections(form: SampleForm, previews: string[], uploads: ImageUpload[]) {
  return photoSections(form.images, form.imageKinds, previews)
    .filter(group => group.name !== '检测报告' || group.rows.length)
    .map(group => ({
      ...group,
      rows: group.rows.map(row => ({
        ...row,
        ...(uploads[row.index] || initialImageUpload(form.images[row.index])),
      })),
    }));
}

function uploadDetail(error: UploadError | undefined, fallback: string) {
  const origin = error?.diagnostic?.origin;
  return origin === 'business' || origin === 'protocol' || origin === 'local' ? error.message : fallback;
}

function validationErrors({ form, progressiveIntake, id, draftTypeId }: ValidationInput) {
  const errors: Record<string, string> = {};
  if (!form.name.trim()) errors.name = '请输入样品名称，不超过 50 个字';
  else if (form.name.trim().length > 50) errors.name = '样品名称不能超过 50 个字';
  if (progressiveIntake && !id && !draftTypeId && !form.categoryId) errors.category = '请选择样品分类';
  if (!progressiveIntake && (!Array.isArray(form.category) || !form.category.length)) errors.category = '请选择样品分类';
  if (!Number.isInteger(Number(form.quantity)) || Number(form.quantity) < 1 || Number(form.quantity) > 10000) {
    errors.quantity = '寄样数量应为 1 至 10000 的正整数';
  }
  if (progressiveIntake && !id && !draftTypeId) {
    if (!form.description.trim()) errors.description = '请填写补充说明';
    if (!form.images.length) errors.images = '请添加至少一张图片';
  }
  if (!progressiveIntake && !form.supplier.trim()) errors.supplier = '请填写厂家名称';
  if (!progressiveIntake && form.deliveryMode !== 'onsite' && !form.trackingNo.trim()) errors.tracking = '请填写快递单号';
  if (form.cost && (!Number.isFinite(Number(form.cost)) || Number(form.cost) < 0)) {
    errors.cost = '成本应为不小于 0 的金额';
  }
  return errors;
}

module.exports = { defaults, isStoredImage, initialImageUpload, renderPhotoSections, uploadDetail, validationErrors };
