import { addCollection } from '@iconify/vue';

import antDesign from '@iconify-json/ant-design/icons.json';

export const icons = { 'Ant Design': antDesign } as const;

export type DefaultIconsType = `ant-design:${keyof typeof antDesign.icons}`;

export const setupIcons = () => {
  Object.values(icons).forEach((item) => addCollection(item));
};
