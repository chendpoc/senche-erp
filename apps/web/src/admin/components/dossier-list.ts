import { downloadWorkbook } from '../excel-download.ts';
import {
  defineComponent,
  ref,
  reactive,
  nextTick,
  onMounted,
  computed,
  onBeforeUnmount,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { message } from 'ant-design-vue';
import { download } from '../../request/admin-api.ts';
import { transitionSample } from '../pages/sample-transition.ts';
import { dossier, write, type Detail, type List, type Summary } from '../dossier.ts';

export default defineComponent({
  props: ['categories', 'suppliers', 'owners', 'blind', 'canExport', 'canTransfer', 'canArchive'],
  emits: ['mode', 'transfer'],
  setup(_, { emit }) {
    const route = useRoute(),
      router = useRouter(),
      result = ref<List>(),
      busy = ref(false),
      error = ref(''),
      selected = ref<string[]>([]),
      slide = ref(-1);
    const keyword = ref('');
    const filter = reactive({
      q: '',
      archived: false,
      categoryId: undefined,
      supplierId: undefined,
      ownerId: undefined,
      roster: String(route.query.roster || ''),
      page: 1,
      missing: '',
      stock: '',
      received: '',
      expiry: '',
      decisions: { qa: '', bid: '', decision: '' },
    });
    const current = computed(() => result.value?.rows[slide.value]);
    const position = computed(() => (filter.page - 1) * 30 + slide.value + 1);
    const selection = computed(
      () => result.value?.rows.filter((row) => selected.value.includes(row.id)) ?? [],
    );
    const picture = ref(''),
      basics = ref<{ label: string; value: string }[]>([]),
      slideError = ref('');
    let ticket = 0;
    function closeSlide() {
      ticket++;
      slide.value = -1;
      if (picture.value) URL.revokeObjectURL(picture.value);
      picture.value = slideError.value = '';
      basics.value = [];
    }
    onBeforeUnmount(closeSlide);
    async function show(index: number) {
      if (!result.value || busy.value) return;
      const page = filter.page;
      if (index < 0 || index >= result.value.rows.length) {
        filter.page += index < 0 ? -1 : 1;
        const original = ticket;
        await load();
        if (ticket !== original) return;
        if (error.value) {
          filter.page = page;
          return;
        }
        index = index < 0 ? result.value.rows.length - 1 : 0;
      }
      closeSlide();
      slide.value = index;
      const item = current.value;
      if (!item) return;
      const token = ticket;
      try {
        const detail = await dossier<Detail>(item.id, 'detail');
        if (token !== ticket) return;
        basics.value = detail.fields
          .filter(
            (f) =>
              f.group === 'basic' &&
              !['picture', 'name'].includes(f.key) &&
              (!f.when || detail.values[f.when] === f.equals),
          )
          .map((f) => ({
            label: f.label,
            value:
              f.options?.[detail.values[f.key]] || f.previousLabel || detail.values[f.key] || '—',
          }));
        const key = detail.values.picture;
        if (key && detail.files[key]?.mime.startsWith('image/'))
          await download(
            'samples/' + encodeURIComponent(item.id) + '/dossier-file',
            { key },
            detail.files[key].name,
            (blob) => {
              if (ticket === token) picture.value = URL.createObjectURL(blob);
            },
          );
      } catch {
        if (ticket === token) slideError.value = '展示资料加载失败，请重试';
      }
    }
    function archive(row: Summary) {
      transitionSample(row, filter.archived ? 'restart' : 'archive', () => load(true));
    }
    function togglePool() {
      filter.archived = !filter.archived;
      filter.roster = '';
      filter.decisions = { qa: '', bid: '', decision: '' };
      return load(true);
    }
    let seq = 0;
    async function load(reset = false) {
      if (reset) {
        filter.page = 1;
        filter.q = keyword.value;
      }
      const id = ++seq;
      busy.value = true;
      try {
        const data = await dossier<List>('_', 'list', filter);
        if (seq !== id) return;
        error.value = '';
        result.value = data;
        selected.value = [];
        emit('mode', data.enabled, data.rows);
      } catch (e) {
        if (seq !== id) return;
        closeSlide();
        selected.value = [];
        result.value = undefined;
        error.value = e instanceof Error ? e.message || '加载失败' : '加载失败';
      } finally {
        if (seq === id) busy.value = false;
      }
    }
    async function batch(op: string) {
      if (!result.value || busy.value) return;
      busy.value = true;
      try {
        if (op === 'clear') await dossier('_', 'clear', { revision: result.value.revision });
        else {
          const rows = result.value.rows.filter((s) => selected.value.includes(s.id));
          const failed: string[] = [];
          for (const row of rows)
            try {
              await write(row, op);
            } catch {
              failed.push(row.name);
            }
          if (failed.length) message.warning('未更新 · ' + failed.join('、'));
        }
      } catch (e) {
        message.error(e instanceof Error ? e.message : '操作失败');
      } finally {
        await load(true);
      }
    }
    function open(s: Summary) {
      history.replaceState(
        {
          ...history.state,
          dossierFilter: JSON.stringify(filter),
          positionY: document.querySelector('.tabs-view-content')?.scrollTop ?? window.scrollY,
        },
        '',
      );
      router.push({ name: 'SampleDetail', params: { id: s.id }, state: { fromDossierList: true } });
    }
    onMounted(async () => {
      if (history.state?.dossierFilter)
        Object.assign(filter, JSON.parse(history.state.dossierFilter));
      keyword.value = filter.q;
      await load();
      await nextTick();
      if (history.state?.dossierFilter) {
        const container = document.querySelector('.tabs-view-content') || window;
        container.scrollTo(0, history.state.positionY || 0);
      }
    });
    const exporting = ref(false);
    async function exportRows(ids: string[]) {
      if (!ids.length || exporting.value || busy.value) return;
      exporting.value = true;
      try {
        await downloadWorkbook('ledger', ids);
      } catch (e) {
        message.error(e instanceof Error ? e.message : '导出失败');
      } finally {
        exporting.value = false;
      }
    }
    return {
      exporting,
      exportRows,
      filter,
      keyword,
      result,
      busy,
      selected,
      load,
      error,
      batch,
      open,
      current,
      show,
      closeSlide,
      picture,
      basics,
      slideError,
      position,
      archive,
      togglePool,
      selection,
      slide,
      choices: { qa: '资质审核', bid: '报价审核', decision: '产品会' },
      extra: { missing: '资料待补充', stock: '有库存', received: '已实收' },
    };
  },
  template: `
 <a-alert v-if="error" type="error" :message="error"><template #action><a-button @click="load()">重试</a-button></template></a-alert>
 <a-card v-if="result?.enabled" :title="filter.archived?'归档样品':filter.roster?'上会名单':'样品列表'">
 <template #extra><a-space wrap>
 <a-button v-if="canExport&&!filter.archived" :disabled="busy||exporting||!selection.length" @click="exportRows(selection.map(row=>row.id))">批量导出（{{selection.length}}）</a-button>
 <a-button v-if="canArchive" :disabled="busy" @click="togglePool">{{filter.archived?'返回样品列表':'归档样品'}}</a-button>
 <a-button v-if="canTransfer&&!filter.archived" :disabled="busy||!selection.length" @click="$emit('transfer',selection)">批量转派</a-button>
 <slot v-if="!filter.archived"/></a-space></template>
 <a-space wrap style="margin-bottom:16px" v-if="result.admin&&!filter.archived">
 <a-radio-group v-model:value="filter.roster" @change="load(true)">
 <a-radio-button value="">全部样品</a-radio-button><a-radio-button value="all">上会名单 {{result.listed}}</a-radio-button>
 <a-radio-button value="false">待评审 {{result.listed-result.finished}}</a-radio-button><a-radio-button value="true">已评审 {{result.finished}}</a-radio-button></a-radio-group>
 <a-button :disabled="busy||!selected.length" @click="batch(filter.roster?'remove':'add')">{{filter.roster?'移出名单':'加入上会名单'}}</a-button>
 <template v-if="filter.roster"><a-button :disabled="!result.rows.length" @click="show(0)">开始展示</a-button>
 <a-popconfirm :title="'清空全部 '+result.rosterTotal+' 件上会样品？包含筛选外的样品，保留历史结论。'" @confirm="batch('clear')"><a-button danger :disabled="busy||!result.rosterTotal">清空名单</a-button></a-popconfirm></template></a-space>
 <a-space wrap><a-input v-model:value="keyword" placeholder="样品名 / 编码" allow-clear @pressEnter="load(true)"/>
 <a-select allow-clear show-search option-filter-prop="label" placeholder="全部品类" v-model:value="filter.categoryId" :options="categories.map(x=>({value:x.id,label:x.name}))" style="width:150px" @change="load(true)"/>
 <a-select v-if="!blind" allow-clear show-search option-filter-prop="label" placeholder="全部供应商" v-model:value="filter.supplierId" :options="suppliers.map(x=>({value:x.id,label:x.name}))" style="width:150px" @change="load(true)"/>
 <a-select v-if="!blind" allow-clear show-search option-filter-prop="label" placeholder="全部负责人" v-model:value="filter.ownerId" :options="owners" style="width:150px" @change="load(true)"/>
 <template v-if="result.admin"><a-select v-for="(title,k) in choices" v-model:value="filter.decisions[k]" style="width:122px" @change="load(true)">
 <a-select-option value="">{{title}}</a-select-option><a-select-option value="pending">{{k==='decision'?'从未评审':'待审核'}}</a-select-option>
 <a-select-option v-for="v in k==='decision'?['定品','留样','淘汰']:['通过','不通过']" :value="v">{{v}}</a-select-option></a-select></template>
 <a-select v-for="(title,k) in extra" v-model:value="filter[k]" style="width:145px" @change="load(true)"><a-select-option value="">{{title}}</a-select-option><a-select-option v-for="v in ['true','false']" :value="v">{{title}} · {{v==='true'?'是':'否'}}</a-select-option></a-select>
 <a-select v-model:value="filter.expiry" style="width:130px" @change="load(true)"><a-select-option v-for="(t,v) in {'':'保质期',soon:'30 天内到期',expired:'已过期',ok:'正常'}" :value="v">{{t}}</a-select-option></a-select>
 <a-button type="primary" @click="load(true)">查询</a-button></a-space>
 <a-list :data-source="result.rows" :loading="busy"><template #renderItem="{item}"><a-list-item>
 <a-space><a-checkbox v-if="!filter.archived&&(result.admin||canTransfer||canExport)" :checked="selected.includes(item.id)" @change="e=>selected=e.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id)"/>
 <a-button type="link" @click="open(item)">{{item.name}}</a-button>{{item.productCode||item.code}}　{{item.owner}}　实收 {{item.received}} / 在库 {{item.stock}}
 <a-tag :color="item.missing.length?'orange':'green'">{{item.missing.length?'待补充 '+item.missing.length+' 项':'已完善'}}</a-tag></a-space>
 <a-space wrap><template v-if="result.admin">资质 {{item.decisions.qa||'待审核'}}　报价 {{item.decisions.bid||'待审核'}}<a-tag>{{item.decisions.decision||'未评审'}}</a-tag><a-tag v-if="item.round" color="blue">{{item.done?'已评审':'待评审'}}</a-tag></template>
 <a-button v-if="canArchive" :danger="!filter.archived" :disabled="busy" @click="archive(item)">{{filter.archived?'重新启用':'归档'}}</a-button>
 <a-button v-if="canExport&&!filter.archived" :disabled="busy||exporting" @click="exportRows([item.id])">导出</a-button>
 <a-button @click="open(item)">详情</a-button></a-space></a-list-item></template></a-list>
 <a-pagination v-model:current="filter.page" :page-size="30" :total="result.total" :show-size-changer="false" @change="load()"/>
 <a-modal :open="!!current" :title="current?.name" :width="800" :footer="null" @cancel="closeSlide">
 <div v-if="current">
 <a-space direction="vertical" size="middle" style="width:100%">
 <a-space><a-button :disabled="busy||position===1" @click="show(slide-1)">上一件</a-button>
 {{position}} / {{result.total}}
 <a-button type="primary" :disabled="busy||position>=result.total" @click="show(slide+1)">下一件</a-button></a-space>
 <a-button v-if="slideError" type="link" @click="show(slide)">{{slideError}}</a-button>
 <a-row :gutter="16" align="middle">
 <a-col v-if="picture" :xs="24" :sm="7"><a-image :src="picture" :alt="current.name" width="100%" :height="180" style="object-fit:contain"/></a-col>
 <a-col :xs="24" :sm="picture?17:24">
 <a-descriptions size="small" :column="1">
 <a-descriptions-item label="产品编码">{{current.productCode||current.code}}</a-descriptions-item>
 <a-descriptions-item label="品类">{{categories.find(c=>c.id===current.category)?.name||'—'}}</a-descriptions-item>
 <a-descriptions-item label="负责人">{{current.owner||'—'}}</a-descriptions-item>
 <a-descriptions-item label="实收 / 在库">{{current.received}} / {{current.stock}} 件</a-descriptions-item>
 </a-descriptions></a-col></a-row>
 <a-descriptions bordered size="small" :column="2">
 <a-descriptions-item v-for="f in basics" :key="f.label" :label="f.label" :span="f.value.length>25?2:1">{{f.value}}</a-descriptions-item>
 </a-descriptions></a-space>
 </div></a-modal>
 </a-card>`,
});
