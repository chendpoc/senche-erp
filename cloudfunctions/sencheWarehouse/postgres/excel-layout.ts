import { source } from './excel-layout-source.mts';

import { sourceStyles } from './excel-layout-styles.mts';

export type BomKind = 'food' | 'nonfood';
export type BomSide = 'buyer' | 'pricing';
type Input = 'number' | 'text' | 'date';
type Cell = { label?: string; formula?: string; input?: Input; format?: string };
type Ratio = { n: bigint; d: bigint };
const zero = { n: 0n, d: 1n },
  one = { n: 1n, d: 1n };
function reduce(n: bigint, d: bigint): Ratio {
  let a = n < 0n ? -n : n,
    b = d;
  while (b) {
    const r = a % b;
    a = b;
    b = r;
  }
  return { n: n / a, d: d / a };
}
function decimal(v: unknown): Ratio {
  const raw = String(v);
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/.test(raw)) throw new Error('BOM_INVALID_DECIMAL');
  const fraction = raw.split('.')[1] ?? '';
  return reduce(BigInt(raw.replace('.', '')), 10n ** BigInt(fraction.length));
}
const plus = (a: Ratio, b: Ratio) => reduce(a.n * b.d + b.n * a.d, a.d * b.d);
const times = (a: Ratio, b: Ratio) => reduce(a.n * b.n, a.d * b.d);
const over = (a: Ratio, b: Ratio) => (b.n === 0n ? null : reduce(a.n * b.d, a.d * b.n));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => i + a);
const sections = [
  [7, 11],
  [16, 21],
  [26, 30],
  [35, 37],
  [42, 45],
];
const tax = decimal('1.13');
function compile(kind: BomKind, side: BomSide, inputs: Record<string, unknown>, buyerReference?: Record<string, unknown>) {
  const base = source[kind];
  const cells: Record<string, Cell> = Object.create(null);
  const amounts = new Map<string, Ratio | null>(),
    unlocked = new Set<string>();
  const labels: Record<string, string> = base.labels;
  for (const [a, label] of Object.entries(labels)) cells[a] = { label };
  function input(a: string, type: Input, owner: BomSide) {
    cells[a] = { ...(cells[a] ?? {}), ...(owner === side ? { input: type } : {}) };
    if (owner === side) unlocked.add(a);
    const v = owner === side ? inputs[a] : owner === 'buyer' ? buyerReference?.[a] : undefined;
    if (v == null || v === '') return;
    if (type === 'number') amounts.set(a, decimal(v));
    else if (typeof v !== 'string' || v.length > 1024 || (type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)))
      throw new Error('BOM_INVALID_INPUT');
  }
  function ref(a: string) {
    return amounts.get(a) ?? zero;
  }
  const reportable = new Set<string>();
  const sum = (addresses: string[]) => addresses.reduce((v, a) => plus(v, ref(a)), zero);
  const roleResult: Partial<Record<BomSide, string>> = {};
  const nonempty = new Set<BomSide>();
  for (const own of ['buyer', 'pricing'] as const) {
    function calc(a: string, formula: string, value: Ratio | null) {
      cells[a] = { formula };
      if (own === side || (own === 'buyer' && buyerReference !== undefined)) reportable.add(a);
      amounts.set(a, value);
    }
    const left = own === 'buyer';
    if (kind === 'food') {
      const amount = left ? 'J' : 'O',
        qty = left ? 'D' : 'K',
        price = left ? 'F' : 'M',
        loss = left ? 'G' : 'N',
        fee = left ? 'I' : 'N';
      if (left) {
        for (const a of ['C2', 'C3', 'C4', 'C5', 'G5']) input(a, 'text', own);
        input('C6', 'date', own);
      } else {
        input('L2', 'text', own);
        // The source timestamp is circular and volatile. Read the signed export date instead.
        const stamp = 'INDEX(_meta!$B$1:$B$20,MATCH("exported_at",_meta!$A$1:$A$20,0))';
        cells.L5 = {
          formula: 'IF(L2="","",DATE(LEFT(' + stamp + ',4),MID(' + stamp + ',6,2),MID(' + stamp + ',9,2)))',
          format: 'yyyy-mm-dd',
        };
      }
      for (const [start, end] of [
        [9, 33],
        [37, 46],
        [50, 59],
      ]) {
        for (const r of range(start, end)) {
          if (start === 9) calc('A' + r, 'ROW()-8', decimal(r - 8));
          else cells['A' + r] = { label: String(r - start + 1) };
          if (start === 50) {
            input(fee + r, 'number', own);
            calc(amount + r, fee + r, ref(fee + r));
            if (amounts.has(fee + r)) nonempty.add(own);
          } else {
            if (left) {
              for (const c of ['B', 'C', 'E', 'H']) input(c + r, 'text', own);
            } else input('L' + r, 'text', own);
            for (const c of [qty, price, loss]) input(c + r, 'number', own);
            if (amounts.has(qty + r) !== amounts.has(price + r)) throw new Error('BOM_INCOMPLETE_LINE');
            if (amounts.has(qty + r)) nonempty.add(own);
            calc(
              amount + r,
              qty + r + '*' + price + r + '*(1+' + loss + r + ')',
              times(times(ref(qty + r), ref(price + r)), plus(one, ref(loss + r))),
            );
          }
        }
        calc(
          amount + (end + 1),
          'SUM(' + amount + start + ':' + amount + end + ')',
          sum(range(start, end).map((r) => amount + r)),
        );
      }
      calc(
        amount + 62,
        [34, 47, 60].map((r) => amount + r).join('+'),
        sum([34, 47, 60].map((r) => amount + r)),
      );
      for (const r of range(63, 68)) {
        input(fee + r, 'number', own);
        const refs = r < 66 ? [62] : [62, 63, 64, 65];
        calc(
          amount + r,
          r > 66 ? fee + r : fee + r + '*(' + refs.map((i) => amount + i).join('+') + ')',
          r > 66 ? ref(fee + r) : times(ref(fee + r), sum(refs.map((i) => amount + i))),
        );
      }
      calc(amount + 69, 'SUM(' + amount + '62:' + amount + '68)', sum(range(62, 68).map((i) => amount + i)));
      roleResult[own] = amount + 69;
    } else {
      const qty = left ? 'F' : 'M',
        loss = left ? 'G' : 'N',
        price = left ? 'H' : 'O',
        total = left ? 'J' : 'Q',
        taxed = left ? 'I' : 'P',
        share = left ? 'K' : 'R';
      if (left) {
        for (const a of ['C2', 'F2', 'H2', 'C3', 'F3', 'H3', 'M2', 'M3', 'N2', 'N3'])
          input(a, a === 'M3' ? 'date' : ['H2', 'C3', 'M2'].includes(a) ? 'number' : 'text', own);
        cells.O2 = { label: 'N2 材质' };
        cells.O3 = { label: 'N3 工厂名称' };
      }
      if (!left)
        for (const r of [6, 15, 25, 34, 41]) {
          for (const [col, label] of [
            [qty, '指导单耗'],
            [loss, '指导损耗率'],
            [price, '指导单价'],
            [taxed, '含税指导单价'],
            [total, '指导成本'],
            [share, '成本占比'],
          ])
            cells[col + r] = { label };
        }
      for (const [first, last] of sections) {
        for (const r of range(first, last)) {
          for (const c of [qty, loss, price]) input(c + r, 'number', own);
          if (left) input('L' + r, 'text', own);
          if (amounts.has(qty + r) !== amounts.has(price + r)) throw new Error('BOM_INCOMPLETE_LINE');
          if (amounts.has(qty + r)) nonempty.add(own);
          calc(
            taxed + r,
            'IF(' + price + r + '="","",' + price + r + '*1.13)',
            amounts.has(price + r) ? times(ref(price + r), tax) : null,
          );
          const grams = labels['E' + r] === 'g';
          const cost = times(times(ref(qty + r), plus(one, ref(loss + r))), ref(price + r));
          calc(
            total + r,
            'IF(OR(' +
              qty +
              r +
              '="",' +
              price +
              r +
              '=""),"",' +
              qty +
              r +
              '*(1+' +
              loss +
              r +
              ')*' +
              price +
              r +
              (grams ? '/1000' : '') +
              ')',
            amounts.has(qty + r) ? (grams ? over(cost, decimal(1000)) : cost) : null,
          );
        }
        calc(
          total + (last + 1),
          'SUM(' + total + first + ':' + total + last + ')',
          sum(range(first, last).map((i) => total + i)),
        );
      }
      for (const [k, [, last]] of sections.entries())
        calc(total + (49 + k), total + (last + 1), ref(total + (last + 1)));
      calc(total + 54, 'SUM(' + total + '49:' + total + '53)', sum(range(49, 53).map((i) => total + i)));
      for (const [first, last] of sections)
        for (const r of range(first, last + 1))
          calc(
            share + r,
            'IFERROR(' + total + r + '/' + total + '54,"")',
            over(ref(total + r), ref(total + 54)),
          );
      input(total + 55, 'number', own);
      input(total + 59, 'number', own);
      const margin = ref(total + 55);
      if (margin.n >= margin.d) throw new Error('BOM_INVALID_MARGIN');
      calc(
        total + 56,
        'IFERROR(' + total + '54/(1-' + total + '55),"")',
        over(ref(total + 54), { n: margin.d - margin.n, d: margin.d }),
      );
      calc(total + 57, '13%', decimal('0.13'));
      calc(total + 58, total + '56*(1+' + total + '57)', times(ref(total + 56), tax));
      calc(total + 60, total + '58*' + total + '59', times(ref(total + 58), ref(total + 59)));
      roleResult[own] = total + 58;
    }
  }
  if (Object.keys(inputs).some((k) => !unlocked.has(k))) throw new Error('READONLY_CELL_TAMPERED');
  const computed: Record<string, number> = Object.create(null);
  for (const [k, v] of amounts) if (v && reportable.has(k)) computed[k] = Number(v.n) / Number(v.d);
  return {
    layout: {
      name: kind === 'food' ? '食品BOM表' : '非食品BOM表',
      merges: [...base.merges],
      widths: kind === 'food' ? [...base.widths] : [...base.widths, 14, 14, 14, 14, 14, 14],
      heights: { ...base.heights },
      cells,
    },
    result: {
      cells:computed,
      price:nonempty.has(side)?computed[roleResult[side]!]:null,
      manufacturingQuote:(()=>{
        if(!nonempty.has(side))return null;
        if(kind==='nonfood')return computed[roleResult[side]!];
        const amount=side==='buyer'?'J':'O';
        const preFulfilment=sum(range(62,66).map(r=>amount+r));
        return Number(preFulfilment.n)/Number(preFulfilment.d);
      })(),
    },
  };
}
export function structuredBomLayout(kind: BomKind, side: BomSide, showBuyerReference = false) {
  const layout = compile(kind, side, {}).layout;
  const reference = side === 'pricing' && showBuyerReference ? compile(kind, 'buyer', {}).layout.cells : {};
  const styles = new Map(
    sourceStyles[kind].flatMap((group) =>
      group.addresses.split(' ').map((address) => [address, group.style] as const),
    ),
  );
  const mirror: Record<string, string> = { M: 'F', N: 'G', O: 'H', P: 'I', Q: 'J', R: 'K' };
  return {
    ...layout,
    cells: Object.entries(layout.cells).map(([address, cell]) => {
      const referenceInput = reference[address]?.input;
      const input = cell.input ?? referenceInput;
      const style =
        styles.get(address) ??
        (kind === 'nonfood' ? styles.get((mirror[address[0]] ?? '') + address.slice(1)) : undefined);
      return {
        address,
        ...cell,
        input,
        style,
        format: cell.format ?? (input === 'date' ? 'yyyy-mm-dd' : style?.numFmt),
        field_key: input ? 'bom_' + address : undefined,
        editable: Boolean(cell.input),
      };
    }),
  };
}
export function recomputeBom(kind: BomKind, side: BomSide, inputs: Record<string, unknown>, buyerReference?: Record<string, unknown>) {
  return compile(kind, side, inputs, buyerReference).result;
}
