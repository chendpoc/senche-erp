import product from './sample-detail-product-template.ts';
import stock from './sample-detail-stock-template.ts';
import batches from './sample-detail-batches-template.ts';

export default `
    <div class="page-stack">
      <template v-if="!sampleId">
        <page-header kicker="SAMPLE DETAIL" title="选择样品" />
        <a-card :bordered="false" class="sample-picker-card">
          <a-form layout="vertical" aria-label="选择样品">
            <a-form-item label="样品" required>
              <a-select v-model:value="selected" :loading="choosing" show-search option-filter-prop="label"
                :options="samples.map(row => ({ value: row.id, label: row.name + ' / ' + (row.productCode || row.code) }))"
                placeholder="输入样品名或产品编码" not-found-content="没有匹配的授权样品" @change="open" />
            </a-form-item>
          </a-form>
        </a-card>
      </template>
      <template v-else>
        <page-header kicker="SAMPLE DETAIL" :title="sample?.name || '样品详情'" :description="record?(sample?.productCode || record.code):sample ? (sample.productCode || sample.code) + ' · ' + (sampleListStage(sample) || statusLabel[displaySampleStatus(sample)] || '') : ''">
          <sample-export v-if="record && sample && !sample.archivedAt && !workspace?.blind && !denied && can(permissionCode.sampleExportXlsx)" :key="record.id" :sample-id="record.id" :disabled="!!busy || loading || !!workspaceError"/>
          <a-popover v-if="sample && !denied" trigger="click" title="样品二维码">
            <template #content><a-qrcode :value="sample.qrCode || sample.productCode || sample.code" :size="192" /></template>
            <a-button>样品二维码</a-button>
          </a-popover>
          <a-button v-if="record && sample && !workspace?.blind && can(permissionCode.sampleRecordDelete)" :danger="!sample.archivedAt" :disabled="!!busy" @click="transition(sample.archivedAt?'restart':'archive')">{{sample.archivedAt?'重新启用':'归档'}}</a-button>
          <a-button @click="backToList">返回列表</a-button>
          <a-button v-if="!denied" @click="retryDraft ? refreshDraft() : initialLoad()" :loading="loading || workflowLoading">刷新</a-button>
        </page-header>
        <a-result v-if="denied && !loading" status="403" title="无权限查看此样品" sub-title="样品不存在，或当前账号没有该样品的数据权限。">
          <template #extra><a-button type="primary" @click="$router.push('/samples/detail')">重新选择样品</a-button></template>
        </a-result>
        <a-alert v-if="workspaceError" type="error" show-icon :message="workspaceError">
          <template #action><a-button size="small" @click="initialLoad">重试</a-button></template>
        </a-alert>
        <a-spin v-if="!workspace && loading" class="detail-loading" />
        <template v-if="workspace && sample">

          <dossier-detail v-if="record" :refreshing="loading || !!busy || !!workspaceError" :record="record" :categories="categories" :reload="reloadRecord">
            <template #summary><a-space wrap><a-tag v-for="row in sample.stockByShelf" :key="row.shelfId">{{shelfName(row.shelfId)}} · {{row.quantity}} 件</a-tag></a-space></template>
          </dossier-detail>
          <a-card v-else :bordered="false" size="small" class="sample-detail-summary">
            <a-descriptions :column="4" size="small" layout="vertical">
              <a-descriptions-item v-if="!workspace.blind" label="供应商">{{sample.supplier || '—'}}</a-descriptions-item>
              <a-descriptions-item v-if="!workspace.blind" label="负责人">{{sample.ownerName || '—'}}</a-descriptions-item>
              <a-descriptions-item label="实收 / 在库">{{sample.actualReceivedQuantity ?? '—'}} / {{sample.currentStockQuantity ?? sample.stockByShelf?.reduce((sum,row)=>sum+row.quantity,0) ?? '—'}} 件</a-descriptions-item>
              <a-descriptions-item v-if="workflow?.highlights" label="供应商风险"><a-tag :color="workflow.highlights.risk==='no'?'red':'default'">{{workflow.highlights.risk==='no'?'有风险':workflow.highlights.risk==='yes'?'无风险':'待填写'}}</a-tag></a-descriptions-item>
              <a-descriptions-item v-if="workflow?.highlights" label="供应商资质">{{workflow.highlights.credentials==='yes'?'齐全':workflow.highlights.credentials==='no'?'不齐全':'待填写'}}</a-descriptions-item>
              <a-descriptions-item v-if="workflow?.highlights" label="报价">{{workflow.highlights.quote ?? sample.material?.referencePrice ?? '—'}} · {{workflow.highlights.bom?'BOM 已上传':'BOM 未上传'}}</a-descriptions-item>
              <a-descriptions-item label="当前待办"><a-space wrap>
                <a-button v-for="tab in dataTabs.filter(t=>t.pending && (t.key!=='schedule' || t.nodes.some(n=>n.actionable && n.key.startsWith('node_'))))" :key="tab.key" type="link" size="small" @click="view=tab.key">{{tab.title}}</a-button>
                <a-button v-if="checklist.some(row=>!row.done)" type="link" size="small" @click="view='basic'">入库前缺项</a-button>
                <span v-if="!dataTabs.some(t=>t.pending) && !checklist.some(row=>!row.done)">暂无待办</span>
              </a-space></a-descriptions-item>
            </a-descriptions>
          </a-card>
          <a-card v-if="workflow?.allowedActions.length && !workflow.nodeKey.startsWith('info_') && ['N3_SAMPLE_AUDIT','N4_PRE_PRICING','N4_CONFIRM_MEETING','N5_PRODUCT_MEETING','END_KEEP','N8_CEO_APPROVE'].includes(workflow.nodeKey)" class="information-group" size="small" :bordered="false">
            <div class="panel-title"><h3>{{workflow.nodeKey==='N4_PRE_PRICING'?'BOM 审核':workflow.nodeKey==='END_KEEP'?'已留样':workflow.title}}</h3>
            <a-button v-if="workflow.manageRecords && ['N3_SAMPLE_AUDIT','N4_PRE_PRICING'].includes(workflow.nodeKey)" type="link" @click="goToRecord">{{workflow.nodeKey==='N3_SAMPLE_AUDIT'?'查看工厂资料':'查看 BOM'}}</a-button></div>
            <sample-workflow-form hide-title :sample-id="sampleId" :workflow="workflow" :decision-only="workflow.manageRecords" :categories="categories" :shelves="shelves" :suppliers="suppliers" :users="workflowUsers" :busy="!!busy || workflowLoading" @run="runWorkflow" @open="downloadAttachment" />
          </a-card>
          <div :class="record?'':'sample-detail-grid information-detail'">
            <a-card v-if="!record" :bordered="false" class="timeline-card">
              <div class="panel-title"><div><h3>操作记录</h3></div></div>
              <div class="timeline-scroll" tabindex="0" role="region" aria-label="操作记录" :key="timelinePage"><sample-timeline :events="workspace.timeline.slice((timelinePage-1)*30,timelinePage*30)" /></div>
              <a-pagination v-if="workspace.timeline.length>30" simple v-model:current="timelinePage" :page-size="30" :total="workspace.timeline.length" />
            </a-card>
            <div class="sample-detail-main">
              <a-card :bordered="false" class="work-card" id="inventory">
              <a-alert v-if="workflowError" type="warning" show-icon :message="workflowError">
                <template #action><a-button size="small" @click="initialLoad">重试</a-button></template>
              </a-alert>
              <a-tabs v-model:activeKey="view" @change="closeWorkflow" :tab-bar-gutter="16">
                <a-tab-pane v-for="tab in (record?[{key:'basic',title:'收样与库存',nodes:[],pending:0}]:dataTabs)" :key="tab.key">
                  <template #tab>{{tab.title}}<a-badge v-if="tab.pending" :count="tab.pending" size="small" class="information-tab-badge"/></template>
                  <template v-if="view===tab.key">${product}
                    <template v-if="tab.key==='basic'">${stock}${batches}
                    </template>
                    <section v-if="tab.key==='pricing' && !workspace.blind && sample.material?.referencePrice != null" class="information-group">
                      <div class="panel-title"><h3>样品报价</h3></div>
                      <a-descriptions bordered :column="2" size="small">
                        <a-descriptions-item label="参考价格">{{sample.material.referencePrice}}</a-descriptions-item>
                      </a-descriptions>
                    </section>
                    <section id="editable-record" class="information-group" v-if="recordView && !workflowEdit">
                      <div class="panel-title"><h3>{{!record && tab.key==='basic'?'其他信息':tab.title}}</h3></div>
                      <sample-workflow-form :key="tab.key" hide-title :sample-id="sampleId" :workflow="recordView"
                        :categories="categories" :shelves="shelves" :suppliers="suppliers" :users="workflowUsers"
                        :busy="!!busy || workflowLoading" @run="runWorkflow({...$event,nodeKey:recordView.nodeKey})" @open="downloadAttachment" />
                    </section>
                    <section v-if="view===tab.key && workflowEdit && inlineWorkflow" class="information-group">
                      <div class="panel-title"><h3>{{inlineWorkflow.title}}</h3><a-button type="link" :disabled="!!busy" @click="closeWorkflow">收起</a-button></div>
            <a-alert v-if="retryDraft" type="warning" show-icon message="未能读取最新内容，填写内容已保留">
              <template #action><a-button size="small" :loading="workflowLoading" @click="refreshDraft">重新核对</a-button></template>
            </a-alert>
            <sample-workflow-form v-if="workflowEdit && inlineWorkflow" :sample-id="sampleId" :workflow="inlineWorkflow" hide-title
              v-show="!retryDraft" :categories="categories" :shelves="shelves" :suppliers="suppliers" :users="workflowUsers"
              :busy="!!busy || workflowLoading" :recover-draft="recoverDraft" @conflict="refreshDraft"
              @revoked="clearRevokedWorkflow" @run="runWorkflow" @open="downloadAttachment" />
                    </section>
                    <a-list v-else-if="(!recordView && tab.nodes.length) || boundForTab(tab.key).length || tab.nodes.some(n=>n.actionable && !['N3_SAMPLE_AUDIT','N4_PRE_PRICING','N4_CONFIRM_MEETING','N5_PRODUCT_MEETING','END_KEEP','N8_CEO_APPROVE'].includes(n.key))" class="information-list" :data-source="tab.nodes" size="small">
                      <template #renderItem="{item:node}">
                        <a-list-item>
                          <sample-stage-overview v-show="!record" v-if="node.overview" :overview="node.overview" :field-tab="tab.key" :group-title="tab.key==='schedule' && tab.nodes.length>1 ? node.title : undefined" compact :busy="!!busy || loading || workflowLoading"
                            @handle="handleStage" @refresh="initialLoad"/>
                          <div v-else class="panel-title"><h3>{{node.title}}</h3><a-button type="link" :disabled="!!busy || workflowLoading" @click="handleStage(node.key)">{{node.actionable?'填写':'查看'}}</a-button></div>
                        </a-list-item>
                      </template>
                      <template #footer v-if="boundForTab(tab.key).length">
                        <a-list size="small" :data-source="boundForTab(tab.key)">
                          <template #renderItem="{item:b}"><a-list-item><a-space>{{b.title}}<a-tag>{{b.history?.length?'已提交':b.formRevision?'已暂存':'待填写'}}</a-tag></a-space><template #actions><a-button type="link" :disabled="!!busy || workflowLoading" @click="openBound(b)">{{b.allowedActions.length?'填写':'查看'}}</a-button></template></a-list-item></template>
                        </a-list>
                      </template>
                    </a-list>
                    <a-empty v-else-if="!recordView && tab.key!=='basic' && !workflowLoading" description="暂无可查看资料" />
                    <a-spin v-if="workflowLoading" size="small" />
                  </template>
                </a-tab-pane>
              </a-tabs>
              </a-card>
            </div>
          </div>

        </template>
        <a-modal :open="!!attachmentPreview" :title="attachmentPreview?.name" :footer="null" :width="800" @cancel="closeAttachmentPreview">
          <img v-if="attachmentPreview" :src="attachmentPreview.url" :alt="attachmentPreview.name" style="display:block;max-width:100%;max-height:70vh;margin:auto;object-fit:contain" />
        </a-modal>
        <sample-editor v-if="editing && sample" :key="editorKey" :sample="sample" :shelves="shelves" :categories="categories" :suppliers="suppliers"
          @saved="saved" @close="editing = false" />
      </template>
    </div>`;
