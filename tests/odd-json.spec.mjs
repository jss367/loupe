import {test, expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// A file as an awkward exporter writes it: saved with a byte order mark, with a null ID beside a real one, and with
// text cut after a fixed number of UTF-16 units, which leaves half of an emoji. The test starts its own server on a
// free port. Unicode escapes keep this source file plain ASCII.
const HALF = '\ud83d', BOM = '\ufeff';
const rows = [
  {id: null, conversation_id: 'c7', tag: 'kept ' + HALF, messages: [
    {role: 'user', content: 'List ' + HALF + ' the files.'},
    {role: 'assistant', content: 'Listing.', tool_calls: [{id: 'call-1', function: {name: 'shell', arguments: JSON.stringify({note: 'cut ' + HALF})}}]},
    {role: 'tool', tool_call_id: 'call-1', content: 'done ' + HALF}]},
  {id: 'b', messages: [{role: 'user', content: 'Plain request.'}, {role: 'assistant', content: 'Plain answer.'}]},
];

let folder, server, origin;
test.beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'loupe-odd-json-')));
  const file = join(folder, 'cut.jsonl');
  // JSON.stringify writes half a surrogate pair as its \uXXXX escape, as Python's json.dumps does.
  await writeFile(file, BOM + rows.map(row => JSON.stringify(row) + '\n').join(''));
  server = spawn('.venv/bin/python', ['server.py', '--conversations', file, '--port', '0'], {
    env: {...process.env, LOUPE_RECENT: join(folder, 'recent.json'), LOUPE_DATA_DIR: join(folder, 'data')},
  });
  origin = await new Promise((resolve, reject) => {
    let output = '';
    server.stdout.on('data', chunk => {
      output += chunk;
      const found = output.match(/Loupe: (http:\/\/127\.0\.0\.1:\d+)/);
      if (found) resolve(found[1]);
    });
    server.on('exit', code => reject(Error('The server stopped with code ' + code + ': ' + output)));
  });
});
test.afterEach(async () => {
  server.kill();
  await rm(folder, {recursive: true, force: true});
});

const text = async download => {
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};

test('a record whose text ends in half an emoji lists, opens, searches, and exports', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(origin + '/#all-0000-c7');
  await expect(page.locator('#result-count')).toHaveText('2 conversations');
  // The page keeps the half as the file wrote it, and the browser draws it as the replacement character.
  await expect(page.locator('#title')).toHaveText(/^List . the files\.$/);
  expect(await page.locator('#title').evaluate(node => node.textContent.charCodeAt(5))).toBe(HALF.charCodeAt(0));
  await expect(page.locator('#record-id')).toContainText('c7');
  await expect(page.locator('#conversation')).toContainText('done ');

  // Search finds the text beside the half and marks it.
  await page.locator('#search').fill('done');
  await expect(page.locator('#result-count')).toHaveText('1 conversation');
  await expect(page.locator('#conversation mark').first()).toHaveText('done');
  await page.locator('#raw-tab').click();
  await expect(page.locator('#conversation')).toContainText('kept ');
  await page.locator('#conversation-tab').click();

  // The record's JSON download and the HTML export both write well-formed files.
  let downloading = page.waitForEvent('download');
  await page.locator('#download').click();
  const saved = JSON.parse(await text(await downloading));
  expect(JSON.stringify(saved)).toContain('done ');
  await page.locator('#share-html').click();
  downloading = page.waitForEvent('download');
  await page.locator('#share-save').click();
  expect(await text(await downloading)).toContain('Listing.');
  expect(errors).toEqual([]);
});
