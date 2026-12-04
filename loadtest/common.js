// common.js: shared helpers for the load tests (statistics and CSV output)

export function mean(values) {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}//taking average

// nearest-rank percentile: sort, then take index ceil(p * n / 100) - 1
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.ceil((p * sorted.length) / 100) - 1;
  return sorted[Math.max(0, i)];
}

export function summarize(values) {
  return {
    n: values.length,
    mean: mean(values),
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max: values.length === 0 ? null : Math.max(...values),
  };
}//printing the values

export function round(x, digits = 3) {
  if (x === null || x === undefined) return x;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}//rounding to nearst givin digit

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}//turning an input into a CSV cell


export function toCsv(rows) {
  if (rows.length === 0) return '';
  const cols = Object.keys(rows[0]);
  const lines = rows.map(r => cols.map(c => csvCell(r[c])).join(','));
  return [cols.join(','), ...lines].join('\n') + '\n';
}//turning whole table to CSV givin the rows and the length of cols in rows[0]