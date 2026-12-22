// „✓ Готово“ на КП карта се брои като толкова задачи, колкото видеа има разписани в нея.
jest.mock('../src/db/pool', () => ({ query: jest.fn(), queryOne: jest.fn(), execute: jest.fn() }));
const { countPlanVideos } = require('../src/routes/task-completions');

test('брои различните „Видео N“, без статични постове, превод и неразписан шаблон', () => {
  const html = '<div>Видео 1 - А<br>Видео 2 – Б<br>Видео 3 - ХХХ<br>Статичен Пост 1<br>' +
    'Видео 1 - А (EN)<br>Видео 2 - Б на английски<br>Видео 4 - Energy drink</div>';
  expect(countPlanVideos(html, 'Клиент КП-1')).toBe(3);
});

test('карта на отделно видео → null (една задача)', () => {
  expect(countPlanVideos('<div>Видео 1 - А</div>', 'Клиент КП-1 - Видео 1 - А')).toBeNull();
  expect(countPlanVideos('<div>Статичен Пост 1</div>', 'Клиент - Статичен Пост - Коледа')).toBe(1);
});

test('само КП карти за видеата; не-КП карта с „Видео N“ вътре → null', () => {
  expect(countPlanVideos('<div>Видео 1 - А<br>Видео 2 - Б</div>', 'ReShape - видеа в клиника')).toBeNull();
});

const { absentWorkDays, workDaysBetween } = require('../src/routes/task-completions');

test('отсъствия: само работните дни в месеца, без двойно броене', () => {
  expect(workDaysBetween('2026-12-01', '2026-12-31')).toBe(20); // 24–26.12 са празници
  const abs = [
    { date_from: '2026-11-28', date_to: '2026-12-04' }, // 1–4.12 = 4 работни дни
    { date_from: '2026-12-03', date_to: '2026-12-08' }, // 5–6 са уикенд → +7, +8
    { date_from: '2026-12-24', date_to: '2026-12-27' }, // празници + уикенд → 0
  ];
  expect(absentWorkDays(abs, '2026-12-01', '2026-12-31')).toBe(6);
});

test('статични постове: брои постовете вътре (Статичен Пост N / Пост N / Видео N)', () => {
  expect(countPlanVideos('<div>Статичен Пост 1<br>Статичен Пост 2 за Instagram - Коледа<br>Статичен Пост 2 (EN)</div>', 'Rosberg КП-1 - Статични Постове')).toBe(2);
  expect(countPlanVideos('<div>Пост 1 -<br>Пост 2 - Понеделник<br>Пост 3 - ХХХ</div>', 'Fornetti - статични постове (ноември)')).toBe(2);
  expect(countPlanVideos('<div>Видео 1 - А<br>Видео 2 - Б</div>', 'Fornetti - статични постове (декември)')).toBe(2);
  expect(countPlanVideos('<div>Описание: само един</div>', 'ReShape - Статичен Пост - Пожелание')).toBeNull();
});

test('статус с главни букви отпред („КАЧЕНО - Статичен Пост 1“) не пречи', () => {
  expect(countPlanVideos('<p><strong>КАЧЕНО - Статичен Пост 1</strong><br>Статичен Пост 2</p>', 'Rosberg КП-1 - Статични Постове')).toBe(2);
  expect(countPlanVideos('<div>ГОТОВО: Видео 1 - А<br>Видео 2 - Б<br>ВИДЕО 3 - В</div>', 'Клиент КП-2')).toBe(3);
});
