import { defineComponent } from 'vue';
import { Layout } from 'ant-design-vue';
import styles from './index.module.less';

export default defineComponent({
  name: 'PageFooter',
  setup() {
    return () => (
      <Layout.Footer class={styles.page_footer}>森澈物料 ERP · 样品台账管理</Layout.Footer>
    );
  },
});
