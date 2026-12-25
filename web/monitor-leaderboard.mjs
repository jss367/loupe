import {safeHref} from './overview-flow.mjs';
import {showMonitors} from './comparison-ui.mjs';

function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

// Assessment vectors follow the board's single, ordered record list.
function comparable(row, records) {
  return Array.isArray(records) && records.length > 0 && Array.isArray(row.scores)
    && row.scores.length === records.length && row.scores.every(Number.isFinite);
}

function showPair(board, first, second) {
  const judges = [first, second].map(row => ({
    name: row.name,
    assessments: Object.fromEntries(board.records.map((record, index) => [record.id, {score:row.scores[index]}]))
  }));
  // Leaderboard records carry only an ID, so the shared comparison UI names them by it.
  const records = board.records.map(record => ({...record, title:record.title ?? record.id}));
  showMonitors({records, judges, positive:board.positive, negative:board.negative,
    readRecord:null, openRecord:null});
}

export function renderLeaderboard(container, work) {
  container.replaceChildren();
  const boards = work.flatMap(item => Array.isArray(item.monitor_boards) ? item.monitor_boards : []);
  container.hidden = !boards.length;
  if (!boards.length) return;
  container.append(element('summary', 'Monitor leaderboard'));
  if (location.hash === '#' + container.id) container.open = true;
  for (const board of boards) {
    if (!board?.title || !Array.isArray(board.rows)) continue;
    const section = element('section');
    section.append(element('h3', board.title), element('p', board.protocol || ''));
    const grid = element('table');
    const header = grid.createTHead().insertRow();
    for (const label of ['Monitor configuration', board.metric, 'Paired change', 'Evidence']) header.append(element('th', label));
    const body = grid.createTBody();
    const rows = board.rows.filter(row => row?.name && Number.isFinite(row.value))
      .sort((a, b) => board.better === 'lower' ? a.value - b.value : b.value - a.value);
    for (const row of rows) {
      const line = body.insertRow();
      const name = element('th', row.name);
      name.scope = 'row';
      line.append(name);
      line.insertCell().textContent = [String(row.value), row.interval].filter(Boolean).join(' ');
      line.insertCell().textContent = row.change || '—';
      const evidence = line.insertCell();
      const href = safeHref(row.source);
      if (href) {
        const link = element('a', 'Report');
        link.href = href;
        evidence.append(link);
      }
      const other = rows.find(candidate => candidate !== row && candidate.name === row.compare_to);
      if (other && comparable(row, board.records) && comparable(other, board.records)) {
        const compare = element('button', 'Compare monitors');
        compare.onclick = () => showPair(board, row, other);
        evidence.append(compare);
      }
    }
    section.append(grid);
    container.append(section);
  }
}
