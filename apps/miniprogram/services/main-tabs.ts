export type MainTab = 'library' | 'todo' | 'supplier' | 'mine';

export const MAIN_TAB_ROUTES: Record<MainTab, string> = {
  library: '/pages/samples/index?tab=library',
  todo: '/pages/samples/index?tab=todo',
  supplier: '/pages/suppliers/index',
  mine: '/pages/samples/index?tab=profile',
};
