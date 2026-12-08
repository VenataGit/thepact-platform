// Почти мигновен режим на dev-опашката: webhook → kick, long-poll събуждане.
let mockPending = false;
jest.mock('../src/db/pool', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async (sql) => (/status = 'pending' LIMIT 1/.test(sql) && mockPending ? { x: 1 } : null)),
  execute: jest.fn(async () => ({})),
}));
jest.mock('../src/services/basecamp-token', () => ({ getServiceAuth: jest.fn(async () => ({ token: 't', account: 1 })) }));
jest.mock('../src/services/basecamp', () => ({
  API_BASE: 'https://x', getTodoLists: jest.fn(async () => []), getComments: jest.fn(async () => []),
  authedGet: jest.fn(async () => ({ json: { id: 10586059115, title: 'Цялостно разписване на процеси', status: 'active' } })),
  getTodoGroups: jest.fn(async () => []), getTodos: jest.fn(async () => []),
  normalizeAppUrl: (u) => u,
}));

const dq = require('../src/services/dev-queue');

afterEach(() => { mockPending = false; });

test('onWebhook реагира само на проекта на опашката', () => {
  expect(dq.onWebhook(null)).toBe(false);
  expect(dq.onWebhook(123)).toBe(false);
  expect(dq.onWebhook(47742842)).toBe(true);
});

test('waitForWork връща true веднага при чакаща задача', async () => {
  mockPending = true;
  await expect(dq.waitForWork(5000)).resolves.toBe(true);
});

test('waitForWork изтича с false без работа', async () => {
  await expect(dq.waitForWork(50)).resolves.toBe(false);
});

test('waitForWork се събужда, когато полл намери задача', async () => {
  const p = dq.waitForWork(5000);
  await new Promise((r) => setTimeout(r, 20));
  mockPending = true;
  await dq.pollOnce();
  await expect(p).resolves.toBe(true);
});

test('допълнителният лист „Цялостно разписване на процеси" влиза в опашката', async () => {
  const bc = require('../src/services/basecamp');
  const { execute } = require('../src/db/pool');
  bc.getTodos.mockImplementation(async (_t, _a, _p, listId) => (Number(listId) === 10586059115
    ? [{ id: 555, content: 'Бележка', description: '', app_url: 'u' }] : []));
  await dq.pollOnce();
  const ins = execute.mock.calls.find((c) => /INSERT INTO dev_tasks/.test(c[0]) && c[1][0] === 555);
  expect(ins).toBeTruthy();
  expect(ins[1][2]).toBe(10586059115);
  expect(ins[1][3]).toBe('Цялостно разписване на процеси');
});
