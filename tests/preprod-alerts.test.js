// Нова задача в Pre-Production → „Насрочване на снимки" (services/preprod-alerts.js).
const mockDb = {
  pool: { query: jest.fn(), end: jest.fn().mockResolvedValue(undefined) },
  query: jest.fn().mockResolvedValue([]),
  queryOne: jest.fn().mockResolvedValue(null),
  execute: jest.fn().mockResolvedValue(undefined)
};
jest.mock('../src/db/pool', () => mockDb);
const mockCreate = jest.fn().mockResolvedValue({ id: 1 });
jest.mock('../src/services/basecamp', () => ({ ...jest.requireActual('../src/services/basecamp'), createMessage: (...a) => mockCreate(...a) }));
jest.mock('../src/services/basecamp-token', () => ({ getServiceAuth: async () => ({ token: 't', account: 1 }) }));

const { detailsOf, isEntry, buildMessage, runPreprodAlerts } = require('../src/services/preprod-alerts');

describe('detailsOf', () => {
  const PLAN = '<p>Дата за публикуване на първо видео: 09.01.2027 г.<br><br>Дати за публикуване на видеа:<br>09.01.2027 г.<br>12.01.2027 г.<br>15.01.2027 г.<br><br>Допълнителна информация от акаунт – ХХХ</p>' +
    '<p><mark>Видео 1 - Нишов парфюм</mark><br>/Участници - 1/<br>/Локация - PRIVÉ Ring Mall/<br>/Необходими ресурси - ХХХ/<br>Дата за публикуване: ХХХ<br><br>Описание:<br>Консултантът държи два флакона.</p>' +
    '<p>Видео 2 - ХХХ<br>Дата за публикуване: 20.01.2027<br></p><p>Видео 3 - Трето</p>';
  it('карта на едно видео = 1 + дата за заснемане от стъпката', () => {
    const r = detailsOf('Fornetti КП-11 - Видео 2 - Знак', '<p>/Локация - Студио/<br>Описание:<br>Кратко.</p>',
      [{ title: 'Pre-Production - Готов сценарий', due_on: '2026-12-01' }, { title: 'Production - Заснет материал', due_on: '2026-12-10' }]);
    expect(r.count).toBe(1);
    expect(r.shootBy).toBe('2026-12-10');
    expect(r.info).toMatchObject({ location: 'Студио', description: 'Кратко.' });
  });
  it('контент план: брой, първа дата, дата на всяко видео, локация', () => {
    const r = detailsOf('Privé КП-2', PLAN, []);
    expect(r.count).toBe(3);
    expect(r.firstPublish).toBe('2027-01-09');
    expect(r.videos.map((v) => v.publish)).toEqual(['2027-01-09', '2027-01-20', '2027-01-15']);
    expect(r.videos[0]).toMatchObject({ title: 'Нишов парфюм', location: 'PRIVÉ Ring Mall', participants: '1', resources: null });
    expect(r.videos[1].title).toBeNull(); // „ХХХ" не се изписва
    expect(r.info.extra).toBeUndefined();
  });
  it('без секции и без „Видео N" в заглавието → броят не се знае', () => {
    expect(detailsOf('ReShape - Д-р Стоянов', '<div>нещо</div>', []).count).toBeNull();
  });
});

describe('isEntry', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const ev = (o) => ({ project_id: 39396506, event_type: 'card_created', board_title: 'Pre-Production', occurred_at: '2026-12-02T11:00:00Z', ...o });
  it('нова карта в Pre-Production', () => expect(isEntry(ev(), now)).toBe(true));
  it('стара карта, засечена късно — не', () => expect(isEntry(ev({ occurred_at: '2026-11-20T11:00:00Z' }), now)).toBe(false));
  it('преместена към Pre-Production', () => expect(isEntry(ev({ event_type: 'board_moved', board_title: 'Pre-Production', to_board: 'Pre-Production', from_board: 'Production' }), now)).toBe(true));
  it('преместена към друга дъска — не', () => expect(isEntry(ev({ event_type: 'board_moved', to_board: 'Production' }), now)).toBe(false));
  it('друга дъска / друг проект — не', () => {
    expect(isEntry(ev({ board_title: 'Production' }), now)).toBe(false);
    expect(isEntry(ev({ project_id: 1 }), now)).toBe(false);
  });
});

