import {hasPromptHistory, promptHistory} from './prompt-history.mjs';

// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);

async function showWork(id) {
  const response = await fetch('/oversight-work.json');
  if (!response.ok) throw Error('Could not load the Oversight work index.');
  const item = (await response.json()).find(entry => entry?.id === id);
  if (!item) throw Error('This work item is no longer in the Oversight index.');
  const section = $('histories');
  section.hidden = false;
  const heading = document.createElement('h3');
  heading.textContent = item.title;
  section.append(heading);
  const notes = item.annotations.filter(hasPromptHistory);
  if (!notes.length) section.append('This work item has no recorded prompt revisions.');
  for (const note of notes) {
    const label = document.createElement('p');
    label.textContent = note.summary;
    const history = promptHistory(note.prompt_history);
    history.open = notes.length === 1;
    section.append(label, history);
  }
}

if (query.has('work')) {
  showWork(query.get('work')).catch(error => { $('error').textContent = error.message; });
}

$('open').onclick = () => $('files').click();
$('files').onchange = async () => {
  const files = Array.from($('files').files);
  if (!files.length) return;
  $('open').disabled = true;
  $('error').textContent = '';
  try {
    const listing = files.map(({name, size}) => ({name, size}));
    const response = await fetch('/api/open-prompts', {method: 'POST', body: new Blob(files),
      headers: {'X-Loupe-Open': '1', 'X-Loupe-Files': encodeURIComponent(JSON.stringify(listing))}});
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    location.assign(result.url);
  } catch (error) {
    $('error').textContent = error.message;
  } finally {
    $('files').value = '';
    $('open').disabled = false;
  }
};
