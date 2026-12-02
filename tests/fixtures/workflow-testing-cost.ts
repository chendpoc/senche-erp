// Built-in example in the same shape as a designer JSON export.
module.exports = {
  "schemaVersion": 1,
  "id": "testing-cost",
  "title": "检测项目报价",
  "description": "逐项记录检测范围、检测依据和价格。",
  "fields": [
    {
      "id": "vendor",
      "key": "vendor",
      "label": "检测机构",
      "required": true,
      "width": "full",
      "type": "text"
    },
    {
      "id": "quotedOn",
      "key": "quotedOn",
      "label": "报价日期",
      "required": true,
      "width": "full",
      "type": "date"
    },
    {
      "id": "items",
      "key": "items",
      "label": "检测明细",
      "required": true,
      "width": "full",
      "type": "repeat",
      "columns": [
        {
          "id": "scope",
          "key": "scope",
          "label": "项目范围",
          "required": true,
          "width": "full",
          "type": "text"
        },
        {
          "id": "standard",
          "key": "standard",
          "label": "检测依据",
          "required": true,
          "width": "full",
          "type": "text"
        },
        {
          "id": "price",
          "key": "price",
          "label": "项目价格（¥）",
          "required": true,
          "width": "full",
          "type": "number",
          "min": 0
        }
      ]
    },
    {
      "id": "notes",
      "key": "notes",
      "label": "补充说明",
      "required": false,
      "width": "full",
      "type": "textarea"
    }
  ]
};
