Component({
  properties: { sample: { type: Object, value: {} } },
  methods: { open() { this.triggerEvent('open', { id: this.data.sample.id }); } },
});
