import test from 'node:test';
import assert from 'node:assert/strict';
test('список сортируется по видимой фамилии, без фамилии — по имени', async () => {
  const { rosterName, compareRoster } = await import('./roster.ts');
  const rows = [
    { first_name: 'Алексей', last_name: 'Вайман' },
    { first_name: 'Богдан', last_name: null },
    { first_name: 'Ян', last_name: 'Акимов' },
  ];
  assert.deepEqual(rows.sort(compareRoster).map(rosterName), ['Акимов Ян', 'Богдан', 'Вайман Алексей']);
});
