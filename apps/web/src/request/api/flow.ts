import { webAction } from '@senche/constants';
import { bindAction, type WebTransport } from '@/request/transport';
export function flowApi(send: WebTransport) {
  return {
    formGetVersion: bindAction(send, webAction.flow.formGetVersion),
    formList: bindAction(send, webAction.flow.formList),
    formPublish: bindAction(send, webAction.flow.formPublish),
    formSaveDraft: bindAction(send, webAction.flow.formSaveDraft),
    onsiteActivate: bindAction(send, webAction.flow.onsiteActivate),
    onsiteListReleases: bindAction(send, webAction.flow.onsiteListReleases),
    onsitePublish: bindAction(send, webAction.flow.onsitePublish),
    onsiteSaveDraft: bindAction(send, webAction.flow.onsiteSaveDraft),
    qrcodeResolve: bindAction(send, webAction.flow.qrcodeResolve),
    statsExecDashboard: bindAction(send, webAction.flow.statsExecDashboard),
    statsHrMonthlyInbound: bindAction(send, webAction.flow.statsHrMonthlyInbound),
    workflowArchive: bindAction(send, webAction.flow.workflowArchive),
    workflowGetDatasetRows: bindAction(send, webAction.flow.workflowGetDatasetRows),
    workflowGetDraft: bindAction(send, webAction.flow.workflowGetDraft),
    workflowList: bindAction(send, webAction.flow.workflowList),
    workflowListVersions: bindAction(send, webAction.flow.workflowListVersions),
    workflowPublish: bindAction(send, webAction.flow.workflowPublish),
    workflowSaveDraft: bindAction(send, webAction.flow.workflowSaveDraft),
    workflowStart: bindAction(send, webAction.flow.workflowStart),
    workflowStartInstance: bindAction(send, webAction.flow.workflowStartInstance),
  };
}
