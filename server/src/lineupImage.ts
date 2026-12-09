/**
 * Пятёрки двух цветов показываем парами, один состав — на площадке.
 * SVG → PNG через resvg, шрифт DejaVu (кириллица) из npm.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';

const require = createRequire(import.meta.url);
const fontDir = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
export const FONTS = ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf', 'DejaVuSansCondensed.ttf', 'DejaVuSansCondensed-Bold.ttf'].map((f) =>
  path.join(fontDir, f),
);
export const LOGO = `data:image/png;base64,${readFileSync(path.resolve(import.meta.dirname, '../../shared/public/logo.png')).toString('base64')}`;

export interface Slot {
  user_id: number;
  team: string; // '' | dark | light
  line: number; // 0 — вратари
  slot: string; // LW C RW LD RD G1 G2
  name: string; // «Никита К.»
  number: number | null;
}

const W = 1600;
const H = 960;
const TOP = 110; // площадка начинается ниже шапки
const RINK_H = 820;
const CY = TOP + RINK_H / 2;
const LINE_COLORS = ['#2b88cf', '#1f9d6b', '#e0a21b', '#8a4fd8'];
const GOLD = '#f5b700';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Разметка катка: борта, синие и красные линии, круги вбрасывания, ворота, логотип в центре. */
function rink() {
  const x0 = 40;
  const x1 = W - 40;
  const y0 = TOP;
  const y1 = TOP + RINK_H;
  const goalX = [x0 + 90, x1 - 90];
  const blue = [W / 2 - 250, W / 2 + 250];
  const circles = [
    [x0 + 270, CY - 210],
    [x0 + 270, CY + 210],
    [x1 - 270, CY - 210],
    [x1 - 270, CY + 210],
  ];
  return `
  <defs>
    <clipPath id="ice"><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${RINK_H}" rx="170"/></clipPath>
    <linearGradient id="iceg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f7fbfe"/><stop offset="1" stop-color="#e8f1f8"/>
    </linearGradient>
  </defs>
  <rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${RINK_H}" rx="170" fill="url(#iceg)"/>
  <g clip-path="url(#ice)" fill="none">
    ${goalX.map((x) => `<line x1="${x}" y1="${y0}" x2="${x}" y2="${y1}" stroke="#e05555" stroke-width="3" opacity=".7"/>`).join('')}
    ${blue.map((x) => `<rect x="${x - 7}" y="${y0}" width="14" height="${RINK_H}" fill="#2b88cf" opacity=".85"/>`).join('')}
    <rect x="${W / 2 - 6}" y="${y0}" width="12" height="${RINK_H}" fill="#e05555" opacity=".8"/>
    <circle cx="${W / 2}" cy="${CY}" r="96" stroke="#2b88cf" stroke-width="4"/>
    ${circles.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="86" stroke="#e05555" stroke-width="3" opacity=".55"/><circle cx="${x}" cy="${y}" r="7" fill="#e05555" opacity=".6"/>`).join('')}
    <path d="M ${goalX[0]} ${CY - 46} A 46 46 0 0 1 ${goalX[0]} ${CY + 46} Z" fill="#9fd0f2" opacity=".55" stroke="#e05555" stroke-width="2"/>
    <path d="M ${goalX[1]} ${CY - 46} A 46 46 0 0 0 ${goalX[1]} ${CY + 46} Z" fill="#9fd0f2" opacity=".55" stroke="#e05555" stroke-width="2"/>
    <rect x="${goalX[0] - 22}" y="${CY - 22}" width="22" height="44" fill="#e05555" opacity=".35"/>
    <rect x="${goalX[1]}" y="${CY - 22}" width="22" height="44" fill="#e05555" opacity=".35"/>
  </g>
  <image href="${LOGO}" x="${W / 2 - 78}" y="${CY - 78}" width="156" height="156" opacity=".22"/>
  <rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${RINK_H}" rx="170" fill="none" stroke="#0d1f2d" stroke-width="10"/>`;
}

interface CardOpts {
  english: boolean;
  x: number; // центр
  y: number; // центр
  w: number;
  label: string;
  rows: { line: number; name: string; number: number | null; me: boolean }[];
  dark: boolean;
}

