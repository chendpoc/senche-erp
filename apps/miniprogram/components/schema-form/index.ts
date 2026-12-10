const { parseSchema, buildFormSubmission, maxRows } = require('../../miniprogram_npm/@senche/utils/form-schema.js');

function viewField(field, index, rowIndex = -1, columnIndex = -1) {
  const location = { index, rowIndex, columnIndex };
  if (field.type === 'repeat') return { ...field, ...location, rows: [], error: '' };
  return {
    ...field, ...location, value: field.type === 'checkbox' ? [] : field.type === 'file' ? null : '',
    choices: field.type === 'select' ? field.options : [],
    pickerIndex: 0, pickerLabel: '', error: '',
    keyboard: field.type === 'number' && field.min >= 0 ? 'digit' : 'text',
  };
}

function readValues(fields) {
  return Object.fromEntries(fields.map(field => [
    field.key, field.type === 'repeat' ? field.rows.map(row => readValues(row.fields)) : field.value,
  ]));
}

Component({
  properties: {
    schema: { type: Object, value: null },
    submitLabel: { type: String, value: '提交' },
    disabled: Boolean,
  },
  data: { title: '', description: '', fields: [], error: '' },
  lifetimes: { detached() { this.generation = (this.generation || 0) + 1; } },
  observers: { schema(value) { this.renderSchema(value); } },
  methods: {
    renderSchema(value) {
      this.generation = (this.generation || 0) + 1;
      this.nextRow = 0;
      this.definition = null;
      try {
        if (value) this.definition = parseSchema(value);
        const definition = this.definition;
        this.setData({
          title: definition?.title || '', description: definition?.description || '',
          fields: definition ? definition.fields.map((field, index) => viewField(field, index)) : [], error: '',
        });
      } catch (error) {
        this.setData({ title: '', description: '', fields: [], error: error.message });
      }
    },

    locate(dataset) {
      const { index, rowIndex, columnIndex } = dataset;
      const field = this.data.fields[index];
      if (!field) return {};
      const path = `fields[${index}]`;
      if (rowIndex < 0) return { field, path };
      const row = field.rows?.[rowIndex];
      return { field: row?.fields[columnIndex], row, path: `${path}.rows[${rowIndex}].fields[${columnIndex}]` };
    },

    write(path, field, value, option) {
      if (this.data.disabled || field.type === 'repeat') return;
      const patch = { [path + '.value']: value, [path + '.error']: '', error: '' };
      if (option) Object.assign(patch, option);
      this.setData(patch);
      this.triggerEvent('change');
    },

    changeValue(event) {
      const { field, path } = this.locate(event.currentTarget.dataset);
      if (!field) return;
      const value = event.detail.value;
      if (field.type === 'select') {
        const index = Number(value);
        const choice = field.choices[index];
        if (choice) this.write(path, field, choice.value, { [path + '.pickerIndex']: index, [path + '.pickerLabel']: choice.label });
      } else this.write(path, field, value);
    },

    addRow(event) {
      const { index } = event.currentTarget.dataset;
      const field = this.data.fields[index];
      if (this.data.disabled || field?.type !== 'repeat' || field.rows.length >= maxRows) return;
      const row = {
        id: ++this.nextRow,
        fields: field.columns.map((column, col) => viewField(column, index, field.rows.length, col)),
      };
      this.setData({ [`fields[${index}].rows`]: [...field.rows, row], [`fields[${index}].error`]: '', error: '' });
      this.triggerEvent('change');
    },

    removeRow(event) {
      const { index, rowIndex } = event.currentTarget.dataset;
      const field = this.data.fields[index];
      if (this.data.disabled || field?.type !== 'repeat' || !field.rows[rowIndex]) return;
      const rows = field.rows.filter((_, row) => row !== rowIndex).map((row, next) => ({
        ...row, fields: row.fields.map(column => ({ ...column, rowIndex: next })),
      }));
      this.setData({ [`fields[${index}].rows`]: rows, [`fields[${index}].error`]: '', error: '' });
      this.triggerEvent('change');
    },

    chooseFile(event) {
      const dataset = event.currentTarget.dataset;
      const generation = this.generation;
      const target = this.locate(dataset);
      if (this.data.disabled || target.field?.type !== 'file') return;
      wx.chooseMessageFile({
        count: 1, type: 'all',
        success: (response) => {
          const { field, path, row } = this.locate(dataset);
          const file = response.tempFiles[0];
          if (!file || generation !== this.generation || target.row?.id !== row?.id || field?.type !== 'file') return;
          this.write(path, field, { name: file.name, size: file.size, tempFilePath: file.path });
        },
        fail: (error) => {
          if (generation === this.generation && !/cancel/i.test(error.errMsg || '')) this.setData({ error: '附件读取失败，请重试。' });
        },
      });
    },

    clearFile(event) {
      const { field, path } = this.locate(event.currentTarget.dataset);
      if (field?.type === 'file') this.write(path, field, null);
    },

    submit() {
      if (this.data.disabled || !this.definition) return;
      const { errors, submission } = buildFormSubmission(this.definition, readValues(this.data.fields));
      const patch = { error: errors ? '请检查未完成的字段。' : '' };
      this.data.fields.forEach((field, index) => {
        const prefix = `fields[${index}]`;
        patch[prefix + '.error'] = errors?.[field.key] || '';
        field.rows?.forEach((row, rowIndex) => row.fields.forEach((column, columnIndex) => {
          patch[`${prefix}.rows[${rowIndex}].fields[${columnIndex}].error`] = errors?.[`${field.key}.${rowIndex}.${column.key}`] || '';
        }));
      });
      this.setData(patch);
      if (submission) this.triggerEvent('submit', submission);
    },
  },
});
