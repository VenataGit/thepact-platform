// „📊 Анализ“ — вид на задачата по заглавието (видео / пост / задача).
jest.mock('../src/db/pool', () => ({ query: jest.fn(), queryOne: jest.fn(), execute: jest.fn() }));
const { kindOf } = require('../src/routes/task-completions');
const k = (title, videos) => kindOf({ title, videos });

test('видео / пост / задача', () => {
  expect(k('Aula КП-1 - Видео 3 - X')).toBe('video');
  expect(k('Fornetti КП-11', 10)).toBe('video');
  expect(k('MoE - Update 87')).toBe('video');
  expect(k('ReShape - B/A - Сабина Гьошева - Абдоминопластика')).toBe('video');
  expect(k('Fornetti - статични постове (декември)', 12)).toBe('post');
  expect(k('ReShape - Пост - Медицински Сестри')).toBe('post');
  expect(k('ReShape - Карусел - Медицина на бъдещето')).toBe('post');
  expect(k('Lemonista - Постер')).toBe('post');
  expect(k('REVO - Визии')).toBe('post');
  expect(k('Chrome extension - писане на коментар')).toBe('task');
  expect(k('Edit card')).toBe('task');
  expect(k('Пулс - Постановка')).toBe('video');
});
