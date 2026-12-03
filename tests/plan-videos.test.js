// „✓ Готово“ на КП карта се брои като толкова задачи, колкото видеа има разписани в нея.
jest.mock('../src/db/pool', () => ({ query: jest.fn(), queryOne: jest.fn(), execute: jest.fn() }));
const { countPlanVideos } = require('../src/routes/task-completions');

test('брои различните „Видео N“, без статични постове, превод и неразписан шаблон', () => {
  const html = '<div>Видео 1 - А<br>Видео 2 – Б<br>Видео 3 - ХХХ<br>Статичен Пост 1<br>' +
    'Видео 1 - А (EN)<br>Видео 2 - Б на английски<br>Видео 4 - Energy drink</div>';
  expect(countPlanVideos(html, 'Клиент КП-1')).toBe(3);
});

test('карта на отделно видео или статични постове → null (една задача)', () => {
  expect(countPlanVideos('<div>Видео 1 - А</div>', 'Клиент КП-1 - Видео 1 - А')).toBeNull();
  expect(countPlanVideos('<div>Статичен Пост 1</div>', 'Клиент КП-1 - Статични Постове')).toBeNull();
});

test('само КП карти; статичните постове не се броят, дори да пише „Видео N“ вътре', () => {
  expect(countPlanVideos('<div>Видео 1 - А<br>Видео 2 - Б</div>', 'Fornetti - статични постове (декември)')).toBeNull();
  expect(countPlanVideos('<div>Видео 1 - А<br>Видео 2 - Б</div>', 'ReShape - видеа в клиника')).toBeNull();
});
