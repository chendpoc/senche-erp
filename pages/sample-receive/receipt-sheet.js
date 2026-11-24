"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.receiptSheet = void 0;
// Compile this module with tsc --strict --target es2019 --module commonjs.
// This JS project loads the corresponding emitted module at runtime.
exports.receiptSheet = {
    openReceiptSheet() {
        const { allowed, dialogVisible, phase, saving, selectedCount, shelves } = this.data;
        if (!allowed || dialogVisible || phase !== 'edit' || saving || !selectedCount || !shelves.length)
            return;
        this.setData({ dialogVisible: true, error: '' });
    },
    dialogClose() {
        const { dialogVisible, phase, saving } = this.data;
        if (!dialogVisible || saving || (phase !== 'edit' && phase !== 'pending'))
            return;
        this.setData({
            dialogVisible: false, phase: 'edit', error: '',
            shelfVisible: false, shelfTargetIndex: -1, shelfChoice: '',
            keyboardHeight: 0, focusedField: '',
        });
    },
    dialogAction(event) {
        var _a, _b;
        const index = (_b = (_a = event.currentTarget) === null || _a === void 0 ? void 0 : _a.dataset.index) !== null && _b !== void 0 ? _b : event.detail.index;
        if (index === 0)
            return this.dialogClose();
        const { allowed, dialogVisible, phase, saving, shelfVisible } = this.data;
        if (index !== 1 || !allowed || !dialogVisible || saving || shelfVisible)
            return;
        // Validate and freeze the latest draft at the point of confirmation.
        if (phase === 'edit')
            this.submit();
        if (this.data.phase !== 'pending')
            return;
        this.setData({ dialogVisible: false, keyboardHeight: 0, focusedField: '' });
        return this.write();
    },
    receiptVisibilityChange(event) {
        if (!event.detail.visible)
            this.dialogClose();
    },
    receiptKeyboardChange(event) {
        if (!this.data.dialogVisible)
            return;
        const keyboardHeight = event.detail.height;
        this.setData({ keyboardHeight, focusedField: keyboardHeight ? event.currentTarget.dataset.focusId : '' });
    },
    stepQuantity(event) {
        if (Number.isFinite(event.detail.value))
            this.input(event);
    },
};
