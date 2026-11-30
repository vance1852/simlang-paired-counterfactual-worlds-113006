import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("两个解释同旅行量但给不同的阈值断言。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.notEqual(records.hypotheses[0].grip,records.hypotheses[1].grip);
  assert.equal(records.events[1].travel,records.events[2].travel);
});