/** Карточка позиции: заголовок «ЛН» и строки звеньев с цветной цифрой. */
function card({ x, y, w, label, rows, dark, english }: CardOpts) {
  const rowH = 40;
  const headH = 34;
  const h = headH + Math.max(1, rows.length) * rowH + 8;
  const left = x - w / 2;
  const top = y - h / 2;
  const bg = dark ? '#0d1f2d' : '#ffffff';
  const fg = dark ? '#ffffff' : '#0d1f2d';
  const sub = dark ? '#8fb3cc' : '#6f8696';
  const body = rows.length
    ? rows
        .map((r, i) => {
          const ry = top + headH + i * rowH;
          const color = r.line === 0 ? '#5b6b78' : LINE_COLORS[(r.line - 1) % LINE_COLORS.length];
          return `
      ${r.me ? `<rect x="${left + 6}" y="${ry + 2}" width="${w - 12}" height="${rowH - 4}" rx="10" fill="${GOLD}"/>` : ''}
      <circle cx="${left + 26}" cy="${ry + rowH / 2}" r="13" fill="${color}"/>
      <text x="${left + 26}" y="${ry + rowH / 2 + 6}" font-family="DejaVu Sans" font-weight="bold" font-size="16" fill="#fff" text-anchor="middle">${r.line === 0 ? (english ? 'G' : 'В') : r.line}</text>
      <text x="${left + 48}" y="${ry + rowH / 2 + 7}" font-family="DejaVu Sans Condensed" font-weight="bold" font-size="21" fill="${r.me ? '#0d1f2d' : fg}">${esc(cut(r.name, 15))}</text>
      ${r.number != null ? `<text x="${left + w - 12}" y="${ry + rowH / 2 + 6}" font-family="DejaVu Sans Condensed" font-size="16" fill="${r.me ? '#0d1f2d' : sub}" text-anchor="end">#${r.number}</text>` : ''}`;
        })
        .join('')
    : `<text x="${x}" y="${top + headH + 26}" font-family="DejaVu Sans" font-size="18" fill="${sub}" text-anchor="middle">—</text>`;
  return `
  <g>
    <rect x="${left}" y="${top + 4}" width="${w}" height="${h}" rx="16" fill="#0d1f2d" opacity=".18"/>
    <rect x="${left}" y="${top}" width="${w}" height="${h}" rx="16" fill="${bg}" stroke="${dark ? '#0d1f2d' : '#c9d8e3'}" stroke-width="2"/>
    <text x="${left + 16}" y="${top + 24}" font-family="DejaVu Sans" font-weight="bold" font-size="15" letter-spacing="2" fill="${sub}">${esc(label)}</text>
    ${body}
  </g>`;
}

const POS_LABEL: Record<string, string> = { LW: 'ЛЕВЫЙ НАП.', C: 'ЦЕНТР', RW: 'ПРАВЫЙ НАП.', LD: 'ЛЕВЫЙ ЗАЩ.', RD: 'ПРАВЫЙ ЗАЩ.', G: 'ВРАТАРИ' };

/**
 * Расстановка одной команды в своей половине. side = 'left' — защищает левые ворота и атакует вправо.
 * Если смотреть сверху и команда атакует вправо, её левый фланг — сверху.
 */
function teamSide(slots: Slot[], side: 'left' | 'right', dark: boolean, english: boolean, highlight?: number) {
  const labels = english ? { LW: 'LEFT WING', C: 'CENTER', RW: 'RIGHT WING', LD: 'LEFT DEFENSE', RD: 'RIGHT DEFENSE', G: 'GOALIES' } : POS_LABEL;
  const mirror = (x: number) => (side === 'left' ? x : W - x);
  const flip = (y: number) => (side === 'left' ? y : 2 * CY - y); // у команды справа левый фланг снизу
  const rowsFor = (pos: string) =>
    slots
      .filter((s) => (pos === 'G' ? s.line === 0 : s.slot === pos && s.line > 0))
      .sort((a, b) => a.line - b.line || a.slot.localeCompare(b.slot))
      .map((s) => ({ line: s.line, name: s.name, number: s.number, me: s.user_id === highlight }));
  return [
    card({ x: mirror(185), y: CY, w: 230, english, label: labels.G, rows: rowsFor('G'), dark }),
    card({ x: mirror(398), y: flip(CY - 165), w: 240, english, label: labels.LD, rows: rowsFor('LD'), dark }),
    card({ x: mirror(398), y: flip(CY + 165), w: 240, english, label: labels.RD, rows: rowsFor('RD'), dark }),
    card({ x: mirror(650), y: flip(CY - 245), w: 240, english, label: labels.LW, rows: rowsFor('LW'), dark }),
    card({ x: mirror(650), y: CY, w: 240, english, label: labels.C, rows: rowsFor('C'), dark }),
    card({ x: mirror(650), y: flip(CY + 245), w: 240, english, label: labels.RW, rows: rowsFor('RW'), dark }),
  ].join('');
}

