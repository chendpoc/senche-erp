const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const { informationTabs, primaryInformationTab, informationRecordTitle } = require('../../miniprogram_npm/@senche/utils/sample-information.js');
const { workflowHistoryAction } = require('../../miniprogram_npm/@senche/utils/workflow-stage.js');
const descriptions = {
  basic:'产品信息 · 存储与生产', receipt:'收样 · 批次 · 货位',
  qualification:'工厂资料 · 供应商风险与资质', pricing:'食品或非食品 Excel 报价表',
  quality:'合格结论 · 品控报告',factory:'合格结论 · 验厂报告',
  product:'设计图 · 补充说明', logistics:'仓配附件 · 补充说明',order:'是否下单 · 补充说明',
};
const detailPages = [...Object.keys(descriptions), 'more', 'history', 'shipping', 'published'];
function businessInfo(view, sample, checklist) {
  const groups = informationTabs(view);
  const pending = [];
  const intake = (checklist || []).map((row, index) => ({...row, index}))
    .filter(row => row.action && (!row.done || row.action === 'confirm'));
  const stages = view?.overview?.infos || [];
  const current = stages.find(n => n.id === view.nodeKey);
  for (const row of intake) {
    pending.push({ kind:'intake', index:row.index, title:row.title, label:row.button, detail:row.status, group:'receipt' });
  }
  if (view?.allowedActions?.length && (!view.overview || current?.actionable)) {
    const group = primaryInformationTab(view.nodeKey,view?.overview);
    const approval = view.allowedActions.includes('approve');
    if (!intake.some(row => row.form?.nodeKey === view.nodeKey && !row.form.formVersionId)
      && !(group === 'receipt' && intake.length)) {
      pending.push({ kind:'form', nodeKey:view.nodeKey, title:informationRecordTitle(group,view.nodeKey,view.title), label:view.nodeKey==='END_KEEP'?'重新上会':view.nodeKey==='N5_PRODUCT_MEETING'?'产品会评审':approval ? '查看并审核' : '填写资料', group });
    }
  }
  for (const n of stages.filter(n => n.display && n.actionable && n.id !== view.nodeKey)) {
    const group = primaryInformationTab(n.id,view?.overview);
    pending.push({kind:'form', nodeKey:n.id, title:informationRecordTitle(group,n.id,n.title), label:'去办理', detail:n.missing.join('、'), group});
  }
  if (view && !view.overview) {
    for (const n of (view.activeNodes || []).filter(n=>n.nodeKey!==view.nodeKey && n.selectable!==false && n.status!=='ready'))
      pending.push({kind:'form',nodeKey:n.nodeKey,title:n.title,label:'去办理',group:primaryInformationTab(n.nodeKey,view?.overview)});
  }
  for (const b of view?.boundForms || []) {
    if (!b.allowedActions?.length || b.history?.length || pending.some(a => a.kind === 'intake' &&
      checklist[a.index]?.form?.taskId === b.taskId && checklist[a.index]?.form?.formVersionId === b.formVersionId)) continue;
    pending.push({kind:'form', nodeKey:b.nodeKey, taskId:b.taskId, formVersionId:b.formVersionId,
      title:b.title, label:'填写资料', group:primaryInformationTab(b.nodeKey,view?.overview)});
  }
  const infoGroups = groups.map(group => {
    const related = stages.filter(n => group.nodes.some(node => node.key === n.id));
    const actions = pending.filter(p => p.group === group.key);
    const recordKey='info_'+group.key;
    const record=(view?.records?.[recordKey]||[]).map(f=>({...f,display:
      f.type==='file'||f.type==='image' ? (f.value?'已上传':'未上传') :
      f.field_key==='supplier_risk_free' ? ({yes:'无风险',no:'有风险'}[f.value]||'—') :
      f.field_key==='credentials_complete' ? ({yes:'齐全',no:'不齐全'}[f.value]||'—') :
      ({yes:'合格',no:'不合格',order:'下单',decline:'不下单'}[f.value]??f.value??'—')}));
    let status = related.some(n => n.actionable || n.status === 'active' || n.status === 'needs_rework')
      ? related.some(n => n.missing?.length) ? '待填写' : '办理中'
      : related.some(n => ['completed','skipped','returned'].includes(n.status)) ? '已有记录' : '暂无资料';
    if (group.key === 'basic' && !related.length) status = sample.intake?.missing?.length ? '待完善' : '已建档';
    if (group.key === 'receipt') status = actions.length ? actions[0].detail || '待办理'
      : sample.inventoryStatus === 'stored' || sample.status === 'stored' ? '已入库' : sample.intake?.label || sample.statusLabel || '查看';
    if (actions.length) status = actions[0].label === '查看并审核' ? '待审核' : actions[0].label === '填写资料' ? '待填写' : '待办理';
    const boundForms = (view?.boundForms || []).filter(b => primaryInformationTab(b.nodeKey,view?.overview) === group.key)
      .map(b => ({...b, identity:b.taskId+'/'+b.formVersionId, status:b.history?.length ? '已提交' : b.formRevision ? '已暂存' : '待填写'}));
    return {...group, record,recordKey,nodes:group.nodes.map(n=>({...n,title:informationRecordTitle(group.key,n.key,n.title)})), description:descriptions[group.key], status, actions, boundForms,
      theme:actions.length ? 'warning' : status === '已有记录' || status === '已入库' || status === '已建档' ? 'success' : 'default'};
  });
  const workflowRecords = (view?.history || []).filter(row=>row.id && row.at && row.nodeKey &&
    (!view.overview || stages.some(stage=>stage.id===row.nodeKey && stage.display)))
    .map(row=>{
      const title = stages.find(stage=>stage.id===row.nodeKey)?.title || '样品资料';
      const name = informationRecordTitle(primaryInformationTab(row.nodeKey,view?.overview),row.nodeKey,title);
      const at = new Date(row.at);
      const time = Number.isNaN(at.getTime()) ? String(row.at) : at.toLocaleString('zh-CN',{hour12:false});
      return {
        id:row.id,
        title:name+' · '+workflowHistoryAction(row.nodeKey,row.actionType,row.field_diffs).label,
        at:row.at,
        description:[row.actorName,time].filter(Boolean).join(' · '),
      };
    }).sort((a,b)=>String(b.at).localeCompare(String(a.at)) || String(b.id).localeCompare(String(a.id)));
  return {infoGroups, workflowRecords, primaryAction: sample.deleted ? null : pending[0] || null};
}