describe('buildMessage', () => {
  const zahari = [{ person_id: '46185342', name: 'Zahari Spasov', attachable_sgid: 'SGID' }];
  it('контент план — тагва, брой, първо видео, дати, линк', () => {
    const m = buildMessage([{ title: 'Privé КП-2', url: 'https://3.basecamp.com/1/x', column: 'Измисляне', count: 2, firstPublish: '2027-01-09',
      videos: [{ n: 1, title: 'А', publish: '2027-01-09', location: 'Мол' }, { n: 2, title: null, publish: null }], info: {} }], zahari);
    expect(m.subject).toBe('🎬 Нова задача за снимки: Privé КП-2 — 2 видеа');
    expect(m.content).toContain('<bc-attachment sgid="SGID">');
    expect(m.content).toContain('Първото видео излиза на: <strong>09.01.2027</strong>');
    expect(m.content).toContain('Видео 1 - А — публикуване 09.01.2027');
    expect(m.content).toContain('📍 Мол');
    expect(m.content).toContain('Видео 2 — публикуване без дата');
    expect(m.content).toContain('🔗 Задачата: <a href="https://3.basecamp.com/1/x">');
  });
  it('едно видео — до кога да е заснето', () => {
    const m = buildMessage([{ title: 'X КП-1 - Видео 1 - Y', url: '', count: 1, videos: [], shootBy: '2026-12-10', due_on: '2026-12-20', info: { participants: 'Венци' } }], zahari);
    expect(m.content).toContain('Трябва да е заснето до: <strong>10.12.2026</strong>');
    expect(m.content).toContain('Публикуване: <strong>20.12.2026</strong>');
    expect(m.content).toContain('👥 Венци');
  });
  it('няколко задачи — общ брой', () => {
    const m = buildMessage([{ title: 'A', url: '', count: 1, videos: [] }, { title: 'B', url: '', count: null, videos: [] }], zahari);
    expect(m.subject).toBe('🎬 Нови задачи за снимки (2) — 1 видео');
    expect(m.content).toContain('броят видеа не е посочен');
  });
});

describe('runPreprodAlerts', () => {
  it('3 задачи едновременно → 3 отделни съобщения, курсорът върви след всяко', async () => {
    const now = new Date().toISOString();
    const ev = (id, card) => ({ id, card_id: card, project_id: 39396506, event_type: 'card_created', board_title: 'Pre-Production',
      card_title: 'Карта ' + card, app_url: 'https://3.basecamp.com/1/' + card, column_title: 'Измисляне', occurred_at: now });
    mockDb.queryOne.mockImplementation(async (sql, params) => {
      if (/MAX\(id\)/.test(sql)) return { id: 13 };
      if (params && params[0] === 'preprod_alerts_last_id') return { value: '10' };
      return null;
    });
    mockDb.query.mockImplementation(async (sql) => {
      if (/FROM bc_stage_events/.test(sql)) return [ev(11, 1), ev(12, 2), ev(13, 3)];
      if (/FROM bc_people/.test(sql)) return [{ person_id: '46185342', name: 'Zahari', attachable_sgid: 'S' }];
      return [];
    });
    mockDb.execute.mockClear();
    const r = await runPreprodAlerts();
    expect(r).toEqual({ entries: 3, sent: 3 });
    expect(mockCreate).toHaveBeenCalledTimes(3);
    expect(mockCreate.mock.calls.map((c) => c[4].subject)).toEqual([
      '🎬 Нова задача за снимки: Карта 1', '🎬 Нова задача за снимки: Карта 2', '🎬 Нова задача за снимки: Карта 3']);
    expect(mockCreate.mock.calls[0][4].subscriptions).toEqual([46185342]);
    const cursors = mockDb.execute.mock.calls.filter((c) => c[1][0] === 'preprod_alerts_last_id').map((c) => c[1][1]);
    expect(cursors).toEqual(['11', '12', '13', '13']);
  });
});