export interface LineupImageInput {
  english?: boolean;
  title: string; // «ТРЕНИРОВКА · ЧТ 21 НОЯБРЯ · 21:30»
  slots: Slot[];
  highlightUserId?: number;
  opponent?: string | null; // для игры одним составом — подпись справа
}

const jerseyOutline = 'M-18,-35 L-32,-31 Q-38,-29 -42,-21 L-52,6 -39,13 -28,0 -27,35 Q0,40 27,35 L28,0 39,13 52,6 42,-21 Q38,-29 32,-31 L18,-35 Q0,-29 -18,-35 Z';
const jerseyPositions = [
  { slot: 'LW', ru: 'ЛН', x: 94, y: 77 },
  { slot: 'C', ru: 'Ц', x: 270, y: 77 },
  { slot: 'RW', ru: 'ПН', x: 446, y: 77 },
  { slot: 'LD', ru: 'ЛЗ', x: 174, y: 222 },
  { slot: 'RD', ru: 'ПЗ', x: 366, y: 222 },
] as const;

function jersey(player: Slot | undefined, dark: boolean, position: string) {
  if (!player) return `<path d="${jerseyOutline}" fill="#f3f8fa" stroke="#a9beca" stroke-width="2" stroke-dasharray="4 4"/>
    <text y="9" font-size="22" fill="#738c9b">${position}</text>`;
  const stripe = dark ? '#93c6db' : '#3c718a';
  return `<path d="${jerseyOutline}" fill="${dark ? '#19364a' : '#fff'}" stroke="${dark ? '#132c3c' : '#647e90'}" stroke-width="2.5" stroke-linejoin="round"/>
    <g clip-path="url(#jersey)" fill="none">
      <path d="M-54,-7 L-33,4 M34,4 L54,-7 M-29,25 Q0,31 29,25" stroke="${stripe}" stroke-width="6"/>
      <path d="M-54,-2 L-34,9 M34,9 L54,-2 M-29,31 Q0,37 29,31" stroke="${dark ? '#e7f3fa' : '#8cbcd2'}" stroke-width="2"/>
    </g>
    <path d="M-15,-32 Q-10,-21 0,-19 Q11,-22 15,-32" fill="none" stroke="${stripe}" stroke-width="4"/>
    <text y="18" font-size="35" fill="${dark ? '#fff' : '#142d40'}">${player.number ?? ''}</text>`;
}

/** Локальные координаты одной пятёрки: три нападающих сверху, два защитника ниже. */
function jerseyPanel(skaters: Slot[], dark: boolean, english: boolean, highlight?: number) {
  const players = jerseyPositions.map(({ slot, ru, x, y }) => {
    const player = skaters.find((s) => s.slot === slot);
    const position = english ? slot : ru;
    const name = cut(player?.name ?? '', 16);
    const nameSize = name.length > 12 ? 18 : name.length > 10 ? 21 : 24;
    return `<g transform="translate(${x} ${y})" text-anchor="middle">
      <g transform="scale(${player ? 1.16 : 0.84})">${jersey(player, dark, position)}</g>
      ${player ? `
        ${player.user_id === highlight ? `<rect x="-85" y="47" width="170" height="32" rx="9" fill="${GOLD}"/>` : ''}
        <svg x="-86" y="46" width="172" height="35" overflow="hidden"><text x="86" y="25" font-size="${nameSize}">${esc(name)}</text></svg>
        <text y="94" font-size="17" fill="#456375">${position}</text>` : ''}
    </g>`;
  });
  return `<rect width="540" height="342" rx="22" fill="#f6fbfd" stroke="#c2d3dd" stroke-width="2"/>
    <path d="M2,180 H538" stroke="#a8c9db" stroke-width="3" opacity=".45"/>
    <g stroke="#d6a9a9" opacity=".33" stroke-width="2" fill="none">
      <circle cx="122" cy="240" r="62"/><circle cx="414" cy="240" r="62"/>
      <path d="M4,315 H536"/><path d="M240,315 a30,30 0 0 1 60,0" fill="#cee4ed"/>
    </g>${players.join('')}`;
}

