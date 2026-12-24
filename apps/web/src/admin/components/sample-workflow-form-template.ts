export default `
    <div class="workflow-form">
      <div v-if="!hideTitle || workflow.formVersionId" class="workflow-node-heading"><div><span v-if="workflow.formVersionId" class="section-kicker">{{workflow.required ? '必填附表' : '选填附表'}}</span><h3 v-if="!hideTitle">{{ workflow.title }}</h3></div></div>
      <div v-if="notice" ref="noticeBox" role="alert">
        <a-alert type="warning" show-icon :message="conflicts.length ? '以下内容也被他人修改，请选择要保留的值' : notice">
          <template #description v-if="conflicts.length">
            <div v-for="field in conflicts" :key="field.field_key">
              <strong>{{field.label}}</strong>
              <div>
                <a-button type="link" size="small" @click="resolveConflict(field,true)">使用新值</a-button>
                <span>{{formatValue(field,field.value)}}</span>
              </div>
              <div>
                <a-button type="link" size="small" @click="resolveConflict(field,false)">保留我的</a-button>
                <span>{{display(field)}}</span>
              </div>
            </div>
          </template>
        </a-alert>
      </div>
      <a-form v-show="!conflicts.length" layout="vertical" aria-label="当前节点表单" :disabled="busy || !!conflicts.length" @submit.prevent="run">
        <a-form-item v-if="workflow.allowedActions.length > 1 && !qualificationReview && !meeting" label="选择操作">
          <a-radio-group v-model:value="action" :disabled="busy || Boolean(uploading)">
            <a-radio-button v-for="item in workflow.allowedActions" :key="item" :value="item">{{ actionLabel(item) }}</a-radio-button>
          </a-radio-group>
        </a-form-item>
        <a-form-item v-if="workflow.canSkip && action==='submit'">
          <a-checkbox v-model:checked="skip">跳过此项并填写原因</a-checkbox>
        </a-form-item>
        <a-form-item v-if="targeted" label="退回专项" required>
          <a-checkbox-group v-model:value="returnNodeKeys" :options="workflow.returnOptions"/>
        </a-form-item>
        <div v-if="!skip" class="form-grid">
          <a-form-item v-for="field in shownFields" :key="field.field_key" :style="['meeting_feedback','risk_reason'].includes(field.field_key)?{gridColumn:'1 / -1'}:{}" :label="field.label"  :required="field.required">
            <a-radio-group v-if="writable(field) && ['supplier_risk_free','credentials_complete','quality_result','qc_passed','order_decision'].includes(field.field_key)" v-model:value="draft[field.field_key]" :options="options(field)" @change="mark(field)"/>
            <a-button v-else-if="!writable(field) && ['file','image'].includes(field.type) && draft[field.field_key]" type="link" @click="$emit('open',draft[field.field_key])">查看附件</a-button>
            <span v-else-if="!writable(field)" class="readonly-field">{{ display(field) }}</span>
            <a-select v-else-if="field.type === 'select' || field.type === 'reference'" v-model:value="draft[field.field_key]"
              :options="options(field)" show-search option-filter-prop="label" placeholder="请选择" @change="mark(field)" />
            <a-select v-else-if="field.type === 'multi_select'" v-model:value="draft[field.field_key]" mode="multiple"
              :options="options(field)" placeholder="请选择" @change="mark(field)" />
            <a-input v-else-if="field.type === 'date'" v-model:value="draft[field.field_key]" type="date" @change="mark(field)" />
            <a-textarea v-else-if="field.type === 'long_text'" v-model:value="draft[field.field_key]" :placeholder="field.validation?.placeholder" :rows="3" @input="mark(field)" />
            <a-input-number v-else-if="field.type === 'number' || field.type === 'decimal'" v-model:value="draft[field.field_key]"
              :min="field.validation?.min" :max="field.validation?.max" style="width: 100%" @change="mark(field)" />
            <div v-else-if="field.type === 'image' || field.type === 'file'" class="workflow-upload">
              <a-upload :accept="field.field_key.endsWith('_bom_file') ? '.xls,.xlsx' : field.type === 'image' ? 'image/jpeg,image/png,image/webp' : workflow.shared ? '.jpg,.jpeg,.png,.pdf,.xls,.xlsx,.doc,.docx' : '.jpg,.jpeg,.png,.pdf,.xlsx,.docx'"
                :show-upload-list="false" :before-upload="file => upload(file, field)">
                <a-button :loading="uploading === field.field_key">{{ draft[field.field_key] ? '更换附件' : field.field_key.endsWith('_bom_file') ? '上传 Excel' : '选择附件' }}</a-button>
              </a-upload>
              <a-button v-if="draft[field.field_key]" type="link" @click="$emit('open',draft[field.field_key])">查看附件</a-button>
            </div>
            <a-input v-else v-model:value="draft[field.field_key]" :placeholder="field.validation?.placeholder" @input="mark(field)" />
          </a-form-item>
        </div>
        <a-form-item v-if="needsReason" label="操作原因" required><a-textarea v-model:value="comment" :rows="3" :maxlength="1000" /></a-form-item>
        <a-alert v-if="previewError" type="error" :message="previewError" show-icon>
          <template #action><a-button size="small" @click="retryPreview">重试</a-button></template>
        </a-alert>
        <a-alert v-else-if="!meeting && submitBlocker" type="info" :message="submitBlocker" show-icon />
        <a-space v-if="meeting" wrap :size="12">
          <a-button v-if="workflow.nodeKey==='END_KEEP'" type="primary" :disabled="busy" @click="decide()">重新上会</a-button>
          <template v-else>
            <a-button v-if="workflow.allowedActions.includes('update')" :disabled="busy" @click="decide('note')">保存备注</a-button>
            <a-button v-for="choice in meetingChoices" :key="choice.value" :type="choice.value==='selected'?'primary':'default'" :danger="choice.value==='eliminated'" :disabled="busy" @click="decide(choice.value)">{{choice.label}}</a-button>
          </template>
        </a-space>
        <a-space v-else wrap>
          <template v-if="qualificationReview">
            <a-button :disabled="busy || Boolean(uploading) || previewing" @click="action=action==='approve'?'reject':'approve'">{{action==='approve'?'退回':'返回审核'}}</a-button>
            <a-button v-for="item in decisionOnly ? [] : otherReviewActions" :key="item" type="text" :disabled="busy || Boolean(uploading) || previewing || action===item" @click="action=item">{{actionLabel(item)}}</a-button>
          </template>
          <a-button v-if="workflow.allowedActions.length" type="primary" html-type="submit" :loading="busy" :disabled="!!conflicts.length || Boolean(uploading) || previewing || Boolean(previewError) || !selected?.enable || !!submitBlocker">
            {{ skip ? '确认跳过' : submitLabel }}
          </a-button>
        </a-space>

      </a-form>
      <a-collapse v-if="workflow.history?.some(r=>workflow.formVersionId || r.nodeKey===workflow.nodeKey)" ghost>
        <a-collapse-panel key="history" header="填写记录">
          <template v-if="workflow.formVersionId">
            <a-descriptions v-for="r in workflow.history" :key="r.revision" size="small" :column="2" :title="(r.actorName||'填写人')+' · '+new Date(r.at).toLocaleString()">
              <a-descriptions-item v-for="f in workflow.fields" :key="f.field_key" :label="f.label">
                <a-button v-if="['image','file'].includes(f.type)&&r.values[f.field_key]" type="link" @click="$emit('open',r.values[f.field_key])">查看附件</a-button>
                <span v-else>{{formatValue(f,r.values[f.field_key])}}</span>
              </a-descriptions-item>
            </a-descriptions>
          </template>
          <template v-else>
            <a-descriptions v-for="r in workflow.history.filter(row=>row.nodeKey===workflow.nodeKey)" :key="r.id" size="small" :column="1" :title="workflowHistoryAction(r.nodeKey,r.actionType,r.field_diffs).label+' · '+new Date(r.at).toLocaleString()">
              <a-descriptions-item v-for="d in r.field_diffs" :key="d.field_key" :label="workflow.fields.find(f=>f.field_key===d.field_key)?.label || '表单内容'">{{historyValue(d.field_key,d.old_value)}} → {{historyValue(d.field_key,d.new_value)}}</a-descriptions-item>
              <a-descriptions-item v-if="r.comment" label="备注">{{r.comment}}</a-descriptions-item>
            </a-descriptions>
          </template>
        </a-collapse-panel>
      </a-collapse>
    </div>`;
