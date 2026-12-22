import { defineComponent, ref, reactive, nextTick, onMounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { message } from 'ant-design-vue';
import { dossier, write, type List, type Summary } from '../dossier.ts';

export default defineComponent({
  emits: ['mode'],
  setup(_, { emit }) {
    const route = useRoute(),
      router = useRouter(),
      result = ref<List>(),
      busy = ref(false),
      error = ref(''),
      selected = ref<string[]>([]),
      slide = ref(-1);
    const filter = reactive({
      q: '',
      roster: String(route.query.roster || ''),
      page: 1,
      missing: '',
      stock: '',
      received: '',
      expiry: '',
      decisions: { qa: '', bid: '', decision: '' },
    });
    const current = computed(() => result.value?.rows[slide.value]);
    let seq = 0;
    async function load(reset = false) {
      if (reset) filter.page = 1;
      const id = ++seq;
      busy.value = true;
      try {
        const data = await dossier<List>('_', 'list', filter);
        if (seq !== id) return;
        error.value = '';
        result.value = data;
        selected.value = [];
        emit('mode', data.enabled);
      } catch (e) {
        if (seq !== id) return;
        error.value = e instanceof Error ? e.message : '加载失败';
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
      await load();
      await nextTick();
      if (history.state?.dossierFilter) {
        const container = document.querySelector('.tabs-view-content') || window;
        container.scrollTo(0, history.state.positionY || 0);
      }
    });
    return {
      filter,
      result,
      busy,
      selected,
      load,
      error,
      batch,
      open,
      current,
      slide,
      choices: { qa: '资质审核', bid: '报价审核', decision: '产品会' },
      extra: { missing: '资料待补充', stock: '有库存', received: '已实收' },
    };
  },
  template: `
 <a-alert v-if="error" type="error" :message="error"><template #action><a-button @click="load()">重试</a-button></template></a-alert>
 <a-card v-if="result?.enabled" :title="filter.roster?'上会名单':'样品列表'">
 <template #extra><slot/></template>
 <a-space wrap style="margin-bottom:16px" v-if="result.admin">
 <a-radio-group v-model:value="filter.roster" @change="load(true)">
 <a-radio-button value="">全部样品</a-radio-button><a-radio-button value="all">上会名单 {{result.listed}}</a-radio-button>
 <a-radio-button value="false">待评审 {{result.listed-result.finished}}</a-radio-button><a-radio-button value="true">已评审 {{result.finished}}</a-radio-button></a-radio-group>
 <a-button :disabled="busy||!selected.length" @click="batch(filter.roster?'remove':'add')">{{filter.roster?'移出名单':'加入上会名单'}}</a-button>
 <template v-if="filter.roster"><a-button :disabled="!result.rows.length" @click="slide=0">开始展示</a-button>
 <a-popconfirm title="清空全部上会名单？历史结论会保留。" @confirm="batch('clear')"><a-button danger>清空名单</a-button></a-popconfirm></template></a-space>
 <a-space wrap><a-input v-model:value="filter.q" placeholder="样品名 / 编码" allow-clear @pressEnter="load(true)"/>
 <template v-if="result.admin"><a-select v-for="(title,k) in choices" v-model:value="filter.decisions[k]" style="width:122px" @change="load(true)">
 <a-select-option value="">{{title}}</a-select-option><a-select-option value="pending">{{k==='decision'?'未评审':'待审核'}}</a-select-option>
 <a-select-option v-for="v in k==='decision'?['定品','留样','淘汰']:['通过','不通过']" :value="v">{{v}}</a-select-option></a-select></template>
 <a-select v-for="(title,k) in extra" v-model:value="filter[k]" style="width:145px" @change="load(true)"><a-select-option value="">{{title}}</a-select-option><a-select-option v-for="v in ['true','false']" :value="v">{{title}} · {{v==='true'?'是':'否'}}</a-select-option></a-select>
 <a-select v-model:value="filter.expiry" style="width:130px" @change="load(true)"><a-select-option v-for="(t,v) in {'':'保质期',soon:'30 天内到期',expired:'已过期',ok:'正常'}" :value="v">{{t}}</a-select-option></a-select>
 <a-button type="primary" @click="load(true)">查询</a-button></a-space>
 <a-list :data-source="result.rows" :loading="busy"><template #renderItem="{item}"><a-list-item>
 <a-space><a-checkbox v-if="result.admin" :checked="selected.includes(item.id)" @change="e=>selected=e.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id)"/>
 <a-button type="link" @click="open(item)">{{item.name}}</a-button>{{item.code}}　{{item.owner}}　实收 {{item.received}} / 在库 {{item.stock}}
 <a-tag :color="item.missing.length?'orange':'green'">{{item.missing.length?'待补充 '+item.missing.length+' 项':'已完善'}}</a-tag></a-space>
 <a-space wrap><template v-if="result.admin">资质 {{item.decisions.qa||'待审核'}}　报价 {{item.decisions.bid||'待审核'}}<a-tag>{{item.decisions.decision||'未评审'}}</a-tag><a-tag v-if="item.round" color="blue">{{item.done?'已评审':'待评审'}}</a-tag></template>
 <a-button @click="open(item)">详情</a-button></a-space></a-list-item></template></a-list>
 <a-pagination v-model:current="filter.page" :page-size="30" :total="result.total" :show-size-changer="false" @change="load()"/>
 <a-modal :open="!!current" :footer="null" @cancel="slide=-1"><div v-if="current" style="text-align:center"><h2>{{current.name}}</h2><p>{{current.code}}</p><a-space><a-button :disabled="slide===0" @click="slide--">上一件</a-button><a-button :disabled="slide===result.rows.length-1" @click="slide++">下一件</a-button></a-space></div></a-modal>
 </a-card>`,
});
