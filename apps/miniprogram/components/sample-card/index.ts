const { sampleThumbnail } = require('../../services/page-utils');

type CardSample = {
  thumbnailUrl?: string;
  images?: string[];
  status?: string;
  statusLabel?: string;
  inventoryLabel?: string;
  receipt?: object;
  arrivalSummary?: { actualArrivalQty?: number; declaredQty?: number; closedShortageQty?: number | null };
  units?: { status: string; shelfName?: string }[];
};

Component({
  properties: {
    sample: { type: Object, value: {} },
    compact: { type: Boolean, value: false },
    adminView: { type: Boolean, value: false },
  },
  data: { imageSrc: '', imageFailed: false, compactStatus: '', shelfText: '' },
  observers: {
    'sample, compact'(sample: CardSample, compact: boolean) {
      const imageSrc = sampleThumbnail(sample);
      this.setData({ imageSrc, imageFailed: false });
      if (!compact) return;
      const inStock = (sample.units || []).filter((unit) => unit.status === 'stored');
      const shelves = [...new Set(inStock.map((unit) => unit.shelfName).filter(Boolean))];
      const arrival = sample.arrivalSummary;
      const fullyReceived = sample.status === 'stored' && inStock.length > 0 && Boolean(sample.receipt) &&
        arrival?.closedShortageQty === null && arrival.actualArrivalQty === arrival.declaredQty;
      const shelfText = shelves.length > 1 ? '多货位 · 查看详情' : shelves.length === 1 ? '货位：' + shelves[0] : '';
      this.setData({
        compactStatus: sample.inventoryLabel || (fullyReceived ? '已签收入库' : sample.statusLabel || ''),
        shelfText,
      });
    },
  },
  methods: {
    open() { this.triggerEvent('open', { id: this.data.sample.id }); },
    imageError(event: { currentTarget: { dataset: { src: string } } }) {
      if (event.currentTarget.dataset.src === this.data.imageSrc) this.setData({ imageFailed: true });
    },
  },
});
