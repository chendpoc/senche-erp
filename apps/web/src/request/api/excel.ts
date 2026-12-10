import { webAction } from '@senche/constants';
import { bindAction, type WebTransport } from '@/request/transport';
export function excelApi(send: WebTransport) {
  return {
    commitImport: bindAction(send, webAction.excel.commitImport),
    exportTemplate: bindAction(send, webAction.excel.exportTemplate),
    getJob: bindAction(send, webAction.excel.getJob),
    listJobs: bindAction(send, webAction.excel.listJobs),
    listTemplates: bindAction(send, webAction.excel.listTemplates),
    previewImport: bindAction(send, webAction.excel.previewImport),
    saveTemplate: bindAction(send, webAction.excel.saveTemplate),
    stageAttachment: bindAction(send, webAction.excel.stageAttachment),
    toggleTemplate: bindAction(send, webAction.excel.toggleTemplate),
    exportSamplesXlsx: bindAction(send, webAction.excel.exportSamplesXlsx),
    previewSampleExport: bindAction(send, webAction.excel.previewSampleExport),
  };
}