function pairedLinesSvg({ slots, title, english = false, highlightUserId }: LineupImageInput) {
  const lines = [...new Set(slots.map((s) => s.line).filter((line) => line > 0))].sort((a, b) => a - b);
  const teams = [
    { key: 'dark', x: 34, label: english ? 'DARK' : 'ТЁМНЫЕ' },
    { key: 'light', x: 594, label: english ? 'LIGHT' : 'СВЕТЛЫЕ' },
  ];
  const headers: string[] = [];
  const panels: string[] = [];
  let goalieRows = 0;
  for (const team of teams) {
    const dark = team.key === 'dark';
    const roster = slots.filter((s) => s.team === team.key);
    headers.push(`<g transform="translate(${team.x} 115)">
      <rect width="540" height="48" rx="15" fill="${dark ? '#142d40' : '#fff'}" stroke="${dark ? '#142d40' : '#bbced9'}" stroke-width="2"/>
      <text x="270" y="33" font-size="24" letter-spacing="2" text-anchor="middle" fill="${dark ? '#fff' : '#142d40'}">${team.label}</text>
    </g>`);
    lines.forEach((line, i) => {
      const skaters = roster.filter((s) => s.line === line);
      panels.push(`<g transform="translate(${team.x} ${224 + 410 * i})">${jerseyPanel(skaters, dark, english, highlightUserId)}</g>`);
    });
    const goalies = roster.filter((s) => s.line === 0).sort((a, b) => a.slot.localeCompare(b.slot));
    goalieRows = Math.max(goalieRows, goalies.length);
    goalies.forEach((player, i) => {
      const top = 228 + lines.length * 410 + i * 98;
      panels.push(`<g transform="translate(${team.x} ${top})">
        <rect width="540" height="86" rx="19" fill="${dark ? '#e3edf2' : '#fafdff'}" stroke="#c2d3dd" stroke-width="2"/>
        <g transform="translate(62 43) scale(.83)" text-anchor="middle">${jersey(player, dark, english ? 'G' : 'ВР')}</g>
        ${player.user_id === highlightUserId ? `<rect x="118" y="20" width="405" height="48" rx="9" fill="${GOLD}"/>` : ''}
        <text x="132" y="55" font-size="31">${esc(cut(player.name, 19))}</text>
      </g>`);
    });
  }
  const headings = lines.map((line, i) => `<text x="34" y="${209 + 410 * i}" font-size="33">${english ? 'Line ' + line : line + '-я пятёрка'}</text>
    <path d="M280,${199 + 410 * i} h854" stroke="#c4d4de" stroke-width="2"/>`);
  if (goalieRows) headings.push(`<text x="34" y="${208 + lines.length * 410}" font-size="32">${english ? 'Goaltenders' : 'Вратари'}</text>`);
  const height = goalieRows ? 246 + lines.length * 410 + goalieRows * 98 : 186 + lines.length * 410;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1168" height="${height}" font-family="DejaVu Sans Condensed" font-weight="bold" fill="#142d40">
    <defs><clipPath id="jersey"><path d="${jerseyOutline}"/></clipPath></defs>
    <rect width="100%" height="100%" fill="#eaf1f5"/>
    <image href="${LOGO}" x="34" y="18" width="78" height="78"/>
    <text x="128" y="56" font-size="43">${english ? 'Lineups' : 'Пятёрки'}</text>
    <text x="130" y="87" font-size="24" font-weight="normal" fill="#456375">${esc(title)}</text>
    ${headers.join('')}${headings.join('')}${panels.join('')}
  </svg>`;
}

function singleTeamSvg(input: LineupImageInput) {
  const body = teamSide(input.slots, 'left', true, !!input.english, input.highlightUserId);
  const opponent = input.opponent
    ? `<text x="${W - 420}" y="${CY - 10}" font-family="DejaVu Sans" font-size="26" fill="#6f8696" text-anchor="middle">${input.english ? 'opponent' : 'соперник'}</text>
       <text x="${W - 420}" y="${CY + 36}" font-family="DejaVu Sans" font-weight="bold" font-size="40" fill="#0d1f2d" text-anchor="middle">${esc(cut(input.opponent, 22))}</text>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="#eef3f7"/>
    <image href="${LOGO}" x="40" y="14" width="80" height="80"/>
    <text x="136" y="52" font-family="DejaVu Sans" font-weight="bold" font-size="34" fill="#0d1f2d">${input.english ? 'LINEUPS' : 'ПЯТЁРКИ'}</text>
    <text x="136" y="86" font-family="DejaVu Sans" font-size="22" fill="#4a6273">${esc(input.title)}</text>
    ${rink()}${body}${opponent}
  </svg>`;
}

export function renderLineupPng(input: LineupImageInput): Buffer {
  const split = input.slots.some((s) => s.team === 'dark' || s.team === 'light');
  const svg = split ? pairedLinesSvg(input) : singleTeamSvg(input);
  return new Resvg(svg, {
    font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'DejaVu Sans' },
  })
    .render()
    .asPng();
}
