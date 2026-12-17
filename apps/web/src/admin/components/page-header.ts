import { defineComponent } from 'vue';

export default defineComponent({
  props: {
    kicker: { type: String, default: '' },
    title: { type: String, required: true },
    description: { type: String, default: '' },
  },
  template: `
    <section class="page-heading">
      <div class="page-heading-copy">
        <h2>{{ title }}</h2>
        <p v-if="description">{{ description }}</p>
      </div>
      <a-space v-if="$slots.default" wrap class="page-heading-actions"><slot /></a-space>
    </section>`,
});
