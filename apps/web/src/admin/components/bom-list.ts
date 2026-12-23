import { defineComponent, onMounted, ref } from 'vue';
import { message } from 'ant-design-vue';
import { dossier } from '../dossier.ts';
import { download, readFile } from '../../request/admin-api.ts';

type Workbook = {
  id: string;
  name: string;
  code: string;
  key: string;
  filename: string;
  sheets?: string[];
  loading?: boolean;
};

export default defineComponent({
  setup() {
    const family = ref('food'),
      rows = ref<Workbook[]>([]),
      page = ref(1),
      total = ref(0),
      busy = ref(false);
    let seq = 0;
    async function load(n = 1) {
      const ticket = ++seq;
      page.value = n;
      busy.value = true;
      rows.value = [];
      total.value = 0;
      try {
        const list = await dossier<{ rows: Workbook[]; total: number }>('_', 'list', {
          view: 'bom',
          family: family.value,
          page: n,
        });
        if (ticket === seq) {
          rows.value = list.rows;
          total.value = list.total;
        }
      } catch (e) {
        if (ticket === seq) message.error(e instanceof Error ? e.message : '读取失败');
      } finally {
        if (ticket === seq) busy.value = false;
      }
    }
    async function open(item: Workbook, preview: boolean) {
      const path = 'samples/' + encodeURIComponent(item.id) + '/dossier-file';
      item.loading = true;
      try {
        if (!preview) {
          await download(path, { key: item.key }, item.filename);
          return;
        }
        const { blob } = await readFile(path, { key: item.key }, item.filename);
        const { read } = await import('xlsx');
        item.sheets = read(await blob.arrayBuffer(), {
          type: 'array',
          bookSheets: true,
        }).SheetNames;
      } catch (e) {
        message.error(preview ? '无法读取工作表，请下载原文件查看' : '文件下载失败');
      } finally {
        item.loading = false;
      }
    }
    onMounted(() => load());
    return { family, rows, total, busy, page, load, open };
  },
  template: `
<a-radio-group v-model:value="family" @change="load()">
 <a-radio-button value="food">食品 BOM</a-radio-button>
 <a-radio-button value="other">非食品 BOM</a-radio-button>
</a-radio-group>
<a-list :loading="busy" :data-source="rows">
 <template #renderItem="{item}"><a-list-item>
 <a-list-item-meta :title="item.name+' · '+item.code">
 <template #description>{{item.filename}}
 <a-list v-if="item.sheets" size="small" :data-source="item.sheets">
 <template #renderItem="{item:sheet}"><a-list-item>{{sheet}}</a-list-item></template>
 </a-list></template>
 </a-list-item-meta>
 <a-space><a-button :loading="item.loading" @click="item.sheets?item.sheets=undefined:open(item,true)">{{item.sheets?'收起工作表':'查看工作表'}}</a-button>
 <a-button :disabled="item.loading" @click="open(item,false)">下载原文件</a-button></a-space>
 </a-list-item></template>
</a-list>
<a-pagination v-if="total>30" :current="page" :total="total" :page-size="30" :show-size-changer="false" @change="load"/>
`,
});
