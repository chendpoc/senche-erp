import { computed, defineComponent, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { ApiError, download, request, uploadAttachment } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page } from '../model.ts';
import { statusLabel } from '../model.ts';
import { formatSampleTime } from '../sample-format.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';

const entities = {
  categories: {
    title: '样品类别',
    permission: permissionCode.warehouseCategoryManage,
    fields: ['name', 'parentId', 'codePrefix', 'isFood'],
    columns: ['codePrefix', 'isFood'],
  },
  shelves: {
    title: '货架',
    permission: permissionCode.warehouseShelfManage,
    fields: ['code', 'name', 'area'],
    columns: ['warehouseId', 'area', 'stockCount'],
  },
  suppliers: {
    title: '供应商',
    permission: permissionCode.warehouseSupplierManage,
    fields: [
      'name',
      'creditCode',
      'organizationCode',
      'factoryAddress',
      'contactName',
      'capacity',
      'endorsement',
      'qualifications',
    ],
    columns: ['creditCode', 'organizationCode', 'contactName', 'riskStatus', 'reviewStatus'],
  },
} as const;
type Entity = keyof typeof entities;
type Row = Option & {
  stockCount?: number;
  qualifications?: string[];
  inboundForms?: string[];
  children?: Row[];
};
export function masterEntityFromPath(path: string): Entity {
  const value = path.split('/')[2];
  return Object.hasOwn(entities, value) ? (value as Entity) : 'categories';
}
export function categoryTree(rows: Row[]) {
  const index = new Map(rows.map((row) => [row.id, { ...row }]));
  const roots: Row[] = [];
  for (const row of index.values()) {
    const parent = row.parentId && index.get(row.parentId);
    if (parent) (parent.children ??= []).push(row);
    else roots.push(row);
  }
  return roots;
}
const labels: Record<string, string> = {
  name: '名称',
  parentId: '上级类别',
  codePrefix: '编码前缀',
  isFood: '食品属性',
  code: '货架号',
  warehouseId: '仓库',
  area: '区位',
  stockCount: '在库件数',
  enabled: '状态',
  creditCode: '统一社会信用代码',
  organizationCode: '组织机构代码',
  factoryAddress: '工厂地址',
  contactName: '联系人',
  capacity: '产能',
  endorsement: '背书',
  qualifications: '营业执照 / 工厂实拍',
  riskStatus: '风险状态',
  reviewStatus: '资质状态',
};
const states: Record<string, string> = {
  normal: '正常',
  risky: '有风险',
  blacklisted: '黑名单',
  pending: '待审核',
  approved: '审核通过',
  incomplete: '资质不全',
};
const options = (keys: string[]) => keys.map((value) => ({ value, label: states[value] }));
const risks = options(['normal', 'risky', 'blacklisted']);
const reviews = options(['pending', 'approved', 'incomplete']);
const decisions = options(['approved', 'risky', 'incomplete']);
const enabledOptions = [
  { value: 'true', label: '启用' },
  { value: 'false', label: '停用' },
];

