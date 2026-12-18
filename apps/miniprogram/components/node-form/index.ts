const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const api = require("../../services/warehouse-api");
const { evidenceFile, openSheetDocument } = require("../../services/page-utils");
const choiceLabels = { direct:'工厂直发', destination:'目的仓', jd:'京东物流', third_party:'三方物流', text:'文本', file:'附件', selected:'定品', eliminated:'淘汰', keep_sample:'留样', order:'批准下单', decline:'不批准', yes:'是', no:'否' };
const labels = {
  supplement: "补录空项",
  update: "更新信息",
  submit: "提交",
  approve: "通过审批",
  reject: "退回",
};
const empty = (value) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && !value.length);
const canChange = (field, action) => {
  if (action === "reject") return false;
  if (action === "approve") action = "submit";
  if (field.permission === "editable")
    return action === "update" || action === "submit";
  return (
    empty(field.value) &&
    ((field.permission === "supplement_only" &&
      ["supplement", "submit"].includes(action)) ||
      (field.permission === "fill_once" && action === "submit"))
  );
};
function fileList(field, value) {
  if (!["image", "file"].includes(field.type) || empty(value)) return [];
  return Array.isArray(value) ? value : [value];
}

function displayValue(field, value) {
  if (empty(value)) return "—";
  if (["image", "file"].includes(field?.type)) return "已上传";
  const options = field?.options || field?.validation?.options || [];
  const label = item => options.find(o => o.value === item)?.label || choiceLabels[item] || String(item);
  return Array.isArray(value) ? value.map(label).join("、") : label(value);
}
Component({
  properties: { sampleId: String, nodeKey: String, taskId: String, formVersionId: String, editable: Boolean, currentOnly: Boolean },
  data: {
    runtime: null,
    fields: [],
    pickerField: null, pickerIndex: -1,
    history: [],
    actions: [],
    forms: [],
    uploading: false,
    action: "",
    comment: "",
    skip: false, returnNodeKeys: [], targeted:false, needsReason:false,
    error: "",
    busy: false,
    loaded: false,
  },
  observers: {
    "sampleId,nodeKey,taskId,formVersionId"(sampleId) {
      if (sampleId) this.load();
    },
  },
  lifetimes: {
    detached() {
      this.request = null;
      clearTimeout(this.projectionTimer);
    },
  },
  methods: {
    async load() {
      const request = (this.request = {});
      this.changes = {};
      this.setData({
        runtime: null,
        fields: [],
        forms: [],
        history: [],
        actions: [],
        error: "",
        loaded: false,
        busy: false,
        comment: "",
        skip: false, returnNodeKeys: [], targeted: false, needsReason: false,
      });
      try {
        const view = await api.flowRequest(warehouseAction.workflowCurrentNode, {
          sampleId: this.data.sampleId,
          ...(this.data.nodeKey && !this.data.formVersionId ? { nodeKey: this.data.nodeKey } : {}),
        });
        if (request !== this.request) return;
        const binding = this.data.formVersionId && view?.boundForms?.find((form) =>
          form.taskId === this.data.taskId && form.formVersionId === this.data.formVersionId && form.nodeKey === this.data.nodeKey);
        if (this.data.formVersionId && !binding) throw new Error("此附表当前不可查看");
        const runtime = binding ? { ...binding, shared: view.shared, expectedVersion: view.expectedVersion, instanceId: view.instanceId } : view;
        if (!runtime) {
          this.setData({ loaded: true });
          return;
        }
        this.original = Object.fromEntries(
          runtime.fields.map((f) => [f.field_key, f.value]),
        );
        const actions = runtime.allowedActions.map((id) => ({
          id, value: id,
          label: binding && id === "submit" ? (binding.history.length ? "提交修改" : "提交表单") :
            binding && id === "update" ? "暂存" :
            runtime.nodeKey === "N4_CONFIRM_MEETING" && id === "submit" ? "确认上会" :
            runtime.nodeKey === "N5_PRODUCT_MEETING" && id === "reject" ? "打回重新上会" :
            runtime.definitionId === "standard-sample-v21" && runtime.nodeKey === "N8_CEO_APPROVE" && id === "approve" ? "提交审批结果" :
            labels[id] || id,
        }));
        const action = actions[0]?.id || "";
        this.slot =
          "senche.node-form.v1/" +
          JSON.stringify([
            api.draftOwner(),
            this.data.sampleId,
            runtime.instanceId,
            runtime.nodeKey,
            runtime.expectedVersion,
          ]);
        if (!binding && this.data.editable && api.draftOwner()) {
          const draft = wx.getStorageSync(this.slot);
          if (draft && typeof draft === "object") this.changes = draft;
        }
        const history = (this.data.currentOnly ? [] : runtime.history).map((row) => ({
          ...row,
          id: binding ? row.revision : row.id,
          actor: row.actorName || row.actorId,
          values: binding ? runtime.fields.map((f) => ({
            key: f.field_key, label: f.label,
            value: displayValue(f, row.values[f.field_key]), files: fileList(f, row.values[f.field_key]),
          })) : [],
          actionLabel: binding ? "提交" : labels[row.actionType] || row.actionType,
          sourceLabel:({excel_import:"Excel 导入",web:"Web 后台",miniprogram:"微信小程序"})[row.sourceClient] || "",
          changes: (binding ? [] : row.changes || row.field_diffs || []).map((diff) => ({
            key: diff.field_key,
            label: runtime.fields.find(field => field.field_key === diff.field_key)?.label || "内容",
            text:
              displayValue(runtime.fields.find(field => field.field_key === diff.field_key), diff.old_value) +
              " → " +
              displayValue(runtime.fields.find(field => field.field_key === diff.field_key), diff.new_value),
          })),
        }));
        const forms = (runtime.boundForms || []).filter(form => !this.data.currentOnly ||
          (form.allowedActions.length && !form.history.length)).map(form => ({
          ...form, identity: form.taskId + "/" + form.formVersionId,
          statusLabel: form.history.length ? "已提交" : form.formRevision ? "已暂存" : form.required ? "待填写" : "选填",
        }));
        this.setData({ runtime, forms, actions, action, history, loaded: true });
        this.renderFields();
        if (Object.keys(this.changes).length) this.scheduleProjection();
      } catch (e) {
        if (request === this.request)
          this.setData({ error: e.message, loaded: true });
      }
    },
    renderFields() {
      const fields = this.data.runtime.fields
        .filter((f) => f.permission !== "hidden")
        .map((f) => {
          const value = Object.hasOwn(this.changes, f.field_key)
            ? this.changes[f.field_key]
            : f.value;
          const options = (f.options || f.validation?.options || [])
            .map((o) => (typeof o === "string" ? { label: choiceLabels[o] || o, value: o } : o))
            .filter(o => this.data.runtime.nodeKey !== "END_KEEP" || o.value !== "keep_sample")
            .map((o) => ({
              ...o,
              checked: Array.isArray(value) && value.includes(o.value),
            }));
          return {
            ...f,
            options,
            value,
            display: empty(value) ? "" : displayValue(f, value),
            files: fileList(f, value),
            writable: !this.data.skip && this.data.editable && canChange(f, this.data.action),
          };
        });
      const {runtime, action, skip} = this.data;
      const decline = runtime.definitionId === 'standard-sample-v21' && runtime.nodeKey === 'N8_CEO_APPROVE' && action === 'approve' && fields.some(f => f.field_key === 'order_decision' && f.value === 'decline');
      this.setData({
        fields,
        targeted: runtime.definitionId === 'standard-sample-v21' && runtime.nodeKey === 'N7_EXEC_OFFICE' && action === 'reject',
        needsReason: skip || action === 'reject' || decline,
        actionLabel: this.data.actions.find((a) => a.id === this.data.action)?.label || this.data.action,
      });
    },
    edit(event) {
      const node = event.currentTarget.dataset.node;
      wx.navigateTo({
        url:
          "/pages/sample-form/index?id=" +
          encodeURIComponent(this.data.sampleId) +
          "&nodeKey=" +
          encodeURIComponent(node) + (event.currentTarget.dataset.form ? "&formVersionId=" +
            encodeURIComponent(event.currentTarget.dataset.form) + "&taskId=" + encodeURIComponent(event.currentTarget.dataset.task) : ""),
      });
    },
    toggleSkip(event) {
      this.projectionEpoch = {};
      this.setData({ skip: event.detail.value, comment: "" });
      this.renderFields();
      if (!this.data.skip) this.scheduleProjection();
    },
    target(event) { this.setData({returnNodeKeys:event.detail.value}); },
    choose(event) {
      this.setData({
        action: event.detail.value,
        comment: "",
        skip: false, returnNodeKeys: [], targeted: false, needsReason: false,
      });
      this.renderFields();
      this.scheduleProjection();
    },
    openPicker(event) {
      const pickerIndex = Number(event.currentTarget.dataset.index);
      this.setData({ pickerIndex, pickerField: this.data.fields[pickerIndex] });
    },
    closePicker(event) {
      if (event?.detail.trigger === "confirm-btn") return;
      this.setData({ pickerField: null, pickerIndex: -1 });
    },
    change(event) {
      const f = this.data.fields[Number(event.currentTarget.dataset.index)];
      if (!f?.writable) return;
      const v = event.detail.value;
      if (this.data.pickerField) this.closePicker();
      this.changes[f.field_key] =
        f.type === "select"
          ? v[0]
          : ["number", "decimal"].includes(f.type) && v !== ""
            ? Number(v)
            : v;
      this.renderFields();
      if (!this.data.runtime.shared || f.affectsFields) this.scheduleProjection();
    },
    scheduleProjection() {
      clearTimeout(this.projectionTimer);
      const epoch = (this.projectionEpoch = {});
      const request = this.request;
      const { runtime, action } = this.data;
      if (!action || action === "reject" || this.data.skip || !runtime || !this.data.editable || this.data.formVersionId) return;
      this.projectionTimer = setTimeout(async () => {
        if (request !== this.request || epoch !== this.projectionEpoch) return;
        try {
          const payload = Object.fromEntries(
            this.data.fields
              .filter(
                (f) => (!runtime.shared || f.affectsFields) && f.writable && Object.hasOwn(this.changes, f.field_key),
              )
              .map((f) => [f.field_key, this.changes[f.field_key]]),
          );
          const res = await api.flowRequest(warehouseAction.workflowPreviewFields, {
            sampleId: this.data.sampleId,
            nodeKey: runtime.nodeKey,
            expectedVersion: runtime.expectedVersion,
            actionType: action,
            payload,
          });
          if (request !== this.request || epoch !== this.projectionEpoch)
            return;
          const keys = new Set(res.fields.map((f) => f.field_key));
          for (const key of Object.keys(this.changes))
            if (!keys.has(key)) delete this.changes[key];
          const fields = res.fields.map((f) => {
            if (!Object.hasOwn(this.original, f.field_key))
              this.original[f.field_key] = f.value;
            return {
              ...f,
              value:
                f.permission === "readonly"
                  ? f.value
                  : this.original[f.field_key],
            };
          });
          this.setData({ runtime: { ...runtime, fields }, error: "" });
          this.renderFields();
        } catch (e) {
          if (request === this.request && epoch === this.projectionEpoch)
            this.setData({ error: e.message });
        }
      }, 250);
    },
    async openFile(event) {
      const fileId = event.currentTarget.dataset.file;
      const request = this.request;
      const owner = api.draftOwner();
      const active = () => request === this.request && owner === api.draftOwner();
      if (!owner || !fileId || this.data.uploading) return;
      this.triggerEvent("picker", { active: true });
      try {
        const file = await api.callAction(warehouseAction.uploadsDownload, [{ object_key: fileId }]);
        if (!active()) return;
        if (!file?.url || file.object_key !== fileId) throw new Error("附件不可用");
        await openSheetDocument({ ...evidenceFile(fileId, file.mime, 0), url: file.url }, active);
      } catch (error) {
        if (active()) wx.showToast({ title: error.message || "附件打开失败", icon: "none" });
      } finally {
        this.triggerEvent("picker", { active: false });
      }
    },
    async attach(event) {
      const field = this.data.fields[Number(event.currentTarget.dataset.index)];
      if (!field?.writable || this.data.busy || this.data.uploading) return;
      this.setData({ uploading: true });
      const owner = api.draftOwner();
      this.triggerEvent("picker", { active: true });
      const request = this.request;
      try {
        const file = await new Promise<{
          path: string;
          name: string;
          size: number;
        }>((resolve, reject) =>
          wx.chooseMessageFile({
            count: 1,
            type: field.type === "image" ? "image" : "all",
            success: (r) => resolve(r.tempFiles[0]),
            fail: reject,
          }),
        );
        if (!file || !/\.(pdf|xlsx?|docx?|jpe?g|png)$/i.test(file.name))
          throw new Error("请选择 PDF、Excel、Word、JPG 或 PNG");
        if (!this.data.runtime.shared && file.size > 2 * 1024 * 1024)
          throw new Error("请选择不超过 2 MiB 的附件");
        if (this.data.runtime.shared) {
          if (!owner || owner !== api.draftOwner() || request !== this.request) return;
          const fileId = await api.uploadFlowFile(file,this.data.sampleId);
          if (request === this.request && owner === api.draftOwner()) {
            this.changes[field.field_key] = fileId;
            this.renderFields();
          }
          return;
        }
        const contentBase64 = await new Promise<string>((resolve, reject) =>
          wx.getFileSystemManager().readFile({
            filePath: file.path,
            encoding: "base64",
            success: (r) => resolve(r.data),
            fail: reject,
          }),
        );
        if (!owner || owner !== api.draftOwner())
          throw new Error("当前账号已变化");
        const { fileId } = await api.flowRequest(warehouseAction.workflowUploadAttachment, {
          sampleId: this.data.sampleId,
          nodeKey: this.data.runtime.nodeKey,
          ...(this.data.formVersionId ? { formVersionId: this.data.formVersionId, taskId: this.data.taskId } : {}),
          fieldKey: field.field_key,
          expectedVersion: this.data.runtime.expectedVersion,
          payload: Object.fromEntries(
            this.data.fields
              .filter(
                (f) => f.writable && Object.hasOwn(this.changes, f.field_key),
              )
              .map((f) => [f.field_key, this.changes[f.field_key]]),
          ),
          fileName: file.name,
          contentBase64,
        });
        if (request === this.request) {
          this.changes[field.field_key] = fileId;
          this.renderFields();
        }
      } catch (e) {
        if (request === this.request)
          this.setData({ error: e.message || "附件选择失败" });
      } finally {
        if (this.request) this.setData({ uploading: false });
        this.triggerEvent("picker", { active: false });
      }
    },
    comment(event) {
      this.setData({ comment: event.detail.value });
    },
    saveDraft() {
      if (!api.draftOwner() || !this.slot) return;
      wx.setStorageSync(this.slot, this.changes);
      wx.showToast({ title: "草稿已存本机", icon: "none" });
    },
    async submit() {
      if (this.data.busy || this.data.uploading || !this.data.action) return;
      const request = this.request;
      const { runtime, action, comment, skip, needsReason, targeted, returnNodeKeys } = this.data;
      if (needsReason && !comment.trim()) return this.setData({ error: "请填写原因" });
      if (targeted && !returnNodeKeys.length) return this.setData({ error: "请选择退回专项" });
      const payload = Object.fromEntries(
        this.data.fields
          .filter((f) => f.writable && Object.hasOwn(this.changes, f.field_key))
          .map((f) => [f.field_key, this.changes[f.field_key]]),
      );
      if (runtime.definitionId === 'standard-sample-v21' && runtime.nodeKey === 'N8_CEO_APPROVE' && action === 'approve') {
        const decision = this.data.fields.find(field => field.field_key === 'order_decision')?.value;
        if (!decision) return this.setData({error:'请选择审批结果'});
        payload.order_decision = decision;
      }
      this.setData({ busy: true, error: "" });
      try {
        await api.flowRequest(warehouseAction.workflowExecuteAction, {
          sampleId: this.data.sampleId,
          nodeKey: runtime.nodeKey,
          actionType: action,
          ...(skip ? { skip:true } : {}),
          ...(targeted ? { returnNodeKeys } : {}),
          ...(this.data.formVersionId ? { formVersionId: runtime.formVersionId, taskId: runtime.taskId, formRevision: runtime.formRevision } : {}),
          expectedVersion: runtime.expectedVersion,
          payload,
          comment,
        });
        if (this.request !== request) return;
        if (!this.data.formVersionId) wx.removeStorageSync(this.slot);
        wx.showToast({ title: "已保存", icon: "success" });
        if (runtime.definitionId === 'standard-sample-v21' && !this.data.formVersionId && ['submit','reject','approve'].includes(action)) {
          wx.navigateBack();
        } else await this.load();
      } catch (e) {
        if (request === this.request) this.setData({ error: e.message });
      } finally {
        if (request === this.request) this.setData({ busy: false });
      }
    },
  },
});
