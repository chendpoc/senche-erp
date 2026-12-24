const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const { informationRecordTitle, primaryInformationTab } = require('../../miniprogram_npm/@senche/utils/sample-information.js');
const api = require("../../services/warehouse-api");
const { choosePhotoFile, accessLost, evidenceFile, openSheetDocument } = require("../../services/page-utils");
const {
  reconcileWorkflowDraft, reconcileWorkflowPreview, hasWorkflowTriggerEdits,
  canRetryWorkflowRead, workflowVersionConflict,
  reviewChoice, meetingChoices, workflowChoices: choiceLabels, workflowHistoryAction, emptyWorkflowValue: empty,
  canWriteWorkflowField: canChange, personalStages, workflowOptionAllowed, actionNeedsComment, workflowApprovalBlocker, workflowSubmitLabel,
} = require('../../miniprogram_npm/@senche/utils/workflow-stage.js');
const missingRequired = field => field.writable && field.required && empty(field.value);
function fieldValue(field, value) {
  if (!["number", "decimal"].includes(field.type) || empty(value)) return value;
  const number = Number(value);
  return Number.isFinite(number) ? number : value;
}
function fileList(field, value) {
  if (!["image", "file"].includes(field.type) || empty(value)) return [];
  return Array.isArray(value) ? value : [value];
}

