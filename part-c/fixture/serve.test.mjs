import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import test from 'node:test';
import { staffRows } from './surface.mjs';

test('fixture staff surface reports only assigned or acknowledged tasks as actionable', () => {
  const state = {
    tables: [{table_id: 'tbl_01', label: 'T1'}],
    tasks: [
      {task_id: 'one', table_id: 'tbl_01', assignee_staff_id: 'a', status: 'assigned'},
      {task_id: 'two', table_id: 'tbl_01', assignee_staff_id: 'b', status: 'acknowledged'},
      {task_id: 'three', table_id: 'tbl_01', assignee_staff_id: 'b', status: 'completed'},
    ],
  };
  assert.deepEqual(staffRows(state, 'b').map(({task_id, table_label, actionable}) =>
    ({task_id, table_label, actionable})), [
    {task_id: 'two', table_label: 'T1', actionable: true},
    {task_id: 'three', table_label: 'T1', actionable: false},
  ]);
});

test('fixture staff and operator module parses as browser JavaScript', async () => {
  const html = await readFile(new URL('view.html', import.meta.url), 'utf8');
  const script = html.match(/<script type="module">([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script.replace(/^\s*import [^\n]+\n/, '')));
});
