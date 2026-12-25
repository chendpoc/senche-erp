export type MainTab = 'library' | 'todo' | 'meeting' | 'supplier' | 'mine';

export const MAIN_TAB_ROUTES: Record<MainTab, string> = {
  library: '/pages/samples/index?tab=library',
  todo: '/pages/samples/index?tab=todo',
  meeting: '/pages/meetings/index',
  supplier: '/pages/suppliers/index',
  mine: '/pages/samples/index?tab=profile',
};
