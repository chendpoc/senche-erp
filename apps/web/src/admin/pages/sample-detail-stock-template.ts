export default `
                      <section class="information-group">
                        <div class="panel-title"><h3>收样及库存</h3></div>
                        <a-descriptions bordered :column="2" size="small">
                          <a-descriptions-item label="提报方式">{{sample.deliveryMode==='courier'?'快递寄样':'现场提报'}}</a-descriptions-item>
                          <a-descriptions-item label="快递单号">{{sample.trackingNumber || '—'}}</a-descriptions-item>
                  <a-descriptions-item :label="sample.shortClose?'申报 / 实收 / 剩余差额':'申报 / 实收 / 待收'">{{ sample.expectedQuantity ?? '—' }} / {{ sample.actualReceivedQuantity ?? '—' }} / {{ sample.remainingQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="待入库 / 隔离">{{ sample.pendingInboundQuantity ?? '—' }} / {{ sample.quarantinedQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="累计入库 / 当前在库">{{ sample.stockedQuantity ?? '—' }} / {{ sample.currentStockQuantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="当前货位"><a-tag v-for="row in sample.stockByShelf" :key="row.shelfId">{{ shelfName(row.shelfId) }} · {{row.quantity}} 件</a-tag><a-tag v-if="unplacedCount" color="orange">未分配货位 · {{unplacedCount}} 件</a-tag><span v-else-if="!sample.stockByShelf?.length">—</span></a-descriptions-item>
                  <a-descriptions-item v-if="sample.shortClose" label="短收结案" :span="2">{{formatSampleTime(sample.shortClose.closedAt)}} · 历史差额 {{sample.shortClose.gap}} 件 · {{sample.shortClose.reason}}</a-descriptions-item>
                        </a-descriptions>
                      </section>
          <a-card v-if="!record && checklist.length" :bordered="false" size="small" title="入库前资料">
            <template #extra><a-tag color="blue">{{sample.intake.label}}</a-tag></template>
            <a-list size="small" :data-source="checklist">
              <template #renderItem="{item}">
                <a-list-item>
                  <a-space wrap><strong>{{item.title}}</strong><a-tag :color="item.done ? 'green' : 'orange'">{{item.status}}</a-tag></a-space>
                  <template #actions v-if="item.action"><a-button type="link" size="small" :disabled="!!busy || loading || workflowLoading" @click="intakeAction(item)">{{item.button}}</a-button>
                  <a-button v-if="item.action==='confirm' && sample.intake?.receive" type="link" size="small" :disabled="!!busy || loading || workflowLoading" @click="intakeAction({...item,action:'inspect'})">记录质检</a-button></template>
                </a-list-item>
              </template>
            </a-list>
          </a-card>
          <a-card v-if="inspection" size="small" :title="'质检记录 · '+inspection.id.slice(-8)">
            <a-form layout="vertical">
              <a-alert v-if="inspectionBlocker" type="info" :message="inspectionBlocker" />
              <a-form-item label="质检结果" required><a-radio-group v-model:value="outcome">
                <a-radio value="passed">合格</a-radio><a-radio value="failed">不合格</a-radio>
                <a-radio v-if="inspection?.inspections?.at(-1)?.outcome==='failed'" value="closed">关单</a-radio>
              </a-radio-group></a-form-item>
              <a-form-item v-if="outcome && outcome!=='passed'" label="原因" required><a-textarea v-model:value="reason" :maxlength="500"/></a-form-item>
                <batch-fields :fields="outcome==='closed'?[]:inspectionForm?.fields" :values="inspectionFields.formValues" :files="inspectionFields.evidenceFiles" :names="fileNames" :busy="!!busy" :upload="file=>evidence(file,inspectionFields)" @change="(k,v)=>inspectionFields.formValues[k]=v" @remove="inspectionFields.evidenceFiles.splice($event,1)" @open="downloadAttachment" />
            </a-form>
            <a-space><a-button @click="inspection=undefined">取消</a-button><a-button type="primary" :disabled="!!busy || !!inspectionBlocker" @click="inspect">保存质检结果</a-button></a-space>
          </a-card>
                      <section v-if="stockActions.length"  class="information-group">
                        <div class="panel-title"><h3>仓储操作</h3></div>
                  <a-radio-group v-model:value="stockAction" :options="stockActions" option-type="button" button-style="solid" :disabled="!!busy" />
                <div v-if="stockAction === 'receive'" class="stock-form">

                  <a-form layout="vertical" class="form-grid" @submit.prevent="submitReceive">
                    <a-form-item label="实收件数" required><a-input-number v-model:value="receive.quantity" :min="1" :max="10000" /></a-form-item>
                    <a-form-item label="到货状态"><a-select v-model:value="receive.state" :options="[sample.shortClose ? { value:'late', label:'已收样' } : { value: 'pending', label: '已收样' }, { value: 'quarantined', label: '异常隔离' }]" /></a-form-item>
                    <a-form-item label="运单"><a-input v-model:value="receive.trackingNumber" :placeholder="sample.trackingNumber||'选填'" /></a-form-item>

                    <a-form-item label="备注"><a-input v-model:value="receive.note" :maxlength="500" /></a-form-item>
                <batch-fields :fields="receiptForm?.fields" :values="receive.formValues" :files="receive.evidenceFiles" :names="fileNames" :busy="!!busy" :upload="file=>evidence(file,receive)" @change="(k,v)=>receive.formValues[k]=v" @remove="receive.evidenceFiles.splice($event,1)" @open="downloadAttachment" />
                    <a-alert v-if="receiveBlocker" type="info" :message="receiveBlocker" /><a-button type="primary" html-type="submit" :disabled="!!busy || !!receiveBlocker" :loading="busy === 'receive'">登记收样</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'confirm'" class="stock-form">

                  <a-alert v-if="(!record && (workspace.missingFields?.length || sample.intake?.ready===false))" type="warning" :message="workspace.missingFields?.length?'请先补齐 '+workspace.missingFields.join('、'):'请先补齐入库资料'">
                    <template #action><a-button size="small" @click="stockAction=''">查看缺项</a-button></template>
                  </a-alert>
                  <a-alert v-if="confirmBlocker" type="warning" :message="confirmBlocker" />
                  <a-form layout="vertical" class="form-grid" @submit.prevent="submitConfirm">
                    <a-form-item :help="confirmErrors.receiptBatchId" :validate-status="confirmErrors.receiptBatchId ? 'error' : undefined" label="收样批次" required><a-select v-model:value="confirm.receiptBatchId"  @change="confirm.manufacturedOn=confirm.expiresOn=''" :options="pendingBatches.map(row => ({ value: row.id, label: batchStatus(row)+' · '+row.quantity+' 件 · '+formatSampleTime(row.receivedAt)+' · '+row.id.slice(-8) }))" /></a-form-item>
                    <a-form-item :help="confirmErrors.shelfId" :validate-status="confirmErrors.shelfId ? 'error' : undefined" label="目标货位" :extra="!confirm.shelfId?'未选货位仍计入库存，可在移库时分配':undefined"><a-select allow-clear v-model:value="confirm.shelfId" :options="shelves.filter(row=>row.enabled!==false).map(row => ({ value: row.id, label: row.name }))" placeholder="请选择货位" /></a-form-item>
                    <a-form-item :help="confirmErrors.manufacturedOn" :validate-status="confirmErrors.manufacturedOn ? 'error' : undefined" label="生产日期"><a-input v-model:value="confirm.manufacturedOn" type="date" /></a-form-item>
                    <a-form-item :help="confirmErrors.expiresOn" :validate-status="confirmErrors.expiresOn ? 'error' : undefined" label="到期日期"><a-input v-model:value="confirm.expiresOn" type="date" /></a-form-item>
                    <a-button type="primary" html-type="submit" :disabled="!!confirmBlocker || !!(!record && (workspace.missingFields?.length || sample.intake?.ready===false)) || !confirm.receiptBatchId || !!Object.keys(confirmErrors).length" :loading="busy === 'confirm'">{{!record && sample.reviewStatus === 'pending' ? '通过并入库' : '确认本批入库'}}</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'close'" class="stock-form">
                  <h4>短收结案 · 差额 {{sample.remainingQuantity}} 件</h4>
                  <a-space><a-input v-model:value="closureReason" :maxlength="200" placeholder="填写结案原因" />
                    <a-button :disabled="!closureReason.trim()" :loading="busy==='shortClose'" @click="inventory('shortClose',{shortClose:{reason:closureReason,actualReceivedQuantity:sample.actualReceivedQuantity}})">确认按实收结案</a-button>
                  </a-space>
                </div>
                <a-form v-if="stockAction==='move'" class="stock-form" layout="vertical">
                    <a-form-item label="来源货位"><a-select v-model:value="move.fromShelfId" @change="loadUnits" :options="(sample.stockByShelf||[]).map(row=>({value:row.shelfId,label:shelfName(row.shelfId)+' · '+row.quantity+' 件'})).concat(record && unplaced.length?[{value:'__unplaced',label:'未分配货位 · '+unplacedCount+' 件'}]:[])" /></a-form-item>
                </a-form>
                <div v-if="stockAction === 'assign' || (stockAction==='move' && move.fromShelfId==='__unplaced')" class="stock-form">
                  <a-form layout="vertical" class="form-grid" @submit.prevent="targetBatch && placement.shelfId && inventory('assign',{receiptBatchId:targetBatch.id,version:targetBatch.version,shelfId:placement.shelfId})">
                    <a-form-item label="未分配货位的批次" required><a-select v-model:value="placement.batchId" :options="unplaced.map(row=>({value:row.id,label:formatSampleTime(row.receivedAt)+' · '+row.quantity+' 件 · '+row.id.slice(-8)}))"/></a-form-item>
                    <a-form-item label="货位" required><a-select v-model:value="placement.shelfId" :options="shelves.filter(row=>row.enabled!==false).map(row=>({value:row.id,label:row.name}))"/></a-form-item>
                    <a-button type="primary" html-type="submit" :loading="busy==='assign'" :disabled="!!busy||!targetBatch||!placement.shelfId">{{stockAction==='move'?'确认移库':'确认补货位'}}</a-button>
                  </a-form>
                </div>
                <div v-if="stockAction === 'move' && move.fromShelfId && move.fromShelfId!=='__unplaced'" class="stock-form">

                  <a-form layout="vertical" class="form-grid" @submit.prevent="inventory('move',{move})">
                    <a-form-item label="实物"><a-select v-model:value="move.unitIds" mode="multiple" :max-tag-count="2" show-search option-filter-prop="label" :options="units.map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-form-item label="目标货位"><a-select v-model:value="move.shelfId" :options="shelves.filter(row=>row.id!==move.fromShelfId&&row.enabled!==false).map(row=>({value:row.id,label:row.name}))" /></a-form-item>
                    <a-button html-type="submit" :loading="busy==='move'" :disabled="!move.unitIds.length||!move.shelfId">移库 {{move.unitIds.length}} 件</a-button>
                  </a-form>
                </div>
                      </section>`;
