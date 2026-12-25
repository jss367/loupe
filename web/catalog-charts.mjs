// The charts on a dataset's page and on Compare all: shares of labels and splits, histograms, and several datasets'
// histograms as outlines on one chart. Also the tips that the charts, the table's cells, and the summary tiles show.
import {bucketEdges, esc, percent, share, tenth, whole} from './catalog-model.mjs';
import {$, state} from './catalog-state.mjs';
function legend(base, outline = false) {
  if (!base) return '';
  return '<div class="legend"><span><span class="swatch"></span>' + esc(state.detail) + '</span><span><span class="swatch ' + (outline ? 'outline' : 'base') + '"></span>' + esc(base) + '</span></div>';
}
const MAX_SHARES = 12;
export function sharePanel(title, counts, total, baseCounts, baseTotal, base) {
  let names = [...new Set([...Object.keys(counts), ...Object.keys(baseCounts || {})])]
    .sort((a, b) => (counts[b] || 0) - (counts[a] || 0) || (baseCounts?.[b] || 0) - (baseCounts?.[a] || 0) || a.localeCompare(b));
  // Many categories fold into one row, so the panel stays readable.
  if (names.length > MAX_SHARES) {
    const rest = names.slice(MAX_SHARES - 1), other = 'Other (' + rest.length + ')';
    const fold = source => source && {...Object.fromEntries(names.slice(0, MAX_SHARES - 1).map(name => [name, source[name] || 0])),
      [other]: rest.reduce((a, name) => a + (source[name] || 0), 0)};
    counts = fold(counts);
    baseCounts = fold(baseCounts);
    names = [...names.slice(0, MAX_SHARES - 1), other];
  }
  const rows = names.map(name => {
    const n = counts[name] || 0, value = share(n, total);
    const before = baseCounts ? share(baseCounts[name] || 0, baseTotal) : null;
    const change = before == null ? '' : Math.abs(value - before) < 0.5 ? ' ±0' : ' ' + (value > before ? '+' : '−') + Math.round(Math.abs(value - before));
    const tip = name + '\n' + state.detail + ': ' + whole.format(n) + ' (' + tenth.format(value) + '%)' +
      (before == null ? '' : '\n' + base + ': ' + whole.format(baseCounts[name] || 0) + ' (' + tenth.format(before) + '%)');
    return '<div class="share" data-tip="' + esc(tip) + '"><span>' + esc(name) + '</span><div class="bars"><div class="bar" style="width:' + value + '%"></div>' +
      (before == null ? '' : '<div class="bar base" style="width:' + before + '%"></div>') + '</div><span class="num"><b>' + percent(value) + '</b>' + change + '</span></div>';
  }).join('');
  return '<section class="panel"><h3>' + esc(title) + '</h3><div class="sub">Share of examples' + (base ? '; the change is in percentage points' : '') + '</div>' +
    legend(base) + rows + '</section>';
}
// Charts draw once their panels are on the page, at the width they get. Each page empties the list before it adds
// its charts, so the pages that import it share one list.
export const charts = [];
export function histogramPanel(title, histogram, baseHistogram, base, format = whole.format) {
  charts.push({histogram, baseHistogram, base, format});
  const sub = base && !baseHistogram ? 'Share of conversations; ' + base + ' was counted without this histogram' : 'Share of conversations in each bucket';
  return '<section class="panel hist"><h3>' + esc(title) + '</h3><div class="sub">' + esc(sub) + '</div>' +
    legend(baseHistogram && base, true) + '<svg data-chart="' + (charts.length - 1) + '" role="img" aria-label="' + esc(title + ' histogram') + '"></svg></section>';
}
function bar(x, y, width, bottom) {
  const r = Math.min(3, width / 2, bottom - y);
  return 'M' + x + ' ' + bottom + 'V' + (y + r) + 'Q' + x + ' ' + y + ' ' + (x + r) + ' ' + y + 'H' + (x + width - r) +
    'Q' + (x + width) + ' ' + y + ' ' + (x + width) + ' ' + (y + r) + 'V' + bottom + 'Z';
}
export function drawChart(svg) {
  if (charts[svg.dataset.chart].series) return drawOverlay(svg);
  const {histogram, baseHistogram, base, format} = charts[svg.dataset.chart];
  const width = svg.clientWidth, height = 150, bottom = height - 18, top = 16;
  if (!width) return;
  const low = Math.min(...[histogram, baseHistogram].filter(Boolean).map(h => Math.min(...h.counts.keys())));
  const high = Math.max(...[histogram, baseHistogram].filter(Boolean).map(h => h.top));
  const edges = bucketEdges(high).filter(edge => edge >= low && edge <= high);
  const buckets = edges.slice(0, -1).map((edge, i) => {
    const n = histogram.counts.get(edge) || 0, before = baseHistogram ? baseHistogram.counts.get(edge) || 0 : null;
    return {edge, next: edges[i + 1], n, before, value: share(n, histogram.total), baseValue: before == null ? null : share(before, baseHistogram.total)};
  });
  const most = Math.max(...buckets.map(b => Math.max(b.value, b.baseValue ?? 0))) || 1;
  const step = width / buckets.length, y = value => bottom - value / most * (bottom - top);
  let out = '<text x="0" y="10">' + esc(percent(most)) + '</text>';
  buckets.forEach((b, i) => { if (b.n) out += '<path d="' + bar(i * step + 1, y(b.value), Math.max(step - 2, 1), bottom) + '" fill="var(--accent)"/>'; });
  if (baseHistogram) {
    let path = 'M0 ' + bottom;
    buckets.forEach((b, i) => { path += 'L' + i * step + ' ' + y(b.baseValue) + 'L' + (i + 1) * step + ' ' + y(b.baseValue); });
    out += '<path d="' + path + 'L' + width + ' ' + bottom + '" fill="none" stroke="var(--ink)" stroke-opacity=".6" stroke-width="1.5" stroke-linejoin="round"/>';
  }
  out += '<line x1="0" x2="' + width + '" y1="' + bottom + '" y2="' + bottom + '" stroke="var(--line)"/>';
  // Bucket edges label the axis: the first, the last, and one between when there is room.
  const ticks = [0, buckets.length];
  if (buckets.length > 3 && width > 220) ticks.splice(1, 0, Math.round(buckets.length / 2));
  ticks.forEach((i, k) => out += '<text x="' + i * step + '" y="' + (height - 4) + '" text-anchor="' + (k === 0 ? 'start' : k === ticks.length - 1 ? 'end' : 'middle') + '">' + esc(format(edges[i])) + '</text>');
  buckets.forEach((b, i) => {
    const label = b.next - b.edge === 1 ? whole.format(b.edge) : whole.format(b.edge) + '–' + whole.format(b.next - 1);
    const tip = label + '\n' + state.detail + ': ' + whole.format(b.n) + ' (' + tenth.format(b.value) + '%)' +
      (b.before == null || b.baseValue == null ? '' : '\n' + base + ': ' + whole.format(b.before) + ' (' + tenth.format(b.baseValue) + '%)');
    out += '<rect x="' + i * step + '" y="0" width="' + step + '" height="' + bottom + '" fill="transparent" data-tip="' + esc(tip) + '"/>';
  });
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  svg.innerHTML = out;
}
addEventListener('resize', () => { if (state.detail != null || state.overview) document.querySelectorAll('svg[data-chart]').forEach(drawChart); });