function displayValue(field, value) {
  if (empty(value)) return "—";
  if (["image", "file"].includes(field?.type)) return "已上传";
  if (field && !["select", "multi_select"].includes(field.type)) return String(value);
  const options = field?.options || field?.validation?.options || [];
  const label = item => options.find(o => o.value === item)?.label || choiceLabels[item] || String(item);
  return Array.isArray(value) ? value.map(label).join("、") : label(value);
}
Component({
  properties: { sampleId: String, nodeKey: String, taskId: String, formVersionId: String, editable: Boolean, currentOnly: Boolean },
  data: {
    runtime: null,
    conflicts: [], notice: "", retryDraft: false,
    fields: [],
    showReference: false,
    showSchedule: false,
    showHistory: false,
    projecting: false,
    projectionError: "",
    invalidKey: "",
    pickerField: null, pickerIndex: -1,
    history: [],
    actions: [],
    forms: [],
    uploading: false,
    action: "", blocked: "",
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
    clearForm() {
      this.pendingEdits = null;
      this.changes = {};
      this.original = {};
      this.slot = "";
      this.owner = "";
      this.previewStale = false;
      this.setData({
        showReference: false, showSchedule: false, showHistory: false, projecting: false, projectionError: "", invalidKey: "",
        pickerField: null, pickerIndex: -1, action: "",
        uploading: false,
        conflicts: [], notice: "", retryDraft: false,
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
    },
    async load(recover = false) {
      const {runtime: previous, action: chosen, skip, comment, returnNodeKeys, showSchedule} = this.data;
      const retry = recover === true && previous && this.owner && this.owner === api.draftOwner();
      const owner = api.draftOwner();
      const edits = this.changes;
      const deferred = this.pendingEdits;
      const request = (this.request = {});
      clearTimeout(this.projectionTimer);
      if (retry) this.setData({ loaded: false, busy: true });
      else this.clearForm();
      let reading = true;
      try {
        const view = await api.flowRequest(warehouseAction.workflowCurrentNode, {
          sampleId: this.data.sampleId,
          ...(!this.data.formVersionId && (retry || this.data.nodeKey) ? { nodeKey: retry ? previous.nodeKey : this.data.nodeKey } : {}),
        });
        if (request !== this.request) return;
        reading = false;
        if (retry) this.clearForm();
        if (owner !== api.draftOwner()) throw new Error("账号已变更，请重新进入待办");
        const binding = this.data.formVersionId && view?.boundForms?.find((form) =>
          form.taskId === this.data.taskId && form.formVersionId === this.data.formVersionId && form.nodeKey === this.data.nodeKey);
        if (this.data.formVersionId && !binding) throw new Error("此附表当前不可查看");
        const current = binding ? { ...binding, shared: view.shared, sampleId: view.sampleId, status: view.status, expectedVersion: view.expectedVersion, instanceId: view.instanceId } : view;
        if (!current) {
          this.setData({ loaded: true });
          return;
        }
        const {sample, selected} = personalStages(current);
        const runtime = sample.forms[selected.formRef];
        this.original = Object.fromEntries(
          runtime.fields.map((f) => [f.field_key, f.value]),
        );
        const actions = selected.actions.map(item => ({...item, value:item.id}));
        const recovered = retry && this.data.editable
          ? reconcileWorkflowDraft(previous, runtime, chosen, edits, deferred) : undefined;
        const action = recovered ? chosen : actions[0]?.id || "";
        this.owner = owner;
        this.slot =
          "senche.node-form.v1/" +
          JSON.stringify([
            this.owner,
            this.data.sampleId,
            runtime.instanceId,
            runtime.nodeKey,
            runtime.expectedVersion,
          ]);
        if (recovered) {
          this.changes = recovered.values;
          this.pendingEdits = recovered.pending;
          const conflicts = this.compareRows(runtime.fields,recovered.conflicts);
          this.setData({
            conflicts, comment, showSchedule, skip: !!(skip && runtime.canSkip),
            returnNodeKeys: returnNodeKeys.filter(key => runtime.returnOptions?.some(o=>o.value === key)),
            notice: recovered.dropped ? "流程已更新，仅保留仍可编辑的内容。请核对后再提交。" : "流程已更新，已保留你的填写。请核对后再提交。",
          });
        } else if (recover === true) {
          this.setData({notice: "任务已变化，请按当前内容办理。"});
        } else if (!binding && this.data.editable && this.owner) {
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
          actionLabel: binding ? "提交" : workflowHistoryAction(row.nodeKey, row.actionType, row.changes || row.field_diffs).label,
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
        const recordTitle = binding ? runtime.title : informationRecordTitle(primaryInformationTab(runtime.nodeKey),runtime.nodeKey,runtime.title);
        this.setData({ runtime, recordTitle, forms, actions, action, history, loaded: true });
        this.renderFields();
        if (!this.data.conflicts.length && Object.keys(this.changes).length) this.scheduleProjection(!recovered);
      } catch (e) {
        if (request !== this.request) return;
        if (retry && reading && owner === api.draftOwner() && !accessLost(e) &&
            canRetryWorkflowRead(e) &&
            !["NOT_FOUND", "TARGET", "SCOPE", "INVALID_ARGUMENT"].includes(e.code)) {
          this.setData({ retryDraft: true, loaded: true, busy: false });
          return;
        }
        this.clearForm();
        this.setData({ error: e.message, loaded: true });
      }
    },
    retryDraftRead() { return this.load(true); },
    retryProjection() {
      return this.previewStale ? this.load(true) : this.scheduleProjection();
    },
    compareRows(fields, keys) {
      return fields.filter(f=>keys.includes(f.field_key)).map(f=>({
        key:f.field_key, label:f.label, mine:displayValue(f,this.changes[f.field_key]), latest:displayValue(f,f.value),
      }));
    },
    resolveConflict(event) {
      const {key, latest} = event.currentTarget.dataset;
      if (!this.data.conflicts.some(item => item.key === key)) return;
      if (latest) delete this.changes[key];
      const conflicts = this.data.conflicts.filter(item => item.key !== key);
      this.setData({conflicts});
      if (!conflicts.length) {
        if (!hasWorkflowTriggerEdits(this.data.runtime.fields, this.changes)) this.pendingEdits = null;
        this.renderFields();
        if (Object.keys(this.changes).length) this.scheduleProjection();
      }
    },
    renderFields() {
      const {runtime, action, skip} = this.data;
      // Presentation only. The workflow version still supplies every field and permission.
      const groupSchedule = runtime.definitionId === "standard-sample-v21" &&
        (/^N6[A-E]_/.test(runtime.nodeKey) || runtime.nodeKey === "N7_EXEC_OFFICE");
      let fields = runtime.fields
        .filter((f) => f.permission !== "hidden")
        .map((f) => {
          const writable = !this.data.skip && this.data.editable && canChange(f, this.data.action);
          const value = writable && Object.hasOwn(this.changes, f.field_key)
            ? this.changes[f.field_key]
            : f.value;
          const options = (f.options || f.validation?.options || [])
            .map((o) => (typeof o === "string" ? { label: reviewChoice(f.field_key,o), value: o } : o))
            .filter(o => workflowOptionAllowed(runtime,o.value))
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
            writable,
            schedule: groupSchedule && writable &&
              (f.field_key === "schedule_start_date" || f.field_key.endsWith("_days")),
            inlineChoice: f.type === "select" && options.length > 0 && options.length <= 3 &&
              options.every(o => typeof o.value === "string" && o.label?.length <= 6),
          };
        });
      const meeting = !this.data.formVersionId && runtime.definitionId === 'standard-sample-v21' &&
        ['END_KEEP','N5_PRODUCT_MEETING'].includes(runtime.nodeKey) && this.data.actions.some(a=>a.id==='submit') && this.data.editable;
      if (meeting) fields = fields.filter(f=>f.field_key==='meeting_feedback');
      const schedule = fields.filter(f => f.schedule);
      if (schedule.length) fields = fields.filter(f => !f.schedule).concat(schedule);
      const selected = this.data.actions.find(a=>a.id===action);
      const values = Object.fromEntries(fields.map(f => [f.field_key, f.value]));
      const decision = selected?.decision && fields.find(f=>f.field_key===selected.decision.field)?.value;
      const completing = !skip && (action === "submit" || action === "approve");
      const writableCount = fields.filter(f => f.writable).length;
      const reviewPair = this.data.actions.some(a=>a.id==='approve') && this.data.actions.some(a=>a.id==='reject');
      this.setData({
        meeting, meetingChoices, canSaveNote:meeting && this.data.actions.some(a=>a.id==='update'),
        fields, writableCount, referenceCount: fields.length - writableCount, completing,
        reviewPair,
        reviewOtherActions: reviewPair ? this.data.actions.filter(a=>!['approve','reject'].includes(a.id)) : [],
        missingCount: completing ? fields.filter(missingRequired).length : 0,
        scheduleCount: schedule.length,
        scheduleMissing: completing ? schedule.filter(missingRequired).length : 0,
        scheduleStart: schedule[0]?.field_key || "",
        targeted: !!selected?.chooseTargets,
        needsReason: actionNeedsComment(selected, decision, skip),
        hasReason: Boolean(this.data.comment?.trim()),
        actionLabel: runtime.nodeKey.startsWith("info_") ? "保存资料" : action ? workflowSubmitLabel(runtime, action, values) : "",
        blocked: selected?.blocked || (!runtime.formVersionId && ['standard-sample-v21', 'standard-sample-v1'].includes(runtime.definitionId)
          ? workflowApprovalBlocker(runtime.nodeKey, action, values)
          : ""),
      });
    },
    toggleReference() { this.setData({ showReference: !this.data.showReference }); },
    toggleSchedule() { this.setData({ showSchedule: !this.data.showSchedule }); },
    locateMissing() {
      const field = this.data.fields.find(missingRequired);
      if (!field) return;
      const verb = ["image", "file"].includes(field.type) ? "上传" :
        ["select", "multi_select", "date"].includes(field.type) ? "选择" : "填写";
      this.showIssue("field-" + field.field_key, "请" + verb + "「" + field.label + "」", field.schedule);
    },
    toggleHistory() { this.setData({ showHistory: !this.data.showHistory }); },
    showIssue(key, error, schedule = false) {
      const request = this.request;
      this.setData({ invalidKey: key, error, ...(schedule ? { showSchedule: true } : {}) }, () => {
        const query = this.createSelectorQuery();
        query.select("#node-" + key).boundingClientRect();
        query.selectViewport().scrollOffset();
        query.exec(([rect, viewport]) => {
          if (request !== this.request || this.data.invalidKey !== key || !rect || !viewport) return;
          wx.pageScrollTo({ scrollTop: Math.max(0, viewport.scrollTop + rect.top - 12), duration: 150 });
        });
      });
    },
    edit(event) {
      const node = event.currentTarget.dataset.node;
      if (!event.currentTarget.dataset.form && this.data.runtime?.activeNodes?.some(n=>n.nodeKey===node && n.selectable===false)) return;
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
      if (this.data.busy || this.data.uploading) return;
      this.projectionEpoch = {};
      this.setData({ skip: event.detail.value, comment: "", error: "", invalidKey: "", projecting: false, projectionError: "" });
      this.renderFields();
      if (!this.data.skip) this.scheduleProjection();
    },
    target(event) { this.setData({returnNodeKeys:event.detail.value, error: "", invalidKey: ""}); },
    selectReview(event) {
      const action = event.currentTarget.dataset.action;
      if (!this.data.reviewPair || !this.data.actions.some(a=>a.id===action)) return;
      this.choose({detail:{value:action}});
    },
    choose(event) {
      if (this.data.busy || this.data.uploading || event.detail.value === this.data.action) return;
      this.pendingEdits = null;
      this.setData({
        error: "", invalidKey: "", showReference: false,
        action: event.detail.value,
        comment: "",
        skip: false, returnNodeKeys: [], targeted: false, needsReason: false,
      });
      this.renderFields();
      this.scheduleProjection();
    },
    openPicker(event) {
      const pickerIndex = Number(event.currentTarget.dataset.index);
      if (!this.data.fields[pickerIndex]?.writable || this.data.busy) return;
      this.setData({ pickerIndex, pickerField: this.data.fields[pickerIndex] });
    },
    closePicker(event) {
      if (event?.detail.trigger === "confirm-btn") return;
      this.setData({ pickerField: null, pickerIndex: -1 });
    },
    change(event) {
      const f = this.data.pickerField
        ? this.data.fields.find(field => field.field_key === this.data.pickerField.field_key)
        : this.data.fields[Number(event.currentTarget.dataset.index)];
      if (this.data.pickerField) this.closePicker();
      if (!f?.writable || this.data.busy) return;
      if (this.data.error) this.setData({ error: "", invalidKey: "" });
      const v = event.detail.value;
      // Preserve intermediate digit input such as “0.” until constructing a request.
      this.changes[f.field_key] = f.type === "select" && Array.isArray(v) ? v[0] : v;
      this.renderFields();
      if (!this.data.runtime.shared || f.affectsFields) this.scheduleProjection();
    },
    scheduleProjection(allowRefresh = true) {
      this.previewStale = false;
      clearTimeout(this.projectionTimer);
      const epoch = (this.projectionEpoch = {});
      const request = this.request;
      const { runtime, action } = this.data;
      if (!action || action === "reject" || this.data.skip || !runtime || !this.data.editable ||
          this.data.formVersionId || (runtime.shared && !runtime.fields.some(f => f.affectsFields))) {
        this.setData({ projecting: false, projectionError: "" });
        return;
      }
      this.setData({ projecting: true, projectionError: "" });
      this.projectionTimer = setTimeout(async () => {
        if (request !== this.request || epoch !== this.projectionEpoch) return;
        try {
          const payload = Object.fromEntries(
            this.data.fields
              .filter(
                (f) => (!runtime.shared || f.affectsFields) && f.writable && Object.hasOwn(this.changes, f.field_key),
              )
              .map((f) => [f.field_key, fieldValue(f, this.changes[f.field_key])]),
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
          const pending = reconcileWorkflowPreview(this.pendingEdits, res.fields, action);
          this.pendingEdits = null;
          if (pending) {
            Object.assign(this.changes, pending.values);
            this.setData({conflicts:this.compareRows(res.fields,pending.conflicts)});
          }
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
          this.setData({ runtime: { ...runtime, fields }, error: "", invalidKey: "", projecting: false });
          this.renderFields();
        } catch (e) {
          if (request !== this.request || epoch !== this.projectionEpoch) return;
          if (accessLost(e)) return this.load();
          this.previewStale = workflowVersionConflict(e);
          if (this.previewStale && allowRefresh) return this.load(true);
          this.setData({ projectionError: this.previewStale ? "流程再次更新，请重新核对" : e.message || "字段更新失败", projecting: false });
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
      this.setData({ uploading: true, error: "", invalidKey: "" });
      const owner = api.draftOwner();
      this.triggerEvent("picker", { active: true });
      const request = this.request;
      try {
        const file = await new Promise<{
          path: string;
          name: string;
          size: number;
        }>((resolve, reject) =>
          field.type === "image" ? choosePhotoFile(resolve, reject) : wx.chooseMessageFile({
            count: 1,
            type: field.field_key.endsWith('_bom_file') ? 'file' : "all",
            ...(field.field_key.endsWith('_bom_file') ? {extension:['xls','xlsx']} : {}),
            success: (r) => resolve(r.tempFiles[0]),
            fail: reject,
          }),
        );
        if (field.field_key.endsWith('_bom_file') && !/\.xlsx?$/i.test(file?.name || ''))
          throw new Error('请上传填好的 Excel 文件');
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
              .map((f) => [f.field_key, fieldValue(f, this.changes[f.field_key])]),
          ),
          fileName: file.name,
          contentBase64,
        });
        if (request === this.request) {
          this.changes[field.field_key] = fileId;
          this.renderFields();
        }
      } catch (e) {
        if (request === this.request && !e.errMsg?.includes("cancel"))
          this.setData({ error: e.message || "附件选择失败" });
      } finally {
        if (request === this.request) this.setData({ uploading: false });
        this.triggerEvent("picker", { active: false });
      }
    },
    comment(event) {
      this.setData({ comment: event.detail.value, hasReason: Boolean(event.detail.value.trim()), error: "", invalidKey: "" });
    },
    saveDraft() {
      if (this.data.retryDraft || this.data.conflicts.length || !this.slot || this.data.formVersionId || this.data.busy || this.data.uploading || this.data.projecting) return;
      if (!this.owner || this.owner !== api.draftOwner())
        return wx.showToast({ title: "请重新进入待办后再保存", icon: "none" });
      try {
        wx.setStorageSync(this.slot, this.changes);
        wx.showToast({ title: "草稿已存本机", icon: "none" });
      } catch {
        wx.showToast({ title: "草稿未保存，请检查本机空间", icon: "none" });
      }
    },
    decide(event) {
      if (!this.data.meeting) return;
      return this.submit(event.currentTarget.dataset.choice);
    },
    async submit(choice) {
      if (this.data.busy || this.data.uploading || this.data.projecting ||
          this.data.retryDraft || this.data.conflicts.length || this.data.projectionError || this.data.blocked || !this.data.action || !this.data.editable) return;
      if (this.owner && this.owner !== api.draftOwner())
        return this.setData({ error: "账号已变更，请重新进入待办" });
      const request = this.request;
      const { runtime, comment, skip, needsReason, targeted, returnNodeKeys } = this.data;
      const action = this.data.meeting ? (choice==='note'?'update':'submit') : this.data.action;
      if (this.data.meeting && (!this.data.actions.some(a=>a.id===action) ||
        (runtime.nodeKey==='END_KEEP' ? choice!=='resume' : choice!=='note' && !meetingChoices.some(c=>c.value===choice)))) return;
      if (targeted && !returnNodeKeys.length) return this.showIssue("targets", "请选择退回专项");
      if (this.data.missingCount) return this.locateMissing();
      if (needsReason && !comment.trim()) return this.showIssue("reason", "请填写原因");
      const payload = Object.fromEntries(
        this.data.fields
          .filter((f) => f.writable && Object.hasOwn(this.changes, f.field_key))
          .map((f) => [f.field_key, fieldValue(f, this.changes[f.field_key])]),
      );
      if (this.data.meeting && action==='submit' && choice!=='resume') payload.product_decision = choice;
      const decisionField = this.data.actions.find(a=>a.id===action)?.decision?.field;
      if (decisionField) {
        const decision = this.data.fields.find(field => field.field_key === decisionField)?.value;
        if (!decision) return this.showIssue("field-" + decisionField, "请选择审批结果");
        payload[decisionField] = decision;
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
        if (runtime.nodeKey.startsWith('info_') || ['submit','reject','approve'].includes(action)) {
          wx.navigateBack();
        } else await this.load();
      } catch (e) {
        if (request !== this.request) return;
        if (workflowVersionConflict(e)) return this.load(true);
        if (accessLost(e)) return this.load();
        this.setData({ error: e.message });
      } finally {
        if (request === this.request) this.setData({ busy: false });
      }
    },
  },
});
