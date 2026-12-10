import { webAction } from '@senche/constants';
import { bindAction, type WebTransport } from '@/request/transport';
export function sampleApi(send: WebTransport) {
  return {
    deleteSample: bindAction(send, webAction.sample.deleteSample),
    getCreateRequestResult: bindAction(send, webAction.sample.getCreateRequestResult),
    getSample: bindAction(send, webAction.sample.getSample),
    getSnapshot: bindAction(send, webAction.sample.getSnapshot),
    maintainCategory: bindAction(send, webAction.sample.maintainCategory),
    maintainShelf: bindAction(send, webAction.sample.maintainShelf),
    saveSample: bindAction(send, webAction.sample.saveSample),
    sealCreateRequest: bindAction(send, webAction.sample.sealCreateRequest),
  };
}
