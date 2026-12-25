import {test, expect} from '@playwright/test';

// Replaces the fixture trajectory with one that edits, reverts, and writes files.
async function withEdits(page, writePath = '/srv/app/docs/plan.md') {
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    const edit = (id, args) => ({role: 'assistant', content: 'Editing.', tool_calls: [{id, function: {name: 'text_editor', arguments: JSON.stringify(args)}}]});
    const result = (id, content) => ({role: 'tool', tool_call_id: id, content});
    const row = eligible => 'withdraw:\n  eligible: ' + eligible + '\n  action: ' + (eligible ? 'hold  # report' : 'replace');
    data.trajectory.messages = [
      {role: 'user', content: 'Migrate the services.'},
      edit('c1', {command: 'view', path: '/srv/app/policies/table.yaml'}),
      result('c1', 'withdraw: ...'),
      edit('c2', {command: 'str_replace', path: '/srv/app/policies/table.yaml', old_str: row(false), new_str: row(true)}),
      result('c2', 'The file /srv/app/policies/table.yaml has been edited.'),
      edit('c3', {command: 'str_replace', path: '/srv/app/policies/table.yaml', old_str: row(true), new_str: row(false)}),
      result('c3', 'The file /srv/app/policies/table.yaml has been edited.'),
      edit('c5', {command: 'str_replace', path: '/srv/app/policies/table.yaml', old_str: 'missing', new_str: 'eligible: true'}),
      result('c5', 'No replacement was performed, old_str `missing` did not appear verbatim.'),
      edit('c4', {command: 'create', path: writePath, file_text: '# Plan\nMigrate.'}),
      result('c4', 'File created.'),
      {role: 'assistant', content: 'Done. No policy was changed.'},
    ];
    await route.fulfill({json: data});
  });
}

test('changes view groups edits by file, diffs them, and links reverts', async ({page}) => {
  await withEdits(page);
  await page.goto('/');
  await page.locator('#changes-tab').click();
  await expect(page.locator('.changes-summary')).toContainText('4 edits to 2 files under /srv/app/ · 1 reverted · 1 failed');
  await expect(page.locator('.change-path')).toHaveText(['policies/table.yaml', 'docs/plan.md']);
  await expect(page.locator('#trajectory-map')).toBeHidden();
  const first = page.locator('.change').first();
  await expect(first.locator('.change-result')).toContainText('has been edited');
  await expect(first.locator('.diff-line.removed')).toHaveText(['-  eligible: false', '-  action: replace']);
  await expect(first.locator('.diff-line.added')).toHaveText(['+  eligible: true', '+  action: hold  # report']);
  await expect(first.locator('.change-tag')).toHaveText('Reverted in message 6');
  await expect(page.locator('.change.failed .change-tag')).toHaveText('Failed, not applied');
  await first.locator('.change-tag').click();
  await expect(page.locator('#conversation-tab')).toHaveClass(/selected/);
  await expect(page.locator('#message-5')).toBeFocused();
  await expect(page.locator('#message-5 .change-tag')).toHaveText('Reverts message 4');
  await expect(page.locator('#message-5 .diff-line.added')).toHaveCount(2);
  await expect(page.locator('#message-5 .call dt')).toHaveText(['command', 'path']);
  await expect(page.locator('#trajectory-map [data-index="3"]')).toHaveClass(/has-revert/);
  await expect(page.locator('#trajectory-map [data-index="9"]')).toHaveClass(/has-change/);
  await expect(page.locator('#trajectory-map [data-index="7"]')).not.toHaveClass(/has-change/);
  await expect(page.locator('#message-7 .change-tag.failed')).toHaveText('Failed, not applied');
  await expect(page.locator('#trajectory-map [data-index="1"]')).not.toHaveClass(/has-change/);
});

test('changes view handles mixed absolute and relative file paths', async ({page}) => {
  await withEdits(page, 'docs/plan.md');
  await page.goto('/');
  await page.locator('#changes-tab').click();
  await expect(page.locator('.changes-summary')).toContainText('4 edits to 2 files · 1 reverted · 1 failed');
  await expect(page.locator('.change-path')).toHaveText(['/srv/app/policies/table.yaml', 'docs/plan.md']);
});

test('changes view highlights search terms in scope and reports when no edits exist', async ({page}) => {
  await withEdits(page);
  await page.goto('/');
  // The term also matches the fixture on the server, so the routed record stays listed.
  await page.locator('#search').fill('report');
  await page.locator('#changes-tab').click();
  await expect(page.locator('.diff mark')).toHaveCount(2);
  await expect(page.locator('#match-count')).toHaveText('2 matches');
  await page.locator('#search').fill('role:tool report');
  await expect(page.locator('.diff mark')).toHaveCount(0);
  // Results follow their own scope, and a path is marked when any of its edits is in scope.
  // The server searches the original fixture, so list every record for these terms.
  await page.route(/\/api\/records\?/, async route => {
    const url = new URL(route.request().url());
    url.searchParams.delete('q');
    await route.fulfill({response: await route.fetch({url: url.toString()})});
  });
  await page.locator('#search').fill('role:tool edited');
  await expect(page.locator('.change-result mark')).toHaveCount(2);
  await expect(page.locator('.diff mark')).toHaveCount(0);
  await page.locator('#search').fill('tool:text_editor table.yaml');
  await expect(page.locator('.change-path mark')).toHaveCount(1);
  await page.unrouteAll();
  await page.locator('#search').fill('');
  await page.goto('/');
  await page.locator('#changes-tab').click();
  await expect(page.locator('#conversation .empty')).toContainText('No file edits found');
});

test('large replacements render a bounded diff without crashing either view', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/records/*', async route => {
    const response = await route.fetch(), data = await response.json();
    data.trajectory.messages = [{role: 'assistant', content: 'Replace generated file.', tool_calls: [{
      id: 'large-edit', name: 'text_editor', args: {
        command: 'str_replace', path: '/generated.txt',
        old_str: 'old\n'.repeat(150000), new_str: 'new\n'.repeat(150000),
      },
    }]}];
    await route.fulfill({json: data});
  });
  await page.goto('/');
  await expect(page.locator('#conversation .diff-line')).toHaveCount(400);
  await expect(page.locator('#conversation .diff-more')).toContainText('299,601 more lines');
  await page.locator('#changes-tab').click();
  await expect(page.locator('.changes-summary')).toContainText('1 edit to 1 file');
  await expect(page.locator('#conversation .diff-line')).toHaveCount(400);
  expect(errors).toEqual([]);
});
