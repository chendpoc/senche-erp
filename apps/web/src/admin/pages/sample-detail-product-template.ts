export default `
                    <template v-if="!record && tab.key==='basic'">
                      <section class="information-group">
                <div class="panel-title"><div><h3>产品信息</h3></div>
                  <a-space>
                    <a-button v-if="can(permissionCode.sampleRecordUpdate) && !workspace.blind && !sample.archivedAt" @click="edit">编辑样品</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && !sample.archivedAt" danger @click="transition('archive')">归档</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && sample.archivedAt" @click="transition('restart')">重新启用</a-button>
                  </a-space>
                </div>
                <a-descriptions bordered :column="2" size="small">
                  <a-descriptions-item label="样品名">{{ sample.name }}</a-descriptions-item>
                  <a-descriptions-item label="产品编码">{{ sample.productCode || sample.code }}</a-descriptions-item>
                  <a-descriptions-item label="品类">{{ sample.categoryName || sample.categoryId || '—' }}</a-descriptions-item>
                  <a-descriptions-item label="申报样品数量">{{ sample.expectedQuantity ?? sample.material?.quantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item v-if="sample.reviewStatus" label="样品审核">{{sampleReviewLabels[sample.reviewStatus]}}</a-descriptions-item>
                  <a-descriptions-item v-if="sample.selectionLabel" label="选品进度">{{sampleListStage(sample)}}</a-descriptions-item>
                  <a-descriptions-item v-else-if="sample.preparationStatus" label="选品进度">{{preparationLabels[sample.preparationStatus]}}</a-descriptions-item>
                  <a-descriptions-item label="收样状态"><a-tag :color="statusColor[displaySampleStatus(sample)]">{{ statusLabel[displaySampleStatus(sample)] || displaySampleStatus(sample) }}</a-tag></a-descriptions-item>
                  <a-descriptions-item v-if="sample.inventoryStatus" label="库存状态">{{statusLabel[sample.inventoryStatus]}}</a-descriptions-item>
                  <a-descriptions-item label="提报方式">{{ sample.deliveryMode === 'courier' ? '快递寄样' : '现场提报' }}</a-descriptions-item>
                  <a-descriptions-item label="更新时间">{{ formatSampleTime(sample.updatedAt) }}</a-descriptions-item>
                  <a-descriptions-item label="标签"><a-tag v-for="tag in sample.tags" :key="tag">{{ tag }}</a-tag><span v-if="!sample.tags?.length">—</span></a-descriptions-item>
                  <a-descriptions-item label="核实状态">{{ sample.verified ? '已核实' : '未核实' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="产品参数" :span="2">{{ sample.material?.parameters || '—' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="补充说明" :span="2">{{ sample.material?.notes || '—' }}</a-descriptions-item>
                </a-descriptions>
                      </section>
                    </template>
                    <template v-if="tab.key==='qualification'">
                      <section v-if="!workspace.blind" class="information-group">
                        <div class="panel-title"><h3>工厂信息</h3><a-button v-if="can(permissionCode.sampleRecordUpdate) && !sample.archivedAt" @click="edit">编辑工厂信息</a-button></div>
                        <a-descriptions bordered :column="2" size="small">
                          <a-descriptions-item label="工厂名称">{{sample.supplier || sample.supplierId || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="负责人">{{sample.ownerName || sample.ownerId || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="工厂背书">{{sample.material?.factoryEndorsement || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="产能">{{sample.material?.capacity || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="快递单号">{{sample.trackingNumber || '—'}}</a-descriptions-item>
                          <a-descriptions-item label="补充说明">{{sample.material?.notes || '—'}}</a-descriptions-item>
                        </a-descriptions>
                      </section>
                    </template>
                    <template v-if="!record && ['basic','qualification'].includes(tab.key)">
                      <section v-if="!workspace.blind" class="information-group">
                        <div class="panel-title"><h3>附件</h3></div>
                  <a-empty v-if="!workspace.attachments.length" description="暂无附件" />
                  <div v-for="(file, i) in workspace.attachments" :key="file.id" class="attachment-row">
                    <a-tag>{{ attachmentLabels[i] }}</a-tag><span>附件 {{i+1}}</span>
                    <a-button type="link" @click="downloadAttachment(file.fileId)">查看</a-button>
                  </div>
                      </section>
                    </template>`;
