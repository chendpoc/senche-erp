import type { Ref } from 'vue';
import type { Sample, SampleWorkspace } from '../model.ts';

export interface DetailContext {
  sampleId: Readonly<Ref<string>>;
  sample: Readonly<Ref<Sample | undefined>>;
  workspace: Readonly<Ref<SampleWorkspace | undefined>>;
  revision: Readonly<Ref<number>>;
  view: Ref<string>;
  busy: Ref<string>;
  initialLoad(): Promise<void>;
  operationFailed(cause: unknown, fallback: string): Promise<void>;
}
