// Филтър по клиент в „Готови задачи“ — клиентът се взима от заглавието на картата.
jest.mock('../src/db/pool', () => ({ execute: jest.fn(), queryOne: jest.fn(), query: jest.fn(async () => [
  { name: 'Privé', aliases: 'Prive' }, { name: 'Pulse Fitness', aliases: '' }, { name: 'Sirvis', aliases: '' },
  { name: 'Ники Трифонов', aliases: '' }, { name: 'Aula', aliases: '' }]) }));
const { clientMatcher } = require('../src/routes/task-completions');
test('client', async () => {
  const f = await clientMatcher();
  expect(f('Privé КП-1 - Видео 2 - X')).toBe('Privé');
  expect(f('Prive КП-1 - Видео 2 - X')).toBe('Privé');
  expect(f('Sirvis - КП-2')).toBe('Sirvis');
  expect(f('Pulse Fitness КП-6')).toBe('Pulse Fitness');
  expect(f('Ники Трифонов КП-14')).toBe('Ники Трифонов');
  expect(f('Aulana КП-1')).toBe('Aulana');
  expect(f('Fornetti - статични постове (декември)')).toBe('Fornetti');
  expect(f('Lemonista КП-4 - Видео 2')).toBe('Lemonista');
});
