import { createTransport } from '@/request/transport';
import { authApi } from '@/request/api/auth';
import { accessApi } from '@/request/api/access';
import { sampleApi } from '@/request/api/sample';
import { flowApi } from '@/request/api/flow';
import { excelApi } from '@/request/api/excel';

export function createWebApi(clearDesk: () => void) {
  const send = createTransport(clearDesk);
  return {
    auth: authApi(send),
    access: accessApi(send),
    samples: sampleApi(send),
    flow: flowApi(send),
    excel: excelApi(send),
  };
}

export { formatUtcDate } from '@senche/utils/calendar';
export { excelTemplateNodes, formatDatasetEntries } from '@senche/utils/sample-view';
export { withPagedList } from '@senche/request';

export {
  sampleStatus,
  sampleStatusLabels,
  onsitePhase,
  onsitePhaseLabels,
  errorCode,
  warehouseRole,
  dataScope,
  permissionCode,
  flowNodeKind,
  flowNodeKindLabels,
  flowCanvasDefaults,
} from '@senche/constants';
