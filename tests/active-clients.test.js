// Активни клиенти (routes/active-clients.js): всички четат; редактират админ + пуснатите;
// достъп дава само админ.
const mockDb = {
  pool: { query: jest.fn(), end: jest.fn().mockResolvedValue(undefined) },
  query: jest.fn().mockResolvedValue([]),
  queryOne: jest.fn().mockResolvedValue(null),
  execute: jest.fn().mockResolvedValue(undefined)
};
jest.mock('../src/db/pool', () => mockDb);
jest.mock('../src/ws/broadcast', () => ({
  setupWebSocket: jest.fn(), broadcast: jest.fn(), sendToUser: jest.fn(),
  getConnectedCount: jest.fn().mockReturnValue(0), getOnlineUserIds: jest.fn().mockReturnValue([]),
  getCardEditor: jest.fn().mockReturnValue(null), disconnectUser: jest.fn()
}));

const request = require('supertest');
const app = require('../src/app');
const { ADMIN_USER, MEMBER_USER, getAuthCookie } = require('./setup');

const member = getAuthCookie(MEMBER_USER);
const admin = getAuthCookie(ADMIN_USER);

beforeEach(() => {
  jest.clearAllMocks();
  mockDb.query.mockResolvedValue([]);
  // seedOnce: таблицата не е празна → не пълни
  mockDb.queryOne.mockImplementation(async (sql) => (/COUNT\(\*\)/.test(sql) ? { n: 5 } : null));
});

it('всеки чете списъка, обикновеният без права за редакция', async () => {
  mockDb.query.mockResolvedValueOnce([{ id: 1, name: 'Pulse Fitness' }]);
  const res = await request(app).get('/api/active-clients').set('Cookie', member);
  expect(res.status).toBe(200);
  expect(res.body.clients).toHaveLength(1);
  expect(res.body.canEdit).toBe(false);
});

it('обикновен човек без достъп не може да добавя', async () => {
  const res = await request(app).post('/api/active-clients').set('Cookie', member).send({ name: 'X' });
  expect(res.status).toBe(403);
});

it('пуснат човек може да добавя', async () => {
  mockDb.queryOne.mockImplementation(async (sql) => {
    if (/COUNT\(\*\)/.test(sql)) return { n: 5 };
    if (/active_clients_editors/.test(sql)) return { '?column?': 1 };
    if (/INSERT INTO active_clients/.test(sql)) return { id: 9 };
    return null;
  });
  const res = await request(app).post('/api/active-clients').set('Cookie', member).send({ name: 'Sirvis', videos_per_month: '10' });
  expect(res.status).toBe(200);
  expect(res.body.id).toBe(9);
});

it('името е задължително, числата се проверяват', async () => {
  let res = await request(app).post('/api/active-clients').set('Cookie', admin).send({ name: '  ' });
  expect(res.status).toBe(400);
  res = await request(app).post('/api/active-clients').set('Cookie', admin).send({ name: 'A', videos_per_month: 'abc' });
  expect(res.status).toBe(400);
});

it('дублирано име → 409', async () => {
  mockDb.queryOne.mockImplementation(async (sql) => (/LOWER\(name\) = LOWER/.test(sql) ? { id: 2 } : null));
  const res = await request(app).post('/api/active-clients').set('Cookie', admin).send({ name: 'Aula' });
  expect(res.status).toBe(409);
});

it('достъп дава само админ', async () => {
  let res = await request(app).put('/api/active-clients/editors/5').set('Cookie', member).send({ granted: true });
  expect(res.status).toBe(403);
  mockDb.queryOne.mockImplementation(async (sql) => (/FROM users/.test(sql) ? { id: 5 } : null));
  res = await request(app).put('/api/active-clients/editors/5').set('Cookie', admin).send({ granted: true });
  expect(res.status).toBe(200);
});

it('реклами и статични постове на месец се записват като числа', async () => {
  let sent = null;
  mockDb.queryOne.mockImplementation(async (sql, params) => {
    if (/INSERT INTO active_clients \(name/.test(sql)) { sent = { sql, params }; return { id: 3 }; }
    return null;
  });
  const res = await request(app).post('/api/active-clients').set('Cookie', admin)
    .send({ name: 'Altea Residence', videos_per_month: '8', static_posts_per_month: '8', ads_per_month: '', publish_notes: 'видео, празен ден, снимка' });
  expect(res.status).toBe(200);
  const cols = sent.sql.match(/\(([^)]+), created_by/)[1].split(', ');
  const val = (k) => sent.params[cols.indexOf(k)];
  expect(val('static_posts_per_month')).toBe(8);
  expect(val('ads_per_month')).toBeNull();
  expect(val('publish_notes')).toBe('видео, празен ден, снимка');
});

it('архивиране / връщане — само статусът, валидира стойността', async () => {
  let res = await request(app).put('/api/active-clients/4/status').set('Cookie', admin).send({ status: 'foo' });
  expect(res.status).toBe(400);
  res = await request(app).put('/api/active-clients/4/status').set('Cookie', member).send({ status: 'archived' });
  expect(res.status).toBe(403);
  mockDb.queryOne.mockImplementation(async (sql) => (/SET status = \$1/.test(sql) ? { id: 4 } : null));
  res = await request(app).put('/api/active-clients/4/status').set('Cookie', admin).send({ status: 'archived' });
  expect(res.status).toBe(200);
});

it('„Махни от списъка“ — само за архивиран клиент', async () => {
  mockDb.queryOne.mockImplementation(async (sql) => (/SELECT status FROM active_clients/.test(sql) ? { status: 'active' } : null));
  let res = await request(app).delete('/api/active-clients/4').set('Cookie', admin);
  expect(res.status).toBe(409);
  mockDb.queryOne.mockImplementation(async (sql) => {
    if (/SELECT status FROM active_clients/.test(sql)) return { status: 'archived' };
    if (/SET deleted_at/.test(sql)) return { id: 4 };
    return null;
  });
  res = await request(app).delete('/api/active-clients/4').set('Cookie', admin);
  expect(res.status).toBe(200);
});