export default defineComponent({
  components: { PageHeader, DataTable },
  setup() {
    const route = useRoute(),
      router = useRouter();
    const entity = computed(() => masterEntityFromPath(route.path));
    const config = computed(() => entities[entity.value]);
    const base = computed(() => 'master/' + entity.value);
    const guide = computed(() => String(route.name).endsWith('DetailGuide'));
    const id = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));
    const rows = ref<Row[]>([]),
      parents = ref<Option[]>([]),
      detail = ref<Row>(),
      editing = ref<Row>();
    const loading = ref(false),
      saving = ref(false),
      uploading = ref(false),
      visible = ref(false),
      reviewing = ref(false);
    const canEdit = computed(() => session.can(config.value.permission));
    const filters = ref<Record<string, string>>({});
    const form = ref<Record<string, unknown>>({}),
      files = ref<string[]>([]);
    const review = reactive({ conclusion: '', note: '' });
    const tableRows = computed(() =>
      entity.value === 'categories' ? categoryTree(rows.value) : rows.value,
    );
    const columns = computed(() => [
      {
        title: entity.value === 'shelves' ? '货架号' : config.value.title + '名称',
        key: 'name',
        width: 225,
        fixed: 'left' as const,
      },
      ...config.value.columns.map((key) => ({
        title: labels[key],
        key,
        width: key === 'creditCode' ? 200 : 150,
      })),
      { title: '状态', key: 'enabled', width: 90 },
      {
        title: '操作',
        key: 'actions',
        width: entity.value === 'suppliers' ? 265 : 210,
        fixed: 'right' as const,
      },
    ]);
    const sampleColumns = computed(() => [
      { title: '样品名', key: 'sample' },
      { title: '产品编码', key: 'code' },
      { title: '状态', key: 'status' },
      ...(entity.value === 'shelves' ? [{ title: '本架件数', key: 'units' }] : []),
    ]);
    function display(row: Row, key: string) {
      const value = row[key];
      if (key === 'isFood') return value ? '食品类' : '非食品类';
      if (key === 'reviewStatus' || key === 'riskStatus') return states[String(value)];
      if (key === 'parentId')
        return parents.value.find((item) => item.id === value)?.name || value || '顶级类别';
      return value ?? '—';
    }
    function open(rowId: string) {
      router.push('/' + base.value + '/' + encodeURIComponent(rowId));
    }
    let revision = 0;
    async function load() {
      const current = ++revision;
      loading.value = true;
      const path = base.value;
      try {
        if (id.value) {
          const data = await request<Row>(path + '/' + encodeURIComponent(id.value));
          if (current === revision) detail.value = data;
        } else {
          const all: Row[] = [];
          for (let page = 1; ; page++) {
            const result = await request<Page<Row>>(path, {
              params: { ...filters.value, page, pageSize: 200 },
            });
            if (current !== revision) return;
            all.push(...result.rows);
            if (!result.hasMore) break;
          }
          rows.value = all;
        }
        if (current === revision && entity.value === 'categories') {
          const result = await request<Page<Option>>(path + '/lookup');
          if (current === revision) parents.value = result.rows;
        }
      } catch (error) {
        if (current === revision) {
          rows.value = [];
          detail.value = undefined;
          message.error(error instanceof Error ? error.message : '主数据加载失败');
        }
      } finally {
        if (current === revision) loading.value = false;
      }
    }
    watch(
      () => route.path,
      () => {
        visible.value = reviewing.value = false;
        detail.value = undefined;
        rows.value = [];
        filters.value = {};
        load();
      },
      { immediate: true },
    );
    const submitted = ref(false);
    function edit(row?: Row) {
      submitted.value = false;
      editing.value = row;
      files.value = [...(row?.qualifications ?? [])];
      form.value = Object.fromEntries(
        config.value.fields.map((key) => [
          key,
          row?.[key] ?? (key === 'isFood' ? false : undefined),
        ]),
      );
      visible.value = true;
    }
    async function upload(file: File) {
      if (uploading.value || files.value.length >= 20) return false;
      const list = files.value;
      uploading.value = true;
      try {
        list.push(await uploadAttachment(file));
      } catch (error) {
        message.error(error instanceof Error ? error.message : '上传失败');
      } finally {
        uploading.value = false;
      }
      return false;
    }
    async function preview(key: string) {
      try {
        await download('attachments/download', { key: key }, '附件');
      } catch (error) {
        message.error(error instanceof Error ? error.message : '文件读取失败');
      }
    }
    async function write(row: Row | undefined, body: Record<string, unknown>, suffix = '') {
      if (saving.value || uploading.value) return;
      saving.value = true;
      try {
        await request(base.value + (row ? '/' + encodeURIComponent(row.id) : '') + suffix, {
          method: row && !suffix ? 'PATCH' : 'POST',
          body: { ...body, version: row?.version },
        });
        visible.value = reviewing.value = false;
        message.success('已保存');
        await load();
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          if (error.code === 'ALREADY_EXISTS') return message.warning('代码重复，请核对已有档案');
          visible.value = reviewing.value = false;
          message.warning('记录已变更，已重新加载，请核对后再提交');
          await load();
        } else message.error(error instanceof Error ? error.message : '保存失败');
      } finally {
        saving.value = false;
      }
    }
    const errors = computed(() => {
      const result: Record<string, string> = {};
      if (!submitted.value) return result;
      const { name, code, codePrefix } = form.value;
      if (!String(name ?? '').trim()) result.name = '请填写名称';
      if (entity.value === 'categories' && !/^[A-Z0-9]{1,16}$/.test(String(codePrefix ?? '')))
        result.codePrefix = '编码前缀须为 1–16 位大写字母或数字';
      if (entity.value === 'shelves' && !code) result.code = '请填写货架号';
      return result;
    });
    const parentCategory = computed(() => {
      const parentId = form.value.parentId;
      return typeof parentId === 'string' && parentId
        ? rows.value.find((row) => row.id === parentId)
        : undefined;
    });
    function changeParent(value: unknown) {
      form.value.parentId = value ?? undefined;
      if (value) {
        const parent = rows.value.find((row) => row.id === value);
        if (parent) form.value.isFood = Boolean(parent.isFood);
      }
    }
    function save() {
      submitted.value = true;
      if (Object.keys(errors.value).length) {
        void nextTick(() =>
          document
            .querySelector<HTMLInputElement>('.master-editor .ant-form-item-has-error input')
            ?.focus(),
        );
        return;
      }
      const body = { ...form.value };
      if (entity.value === 'categories') {
        body.parentId ??= null;
        if (parentCategory.value) body.isFood = Boolean(parentCategory.value.isFood);
      }
      if (entity.value === 'suppliers') {
        if (body.creditCode === '') body.creditCode = null;
        body.qualifications = files.value;
      }
      return write(editing.value, body);
    }
    function toggle(row: Row) {
      Modal.confirm({
        title: (row.enabled ? '停用' : '启用') + config.value.title + '？',
        content: row.name,
        onOk: () => write(row, { enabled: !row.enabled }),
      });
    }
    const reviewSubmitted = ref(false);
    const noteMissing = computed(
      () => reviewSubmitted.value && review.conclusion !== 'approved' && !review.note.trim(),
    );
    function startReview(row: Row) {
      reviewSubmitted.value = false;
      editing.value = row;
      Object.assign(review, { conclusion: '', note: '' });
      reviewing.value = true;
    }
    function submitReview() {
      reviewSubmitted.value = true;
      if (!review.conclusion || noteMissing.value) return;
      return write(editing.value, { ...review }, '/review');
    }
    return {
      entity,
      errors,
      noteMissing,
      config,
      guide,
      id,
      base,
      rows,
      parents,
      detail,
      editing,
      loading,
      saving,
      uploading,
      visible,
      reviewing,
      canEdit,
      filters,
      form,
      parentCategory,
      changeParent,
      files,
      review,
      tableRows,
      columns,
      sampleColumns,
      labels,
      states,
      risks,
      reviews,
      decisions,
      enabledOptions,
      display,
      open,
      load,
      edit,
      upload,
      preview,
      save,
      toggle,
      startReview,
      submitReview,
      formatSampleTime,
      statusLabel,
    };
  },
  template: `
  <div class="page-stack">
    <page-header kicker="MASTER DATA" :title="guide?'选择'+config.title:id?config.title+'详情':config.title+'列表'" :description="detail?.name||''">
      <a-button v-if="id||guide" @click="$router.push('/'+base)">返回列表</a-button>
      <a-button v-if="!id&&!guide&&canEdit" type="primary" @click="edit()">+ 新增{{config.title}}</a-button>
      <a-button v-if="detail&&canEdit" @click="edit(detail)">编辑</a-button>
      <a-button v-if="detail&&entity==='suppliers'&&canEdit" type="primary" @click="startReview(detail)">审核</a-button>
      <a-button @click="load" :loading="loading">刷新</a-button>
    </page-header>
    <a-card v-if="guide" :bordered="false">
      <a-select style="width:100%;max-width:480px" show-search option-filter-prop="label" :loading="loading" :placeholder="'搜索并选择'+config.title"
        :options="rows.map(row=>({value:row.id,label:[row.code,row.name,row.creditCode||row.organizationCode].filter(Boolean).join(' · ')}))" @change="open" />
    </a-card>
    <template v-else-if="!id">
      <a-card class="filter-card" :bordered="false">
        <a-form layout="inline" @submit.prevent="load">
          <a-form-item label="关键字"><a-input allow-clear v-model:value="filters.search" :placeholder="entity==='shelves'?'货架号 / 名称':'名称'" /></a-form-item>
          <template v-if="entity==='suppliers'">
            <a-form-item label="代码"><a-input allow-clear v-model:value="filters.creditCode" placeholder="信用代码 / 组织机构代码" /></a-form-item>
            <a-form-item label="风险"><a-select v-model:value="filters.riskStatus" allow-clear :options="risks" placeholder="全部" /></a-form-item>
            <a-form-item label="资质"><a-select v-model:value="filters.reviewStatus" allow-clear :options="reviews" placeholder="全部" /></a-form-item>
          </template>
          <template v-if="entity==='shelves'">
            <a-form-item label="仓库"><a-input allow-clear v-model:value="filters.warehouseId" placeholder="仓库 ID" /></a-form-item>
            <a-form-item label="区位"><a-input allow-clear v-model:value="filters.area" /></a-form-item>
          </template>
          <a-form-item label="状态"><a-select v-model:value="filters.enabled" allow-clear :options="enabledOptions" placeholder="全部" /></a-form-item>
          <a-form-item class="filter-actions"><a-space><a-button html-type="submit" type="primary">查询</a-button><a-button html-type="button" @click="filters={};load()">重置</a-button></a-space></a-form-item>
        </a-form>
      </a-card>
      <data-table :title="config.title+'列表'" :description="rows.length+' 条记录'" :columns="columns" :rows="tableRows" :loading="loading" :pagination="{pageSize:30}" :scroll="{x:entity==='suppliers'?1350:1020}">
        <template #bodyCell="{column,record}">
          <template v-if="column.key==='name'"><a-button type="link" @click="open(record.id)">{{entity==='shelves'?record.code:record.name}}</a-button><span v-if="entity==='shelves'">{{record.name}}</span></template>
          <a-tag v-else-if="column.key==='enabled'" :color="record.enabled?'green':'default'">{{record.enabled?'启用':'停用'}}</a-tag>
          <a-tag v-else-if="column.key==='isFood'" :color="record.isFood?'gold':'default'">{{record.isFood?'食品类':'非食品类'}}</a-tag>
          <a-tag v-else-if="column.key==='riskStatus'" :color="record.riskStatus==='normal'?'green':'red'">{{display(record,column.key)}}</a-tag>
          <div v-else-if="column.key==='actions'" class="table-actions">
            <a-button type="link" @click="open(record.id)">查看</a-button>
            <template v-if="canEdit">
              <a-button v-if="entity==='suppliers'" type="link" @click="startReview(record)">审核</a-button>
              <a-button type="link" @click="edit(record)">编辑</a-button>
              <a-button type="link" :danger="record.enabled" :disabled="record.enabled&&record.stockCount>0" @click="toggle(record)">{{record.enabled?'停用':'启用'}}</a-button>
            </template>
          </div>
          <template v-else>{{display(record,column.key)}}</template>
        </template>
      </data-table>
    </template>
    <template v-else-if="detail">
      <a-card :bordered="false">
        <a-descriptions bordered :column="2" size="small" :title="config.title+'档案'">
          <a-descriptions-item v-for="key in config.fields.filter(key=>key!=='qualifications')" :key="key" :label="labels[key]">{{display(detail,key)}}</a-descriptions-item>
          <a-descriptions-item v-if="entity==='categories'" label="报价流程">{{detail.isFood?'食品 BOM 报价与核价':'非食品 BOM 报价与核价'}}</a-descriptions-item>
          <a-descriptions-item label="状态"><a-tag :color="detail.enabled?'green':'default'">{{detail.enabled?'启用':'停用'}}</a-tag></a-descriptions-item>
          <a-descriptions-item label="更新时间">{{formatSampleTime(detail.updatedAt)}}</a-descriptions-item>
          <template v-if="entity==='shelves'">
            <a-descriptions-item label="仓库">{{detail.warehouseId}}</a-descriptions-item>
            <a-descriptions-item label="货位二维码"><a-qrcode :value="'senche://shelf/'+detail.id" :size="148" /></a-descriptions-item>
          </template>
          <template v-if="entity==='suppliers'">
            <a-descriptions-item label="风险状态">{{states[detail.riskStatus]}}</a-descriptions-item>
            <a-descriptions-item label="资质状态">{{states[detail.reviewStatus]}}</a-descriptions-item>
            <a-descriptions-item label="资质附件" :span="2"><span v-if="!detail.qualifications?.length">暂无附件</span>
              <a-button type="link" v-for="(key,i) in detail.qualifications" :key="key" @click="preview(key)">下载附件 {{i+1}}</a-button></a-descriptions-item>
          </template>
        </a-descriptions>
      </a-card>
      <a-card v-if="detail.reviews" title="资质与风险审核" :bordered="false">
        <a-empty v-if="!detail.reviews.length" description="暂无审核记录" />
        <a-timeline v-else><a-timeline-item v-for="item in detail.reviews" :key="item.id">
          <strong>{{states[item.conclusion]}}</strong> · {{item.reviewerName||item.reviewerId}} · {{formatSampleTime(item.createdAt)}}<p>{{item.note}}</p>
        </a-timeline-item></a-timeline>
      </a-card>
      <a-card v-if="detail.stats" title="当前类别 · 授权范围" :bordered="false"><a-space size="large">
        <a-statistic title="样品档案" :value="detail.stats.sampleCount" suffix="条" />
        <a-statistic title="当前在库" :value="detail.stats.unitCount" suffix="件" />
      </a-space></a-card>
      <data-table v-if="detail.samples" :title="entity==='shelves'?'本架在库样品':'关联样品'" :description="(detail.sampleCount??detail.samples.length)+' 条授权档案'+(entity==='shelves'?' · '+detail.samples.reduce((n,row)=>n+row.units,0)+' 件':'')" :columns="sampleColumns" :rows="detail.samples" :pagination="{pageSize:20}">
        <template #bodyCell="{column,record}">
          <a-button v-if="column.key==='sample'" type="link" @click="$router.push({name:'SampleDetail',params:{id:record.id}})">{{record.name}}</a-button>
          <template v-else-if="column.key==='code'">{{record.productCode||record.code}}</template>
          <template v-else-if="column.key==='status'">{{statusLabel[record.status]||record.status}}</template>
          <template v-else>{{record.units}}</template>
        </template>
      </data-table>
      <a-alert v-else-if="entity==='shelves'" type="info" message="没有查看本架样品的权限" />
    </template>
    <a-spin v-else-if="loading" />
    <a-empty v-else description="记录不存在或没有查看权限" />
    <a-modal class="master-editor compact-editor" centered v-model:open="visible" :title="(editing?'编辑':'新增')+config.title" :confirm-loading="saving" :ok-button-props="{disabled:uploading}" :width="entity==='suppliers'?760:520" @ok="save">
      <a-form v-if="entity==='categories'" layout="vertical">
        <a-form-item label="类别名称" required :help="errors.name" :validate-status="errors.name ? 'error' : undefined">
          <a-input v-model:value="form.name" placeholder="如：休闲零食" :maxlength="60" />
        </a-form-item>
        <a-form-item label="上级类别">
          <a-select show-search option-filter-prop="label" allow-clear :value="form.parentId" placeholder="不选则作为顶级类别" :options="parents.filter(item=>item.id!==editing?.id).map(item=>({value:item.id,label:item.name}))" @change="changeParent" />
        </a-form-item>
        <a-form-item label="编码前缀" required :help="errors.codePrefix || '用于生成该类别的产品编码，1–16 位大写字母或数字'" :validate-status="errors.codePrefix ? 'error' : undefined">
          <a-input v-model:value="form.codePrefix" placeholder="如 SNACK" :maxlength="16" />
        </a-form-item>
        <a-form-item
          v-if="parentCategory"
          label="食品属性"
          :help="'跟随上级类别，该类别的样品将进入' + (parentCategory.isFood ? '食品' : '非食品') + ' BOM 报价与核价流程'"
        >
          <a-tag :color="parentCategory.isFood ? 'gold' : 'default'">{{parentCategory.isFood ? '食品类' : '非食品类'}}</a-tag>
        </a-form-item>
        <a-form-item v-else label="食品属性" :help="form.isFood ? '该类别的样品将进入食品 BOM 报价与核价流程' : '该类别的样品将进入非食品 BOM 报价与核价流程'">
          <a-radio-group v-model:value="form.isFood">
            <a-radio :value="true">食品类</a-radio>
            <a-radio :value="false">非食品类</a-radio>
          </a-radio-group>
        </a-form-item>
      </a-form>
      <a-form v-else layout="vertical" :class="{'form-grid':entity==='suppliers'}">
        <a-form-item v-for="field in config.fields" :key="field" :label="labels[field]" :help="errors[field]" :validate-status="errors[field] ? 'error' : undefined" :required="['name','code','codePrefix'].includes(field)">
          <a-select v-if="field==='parentId'" show-search option-filter-prop="label" allow-clear v-model:value="form.parentId" placeholder="顶级类别" :options="parents.filter(item=>item.id!==editing?.id).map(item=>({value:item.id,label:item.name}))" />
          <template v-else-if="field==='qualifications'">
            <a-upload :show-upload-list="false" :before-upload="upload" accept="image/jpeg,image/png,image/webp,application/pdf"><a-button :loading="uploading" :disabled="files.length>=20">上传资质 {{files.length}} / 20</a-button></a-upload>
            <div v-for="(key,i) in files" :key="key"><a-button type="link" @click="preview(key)">附件 {{i+1}}</a-button><a-button type="link" danger @click="files.splice(i,1)">移除</a-button></div>
          </template>
          <a-textarea v-else-if="field==='capacity'||field==='endorsement'" v-model:value="form[field]" :maxlength="500" :rows="2" />
          <a-input v-else v-model:value="form[field]" :placeholder="field==='codePrefix'?'大写字母或数字，如 FOOD':''" />
        </a-form-item>
      </a-form>
    </a-modal>
    <a-modal v-model:open="reviewing" title="资质与风险审核" :confirm-loading="saving" :ok-button-props="{disabled:!review.conclusion || (review.conclusion!=='approved' && !review.note.trim())}" @ok="submitReview">
      <p>{{editing?.name}}</p>
      <a-form layout="vertical">
        <a-form-item label="审核结论"><a-radio-group v-model:value="review.conclusion" :options="decisions" /></a-form-item>
        <a-form-item label="说明" :help="noteMissing ? '请填写审核说明' : undefined" :validate-status="noteMissing ? 'error' : undefined" :required="review.conclusion!=='approved'"><a-textarea v-model:value="review.note" :maxlength="500" show-count /></a-form-item>
      </a-form>
    </a-modal>
  </div>`,
});
