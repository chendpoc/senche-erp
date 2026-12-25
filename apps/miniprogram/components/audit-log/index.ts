type AuditRow = {
  id: string; detail?: string; archived?: boolean; changes?: {field:string;before:string;after:string}[]; sampleId?: string; sampleName?: string; sampleCode?: string; objectName?: string;
  objectId?: string; parcelId?: string; actor?: string; actorRole?: string; action: string; time: string;
};
type Filters = { object: string; actor: string; action: string; since: string; until: string };
const empty = (): Filters => ({ object: '', actor: '', action: '', since: '', until: '' });
function selectRows(rows: AuditRow[], filters: Filters) {
  const query = filters.object.trim().toLowerCase();
  const actor = filters.actor.trim().toLowerCase();
  const action = filters.action.trim().toLowerCase();
  return rows.filter((row) => {
    const date = (row.time || '').slice(0, 10);
    if ((filters.since || filters.until) && date.length !== 10) return false;
    return (!query || [row.objectName,row.objectId,row.sampleName,row.sampleCode,row.sampleId,row.parcelId]
      .some((part) => part && part.toLowerCase().includes(query))) &&
      (!actor || (row.actor || '').toLowerCase().includes(actor)) &&
      (!action || (row.action || '').toLowerCase().includes(action)) &&
      (!filters.since || date >= filters.since) && (!filters.until || date <= filters.until);
  });
}

Component({
  properties: {
    rows: { type: Array, value: [] },
    filterable: { type: Boolean, value: false },
    timeline: { type: Boolean, value: false },
    filtered: { type: Boolean, value: false },
    status: { type: String, value: 'ready' },
    error: { type: String, value: '' },
    hasMore: { type: Boolean, value: false },
  },
  data: { filters: empty(), draft: empty(), editing: false, active: false, selected: '', currentEvent: null as AuditRow | null, visibleRows: [], error: '' },
  observers: {
    rows(rows: AuditRow[]) {
      const visibleRows = selectRows(rows || [], this.data.filters);
      const currentEvent = visibleRows.find((row) => row.id === this.data.selected) || null;
      this.setData({ visibleRows, selected: currentEvent?.id || '', currentEvent });
    },
  },
  methods: {
    edit() { this.setData({ draft: {...this.data.filters}, editing: true, error: '' }); },
    cancel() { this.setData({ editing: false, error: '' }); },
    input(event) {
      const key = event.currentTarget.dataset.key;
      this.setData({ ['draft.' + key]: event.detail.value || '', error: '' });
    },
    apply() {
      const filters = {...this.data.draft};
      if (filters.since && filters.until && filters.since > filters.until) {
        this.setData({ error: '结束日期应等于或晚于开始日期' }); return;
      }
      this.setData({ filters, active: Object.values(filters).some((v) => String(v).trim()),
        visibleRows: selectRows(this.data.rows,filters), editing: false, selected: '', currentEvent: null, error: '' });
    },
    clear() {
      this.setData({ filters: empty(), draft: empty(), editing: false, active: false,
        visibleRows: this.data.rows, selected: '', error: '' });
    },
    searchObject(event) {
      const filters = {...this.data.filters, object: event.detail.value || ''};
      this.setData({ filters, active: Object.values(filters).some((value) => String(value).trim()),
        visibleRows: selectRows(this.data.rows, filters), selected: '', currentEvent: null });
    },
    inspect(event) {
      const id = event.currentTarget.dataset.id;
      const currentEvent = this.data.visibleRows.find((row) => row.id === id) || null;
      this.setData({ selected: currentEvent?.id || '', currentEvent });
    },
    closeDetail() { this.setData({selected: '', currentEvent: null}); },
    retry() { this.triggerEvent('retry'); },
    loadMore() { if (this.data.hasMore) this.triggerEvent('more'); },
  },
});
