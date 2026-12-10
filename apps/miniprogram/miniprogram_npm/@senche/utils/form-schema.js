"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.hasPlaceholder = exports.hasOptions = exports.maxChoices = exports.maxRows = exports.maxColumns = exports.maxFields = exports.maxSchemaBytes = exports.fieldLabels = void 0;
exports.parseSchema = parseSchema;
exports.fieldError = fieldError;
exports.buildFormSubmission = buildFormSubmission;
const calendar_ts_1 = require("./calendar.js");
exports.fieldLabels = {
    text: '单行文本', textarea: '多行文本', number: '数字', date: '日期', select: '下拉选择',
    radio: '单选', checkbox: '多选', file: '附件', repeat: '明细表',
};
exports.maxSchemaBytes = 512000;
exports.maxFields = 60;
exports.maxColumns = 12;
exports.maxRows = 20;
exports.maxChoices = 24;
const idPattern = /^[\w-]{1,64}$/;
const keyPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const reservedKeys = ['constructor', 'prototype'];
const schemaTypes = new Set(Object.keys(exports.fieldLabels));
const hasOptions = (type) => type === 'select' || type === 'radio' || type === 'checkbox';
exports.hasOptions = hasOptions;
const hasPlaceholder = (type) => type === 'select' || type === 'text' || type === 'textarea' || type === 'number';
exports.hasPlaceholder = hasPlaceholder;
function requireThat(condition, message) {
    if (!condition)
        throw new Error(message);
}
function record(value, error) {
    requireThat(value && typeof value === 'object' && !Array.isArray(value), error);
    return value;
}
function text(value, label, limit, required = false) {
    requireThat(typeof value === 'string', `${label}必须是文本。`);
    const parsed = value.trim();
    requireThat(!required || parsed, `请填写${label}。`);
    requireThat(parsed.length <= limit, `${label}不能超过 ${limit} 个字符。`);
    return parsed;
}
function uuid(value, label) {
    requireThat(typeof value === 'string' && idPattern.test(value) && !Object.prototype.hasOwnProperty.call(Object.prototype, value), `${label}格式无效。`);
    return value;
}
function unique(values, label) {
    requireThat(new Set(values).size === values.length, `${label}重复。`);
}
function parseFields(value, nested) {
    const limit = nested ? exports.maxColumns : exports.maxFields;
    requireThat(Array.isArray(value) && value.length <= limit, `最多配置 ${limit} 个${nested ? '明细列' : '字段'}。`);
    requireThat(!nested || value.length > 0, '明细表至少需要一列。');
    const fields = value.map((input, index) => {
        const field = record(input, `第 ${index + 1} 项字段格式无效。`);
        const id = uuid(field.id, '字段 ID');
        const label = text(field.label, '字段标题', 80, true);
        const key = text(field.key, `「${label}」的字段键`, 64, true);
        requireThat(keyPattern.test(key) && !reservedKeys.includes(key), `「${label}」的字段键须以英文字母开头，并且只包含字母、数字或下划线。`);
        requireThat(typeof field.required === 'boolean', `「${label}」的必填配置无效。`);
        requireThat(field.width === 'full' || field.width === 'half', `「${label}」的行宽无效。`);
        requireThat(typeof field.type === 'string' && schemaTypes.has(field.type), `「${label}」的字段类型未知。`);
        const type = field.type;
        const base = { id, key, label, required: field.required, width: field.width };
        if (type === 'repeat') {
            requireThat(!nested, '明细表只支持一层。');
            const columns = parseFields(field.columns, true);
            requireThat(columns.every((column) => column.type !== 'repeat'), '明细列类型无效。');
            return { ...base, type, columns };
        }
        const parsed = { ...base, type };
        if ((0, exports.hasPlaceholder)(type) && field.placeholder !== undefined) {
            const placeholder = text(field.placeholder, `「${label}」的占位提示`, 160);
            if (placeholder)
                parsed.placeholder = placeholder;
        }
        if ((0, exports.hasOptions)(type)) {
            requireThat(Array.isArray(field.options) && field.options.length > 0 && field.options.length <= exports.maxChoices, `「${label}」需要 1 至 ${exports.maxChoices} 个选项。`);
            parsed.options = field.options.map((input) => {
                const option = record(input, `「${label}」的选项格式无效。`);
                return { label: text(option.label, '选项名称', 80, true), value: text(option.value, '选项值', 80, true) };
            });
            const names = parsed.options.map((entry) => entry.value);
            unique(names, `「${label}」的选项值`);
        }
        if (type === 'number') {
            const min = field.min;
            const max = field.max;
            requireThat(min === undefined || typeof min === 'number' && Number.isFinite(min), `「${label}」的最小值无效。`);
            requireThat(max === undefined || typeof max === 'number' && Number.isFinite(max), `「${label}」的最大值无效。`);
            requireThat(min === undefined || max === undefined || min <= max, `「${label}」的最大值必须大于或等于最小值。`);
            if (min !== undefined)
                parsed.min = min;
            if (max !== undefined)
                parsed.max = max;
        }
        return parsed;
    });
    unique(fields.map((field) => field.id), '字段 ID');
    unique(fields.map((field) => field.key), nested ? '同一明细表的字段键' : '表单字段键');
    return fields;
}
function parseSchema(value) {
    const form = record(value, '请选择有效的 JSON 表单模板。');
    requireThat(form.schemaVersion === 1, '仅支持版本 1 的表单模板。');
    return {
        schemaVersion: 1, id: uuid(form.id, '模板 ID'),
        title: text(form.title, '表单名称', 80, true),
        description: text(form.description, '表单说明', 360),
        fields: parseFields(form.fields, false),
    };
}
function fieldError(field, values) {
    const entries = values.filter((value) => typeof value === 'string' ? value.trim() !== '' : value.name !== '');
    if (field.required && !entries.length)
        return `请填写或选择${field.label}。`;
    if (!entries.length)
        return;
    if (field.type === 'file')
        return entries.every((entry) => typeof entry !== 'string') ? undefined : '请选择有效附件。';
    if (field.type === 'date') {
        const day = String(entries[0]);
        if (!(0, calendar_ts_1.isCalendarDate)(day))
            return '请选择有效日期。';
    }
    if (field.type === 'number') {
        const input = String(entries[0]).trim();
        const value = Number(input);
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) || !Number.isFinite(value))
            return '请输入有效数字。';
        if (field.min !== undefined && value < field.min)
            return `不能小于 ${field.min}。`;
        if (field.max !== undefined && value > field.max)
            return `不能大于 ${field.max}。`;
    }
    if ((0, exports.hasOptions)(field.type) && entries.some((entry) => !field.options?.some((option) => option.value === entry))) {
        return '请选择有效选项。';
    }
}
function buildFormSubmission(schema, input) {
    const errors = Object.create(null);
    const values = Object.create(null);
    const attachments = [];
    function scalar(field, raw, path) {
        if (field.type === 'file') {
            const file = raw;
            const value = file && typeof file.name === 'string' && file.name.trim() && typeof file.size === 'number'
                && Number.isFinite(file.size) && file.size >= 0 && typeof file.tempFilePath === 'string' && file.tempFilePath
                ? { name: file.name, size: file.size, tempFilePath: file.tempFilePath } : undefined;
            const error = fieldError(field, value ? [value] : []);
            if (error)
                errors[path] = error;
            else if (raw && !value)
                errors[path] = '请选择有效附件。';
            else if (value)
                attachments.push({ fieldPath: path, file: value });
            return;
        }
        const candidates = Array.isArray(raw) && field.type === 'checkbox' ? raw : raw === undefined || raw === null ? [] : [raw];
        const texts = candidates.map((item) => typeof item === 'number' && field.type === 'number' ? String(item) : item);
        if (!texts.every((item) => typeof item === 'string')) {
            errors[path] = '字段值格式无效。';
            return;
        }
        const entries = (0, exports.hasOptions)(field.type) ? texts.filter(Boolean) : texts.map((text) => text.trim()).filter(Boolean);
        const error = fieldError(field, entries);
        if (error) {
            errors[path] = error;
            return;
        }
        if (!entries.length)
            return;
        if (field.type === 'checkbox')
            return [...new Set(entries)];
        if (field.type === 'number')
            return Number(entries[0]);
        return entries[0];
    }
    function read(source, key) {
        return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
    }
    for (const field of schema.fields) {
        const raw = read(input, field.key);
        if (field.type !== 'repeat') {
            const value = scalar(field, raw, field.key);
            if (value !== undefined)
                values[field.key] = value;
            continue;
        }
        if (raw !== undefined && (!Array.isArray(raw) || raw.length > exports.maxRows)) {
            errors[field.key] = `明细最多填写 ${exports.maxRows} 行。`;
            continue;
        }
        if (!Array.isArray(raw) || !raw.length) {
            if (field.required)
                errors[field.key] = '请至少添加一行明细。';
            continue;
        }
        values[field.key] = raw.map((row, index) => {
            const result = Object.create(null);
            if (!row || typeof row !== 'object' || Array.isArray(row)) {
                errors[`${field.key}.${index}`] = '明细行格式无效。';
                return result;
            }
            for (const column of field.columns) {
                const value = scalar(column, read(row, column.key), `${field.key}.${index}.${column.key}`);
                if (value !== undefined)
                    result[column.key] = value;
            }
            return result;
        });
    }
    if (Object.keys(errors).length)
        return { errors };
    const submission = { schemaVersion: schema.schemaVersion, formId: schema.id, values, attachments };
    return { submission };
}
