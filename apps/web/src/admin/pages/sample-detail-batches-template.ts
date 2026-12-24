export default `
                      <section class="information-group">
                        <div class="panel-title"><h3>收样批次 ({{workspace.batches.length}})</h3></div>
                <a-table :columns="batchColumns" :data-source="workspace.batches" :pagination="false" :scroll="{ x: 720 }" size="small" row-key="id">
                  <template #expandedRowRender="{record}">
                    <a-descriptions size="small" title="收样登记" :column="2">
                      <a-descriptions-item label="实收件数">{{record.quantity}}</a-descriptions-item>
                      <a-descriptions-item label="备注">{{record.note||'—'}}</a-descriptions-item>
                      <a-descriptions-item v-for="f in record.formVersionId===receiptForm?.id?receiptForm?.fields:[]" :key="f.field_key" :label="f.label">{{record.formValues?.[f.field_key] ?? '—'}}</a-descriptions-item>
                    </a-descriptions>
                    <a-descriptions v-for="(r,index) in record.inspections" :key="r.revision" size="small" :title="'寄样质检 · 第 '+(index+1)+' 次'" :column="2">
                      <a-descriptions-item label="质检结果">{{({passed:'合格',failed:'不合格',closed:'关单'})[r.outcome]}}</a-descriptions-item>
                      <a-descriptions-item v-if="r.reason" label="原因">{{r.reason}}</a-descriptions-item>
                      <a-descriptions-item v-for="f in r.formVersionId===inspectionForm?.id?inspectionForm?.fields:[]" :key="f.field_key" :label="f.label">{{r.formValues?.[f.field_key] ?? '—'}}</a-descriptions-item>
                      <a-descriptions-item v-if="r.evidenceFiles?.length" label="附件"><a-button v-for="(file,i) in r.evidenceFiles" :key="file" type="link" @click="downloadAttachment(file)">附件 {{i+1}}</a-button></a-descriptions-item>
                    </a-descriptions>
                  </template>
                  <template #bodyCell="{ column, record }">
                    <template v-if="column.key === 'id'"><span>{{ record.id.slice(-8) }}</span>
                      <a-popover v-if="record.state !== 'voided'" trigger="click" :title="'批次 ' + record.id.slice(-8) + ' · ' + record.quantity + ' 件'">
                        <template #content><a-qrcode :value="receiptQr(record.id)" :size="192" /></template>
                        <a-button type="link" size="small">批次码</a-button>
                      </a-popover></template>
                    <template v-else-if="column.key === 'quantity'">{{ record.quantity }}</template>
                    <template v-else-if="column.key === 'state'"><a-tag :color="record.state === 'confirmed' ? 'green' : record.state === 'quarantined' ? 'red' : 'gold'">{{ batchStatus(record) }}</a-tag></template>
                    <template v-else-if="column.key === 'shelf'">{{ shelves.find(row => row.id === record.shelfId)?.name || record.shelfId || '—' }}</template>
                    <template v-else-if="column.key === 'evidence'"><a-button v-for="(file,i) in record.evidenceFiles" :key="file" type="link" @click="downloadAttachment(file)">凭证 {{i+1}}</a-button></template>
                    <template v-else-if="column.key === 'receivedAt'">{{ formatSampleTime(record.receivedAt) }}</template>
                  </template>
                </a-table>
                      </section>`;