function workflowMethods(api) {
  return {
    async loadInformation(revision = this.refreshRevision) {
      const {sample} = this.data;
      if (!sample || !this.data.nodeFlow || this.detailHidden || this.unloaded) return;
      const request = this.informationRequest = {};
      const owner = api.draftOwner?.();
      const current = () => this.informationRequest === request && revision === this.refreshRevision &&
        !this.detailHidden && !this.unloaded && owner === api.draftOwner?.();
      this.setData({ informationLoading:true, informationError:'' });
      try {
        const view = await api.flowRequest(warehouseAction.workflowCurrentNode, { sampleId:sample.id, overview:true });
        if (!current()) return;
        const infoView = view?.sampleId && view.sampleId !== sample.id ? null : view || null;
        const info = businessInfo(infoView, sample, this.data.intakeRows);
        this.setData({...info,infoView,activeGroup:info.infoGroups.find(group=>group.key===this.data.tab)||null,informationLoading:false});
      } catch (error) {
        if (!current()) return;
        this.setData({informationLoading:false, informationError:error.message || '资料读取失败'});
      }
    },
    retryInformation() { return this.loadInformation(); },
    startPrimary() {
      const action = this.data.primaryAction;
      if (!action || !this.data.sample || this.data.sample.deleted || this.detailHidden || this.data.busy || this.data.retryWrite) return;
      if (action.kind === 'intake') return this.handleIntake({currentTarget:{dataset:{index:action.index}}});
      return this.openInformationForm({currentTarget:{dataset:action}});
    },
    openInformationForm(event) {
      const {nodeKey,taskId,formVersionId} = event.currentTarget.dataset;
      if (!nodeKey || !this.data.sample || this.data.sample.deleted || this.detailHidden || this.data.busy || this.data.retryWrite) return;
      const view = this.data.infoView;
      if (!formVersionId && view?.manageRecords && nodeKey==='info_'+this.data.tab && view.records?.[nodeKey])
        return wx.navigateTo({url:'/pages/sample-form/index?id='+encodeURIComponent(this.id)+'&nodeKey='+encodeURIComponent(nodeKey)});
      const permitted = formVersionId ? view?.boundForms?.some(f=>f.nodeKey===nodeKey && f.taskId===taskId && f.formVersionId===formVersionId && f.allowedActions?.length)
        : view?.overview?.infos?.some(n=>n.id===nodeKey && n.display && n.actionable) ||
        (!view?.overview && (view?.nodeKey===nodeKey && view.allowedActions?.length ||
          view?.activeNodes?.some(n=>n.nodeKey===nodeKey && n.selectable!==false && n.status!=='ready')));
      if (!permitted) return;
      const binding = formVersionId ? '&formVersionId='+encodeURIComponent(formVersionId)+'&taskId='+encodeURIComponent(taskId) : '';
      return wx.navigateTo({url:'/pages/sample-form/index?id='+encodeURIComponent(this.id)+'&nodeKey='+encodeURIComponent(nodeKey)+binding});
    },
  };
}
module.exports = { businessInfo, detailPages, informationTabs, workflowMethods };
