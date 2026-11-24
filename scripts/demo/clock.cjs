// Deterministic virtual clock. warehouse.js stamps every entity with
// `new Date()`, so replaying the same commands twice yields different bytes and
// different demo timestamps. Patching the no-argument Date constructor keeps the
// payload byte-identical across runs while the business code stays untouched.

const RealDate = Date;

function installClock({ start = [2026, 10, 20, 9, 0, 0], stepMinutes = 7 } = {}) {
  const base = new RealDate(...start).getTime();
  const step = stepMinutes * 60 * 1000;
  let ticks = 0;

  class VirtualDate extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(base + ticks++ * step);
    }

    static now() { return base + ticks++ * step; }
  }

  global.Date = VirtualDate;
  return {
    restore() { global.Date = RealDate; },
    elapsedTicks() { return ticks; },
  };
}

module.exports = { installClock };
