import test from 'node:test';
import assert from 'node:assert/strict';
import { Resvg } from '@resvg/resvg-js';
import { renderLineupPng, type Slot } from '../src/lineupImage.ts';

const slots: Slot[] = [
  { user_id: 1, team: 'dark', line: 1, slot: 'RD', name: 'Андрей Т.', number: 4 },
  { user_id: 2, team: 'light', line: 1, slot: 'RD', name: 'Юрий Н.', number: 16 },
  { user_id: 3, team: 'dark', line: 2, slot: 'LW', name: 'Антон К.', number: 7 },
  { user_id: 4, team: 'light', line: 2, slot: 'LW', name: 'Олег А.', number: 10 },
  { user_id: 5, team: 'light', line: 0, slot: 'G2', name: 'Пётр Д.', number: 1 },
];

// Проверяем сам PNG, который получит игрок: находим золотую подсветку его места.
function highlight(id: number, lineup = slots) {
  const png = renderLineupPng({ slots: lineup, title: 'Тренировка', highlightUserId: id });
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><image width="${w}" height="${h}" href="data:image/png;base64,${png.toString('base64')}"/></svg>`;
  const pixels = new Resvg(svg).render().pixels;
  let left = w, top = h, right = -1, bottom = -1;
  for (let y = 0; y < h; y += 4) {
    for (let x = 0; x < w; x += 4) {
      const i = (y * w + x) * 4;
      if (pixels[i] !== 245 || pixels[i + 1] !== 183 || pixels[i + 2] !== 0) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  assert.ok(right >= left, 'на изображении есть персональная подсветка');
  return { left, right, top, bottom };
}

test('пятёрки одного номера стоят рядом, следующая пара ниже, вратари отдельно', () => {
  const [dark1, light1, dark2, light2, goalie] = slots.map((s) => highlight(s.user_id));
  assert.equal(dark1.top, light1.top, 'первая пятёрка обоих цветов на одном уровне');
  assert.ok(dark1.right < light1.left);
  assert.equal(dark2.top, light2.top);
  assert.ok(dark2.right < light2.left);
  assert.ok(dark1.bottom < dark2.top, 'вторая пара начинается после первой');
  assert.ok(light2.bottom < goalie.top);
});

test('три нападающих на одном уровне, защитники ниже; игрок без номера занимает своё место', () => {
  const lineup = ['LW', 'C', 'RW', 'LD', 'RD'].map((slot, i) => ({
    user_id: i + 1, team: 'dark', line: 4, slot, name: 'Игрок', number: null,
  }));
  const [lw, c, rw, ld, rd] = lineup.map((s) => highlight(s.user_id, lineup));
  assert.equal(lw.top, c.top);
  assert.equal(c.top, rw.top);
  assert.ok(lw.right < c.left && c.right < rw.left);
  assert.ok(c.bottom < ld.top);
  assert.equal(ld.top, rd.top);
  assert.ok(ld.right < rd.left);
});
