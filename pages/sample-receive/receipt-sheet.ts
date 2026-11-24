type QuantityEvent = {
  currentTarget: { dataset: { index: number; field: 'quantity' } };
  detail: { value: number };
};

type KeyboardEvent = {
  currentTarget: { dataset: { focusId: string } };
  detail: { height: number };
};

type ReceiptPage = {
  data: {
    allowed: boolean;
    dialogVisible: boolean;
    phase: string;
    saving: boolean;
    selectedCount: number;
    shelves: unknown[];
    shelfVisible: boolean;
  };
  setData(patch: Record<string, unknown>): void;
  submit(): void;
  write(): Promise<void>;
  dialogClose(): void;
  input(event: QuantityEvent): void;
};

// Compile this module with tsc --strict --target es2019 --module commonjs.
// This JS project loads the corresponding emitted module at runtime.
export const receiptSheet = {
  openReceiptSheet(this: ReceiptPage) {
    const { allowed, dialogVisible, phase, saving, selectedCount, shelves } = this.data;
    if (!allowed || dialogVisible || phase !== 'edit' || saving || !selectedCount || !shelves.length) return;
    this.setData({ dialogVisible: true, error: '' });
  },

  dialogClose(this: ReceiptPage) {
    const { dialogVisible, phase, saving } = this.data;
    if (!dialogVisible || saving || (phase !== 'edit' && phase !== 'pending')) return;
    this.setData({
      dialogVisible: false, phase: 'edit', error: '',
      shelfVisible: false, shelfTargetIndex: -1, shelfChoice: '',
      keyboardHeight: 0, focusedField: '',
    });
  },

  dialogAction(this: ReceiptPage, event: {
    currentTarget?: { dataset: { index: number } };
    detail: { index?: number };
  }) {
    const index = event.currentTarget?.dataset.index ?? event.detail.index;
    if (index === 0) return this.dialogClose();
    const { allowed, dialogVisible, phase, saving, shelfVisible } = this.data;
    if (index !== 1 || !allowed || !dialogVisible || saving || shelfVisible) return;

    // Validate and freeze the latest draft at the point of confirmation.
    if (phase === 'edit') this.submit();
    if (this.data.phase !== 'pending') return;
    this.setData({ dialogVisible: false, keyboardHeight: 0, focusedField: '' });
    return this.write();
  },

  receiptVisibilityChange(this: ReceiptPage, event: { detail: { visible: boolean } }) {
    if (!event.detail.visible) this.dialogClose();
  },

  receiptKeyboardChange(this: ReceiptPage, event: KeyboardEvent) {
    if (!this.data.dialogVisible) return;
    const keyboardHeight = event.detail.height;
    this.setData({ keyboardHeight, focusedField: keyboardHeight ? event.currentTarget.dataset.focusId : '' });
  },

  stepQuantity(this: ReceiptPage, event: QuantityEvent) {
    if (Number.isFinite(event.detail.value)) this.input(event);
  },
};