export function hideTip() { $('tip').classList.add('hidden'); }
function showTip(target, clientX, clientY) {
  const tip = $('tip');
  tip.textContent = target.dataset.tip;
  tip.classList.remove('hidden');
  const x = Math.min(clientX + 14, innerWidth - tip.offsetWidth - 8);
  const y = clientY + 14 + tip.offsetHeight > innerHeight ? clientY - tip.offsetHeight - 10 : clientY + 14;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}
$('rows').onmousemove = $('detail').onmousemove = $('summary').onmousemove = event => {
  const target = event.target.closest('[data-tip]');
  if (!target) return hideTip();
  showTip(target, event.clientX, event.clientY);
};
$('rows').onmouseleave = $('detail').onmouseleave = $('summary').onmouseleave = hideTip;
// The arrow keys move focus between the coverage heatmap's cells, so a focused cell shows its tip below it.
$('detail').addEventListener('focusin', event => {
  const target = event.target.closest?.('.heatmap [data-tip]');
  if (!target) return;
  const box = target.getBoundingClientRect();
  showTip(target, box.left, box.bottom - 6);
});
$('detail').addEventListener('focusout', event => { if (event.target.closest?.('.heatmap [data-tip]')) hideTip(); });

// Each dataset's histogram as an outline, on the buckets they share.
function drawOverlay(svg) {
  const {series, format} = charts[svg.dataset.chart];
  const width = svg.clientWidth, height = 150, bottom = height - 18, top = 16;
  if (!width) return;
  const low = Math.min(...series.map(item => Math.min(...item.histogram.counts.keys())));
  const high = Math.max(...series.map(item => item.histogram.top));
  const edges = bucketEdges(high).filter(edge => edge >= low && edge <= high);
  const buckets = edges.slice(0, -1).map((edge, i) => ({edge, next: edges[i + 1],
    values: series.map(item => { const n = item.histogram.counts.get(edge) || 0; return {n, value: share(n, item.histogram.total)}; })}));
  const most = Math.max(...buckets.flatMap(b => b.values.map(v => v.value))) || 1;
  const step = width / buckets.length, y = value => bottom - value / most * (bottom - top);
  let out = '<text x="0" y="10">' + esc(percent(most)) + '</text>';
  series.forEach((item, k) => {
    let path = 'M0 ' + bottom;
    buckets.forEach((b, i) => { path += 'L' + i * step + ' ' + y(b.values[k].value) + 'L' + (i + 1) * step + ' ' + y(b.values[k].value); });
    out += '<path d="' + path + 'L' + width + ' ' + bottom + '" fill="none" stroke="' + item.color + '" stroke-width="2" stroke-linejoin="round"/>';
  });
  out += '<line x1="0" x2="' + width + '" y1="' + bottom + '" y2="' + bottom + '" stroke="var(--line)"/>';
  const ticks = [0, buckets.length];
  if (buckets.length > 3 && width > 220) ticks.splice(1, 0, Math.round(buckets.length / 2));
  ticks.forEach((i, k) => out += '<text x="' + i * step + '" y="' + (height - 4) + '" text-anchor="' + (k === 0 ? 'start' : k === ticks.length - 1 ? 'end' : 'middle') + '">' + esc(format(edges[i])) + '</text>');
  buckets.forEach((b, i) => {
    const label = b.next - b.edge === 1 ? whole.format(b.edge) : whole.format(b.edge) + '–' + whole.format(b.next - 1);
    const tip = label + series.map((item, k) => '\n' + item.name + ': ' + whole.format(b.values[k].n) + ' (' + tenth.format(b.values[k].value) + '%)').join('');
    out += '<rect x="' + i * step + '" y="0" width="' + step + '" height="' + bottom + '" fill="transparent" data-tip="' + esc(tip) + '"/>';
  });
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  svg.innerHTML = out;
}
