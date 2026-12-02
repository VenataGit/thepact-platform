// Нова задача в Pre-Production → „Насрочване на снимки" (services/preprod-alerts.js).
const mockDb = {
  pool: { query: jest.fn(), end: jest.fn().mockResolvedValue(undefined) },
  query: jest.fn().mockResolvedValue([]),
  queryOne: jest.fn().mockResolvedValue(null),
  execute: jest.fn().mockResolvedValue(undefined)
};
jest.mock('../src/db/pool', () => mockDb);

const { videosOf, isEntry, buildMessage } = require('../src/services/preprod-alerts');

describe('videosOf', () => {
  it('карта на едно видео = 1', () => {
    expect(videosOf('Fornetti КП-11 - Видео 2 - Знак', '')).toEqual({ count: 1, titles: [] });
  });
  it('контент план = броят „Видео N" секции', () => {
    const html = '<div>Клиент</div><div>Видео 1 - Първо</div><div>текст</div><div><strong>Видео 2 - Второ</strong></div><div>Видео 3 - Трето</div><div>Видео 4 - ХХХ</div>';
    const r = videosOf('Privé КП-2', html);
    expect(r.count).toBe(4);
    expect(r.titles).toHaveLength(3);
    expect(r.titles[1]).toBe('Видео 2 - Второ');
  });
  it('без секции → не се знае', () => {
    expect(videosOf('ReShape - Д-р Стоянов', '<div>нещо</div>').count).toBeNull();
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
  it('една задача — тагва и казва броя', () => {
    const m = buildMessage([{ title: 'Privé КП-2', url: 'https://3.basecamp.com/1/x', column: 'Измисляне', due_on: '2026-12-15', count: 3, titles: ['Видео 1 - А'] }], zahari);
    expect(m.subject).toBe('🎬 Нова задача за снимки: Privé КП-2 — 3 видеа');
    expect(m.content).toContain('<bc-attachment sgid="SGID">');
    expect(m.content).toContain('3 видеа');
    expect(m.content).toContain('15.12.2026');
  });
  it('няколко задачи — общ брой', () => {
    const m = buildMessage([{ title: 'A', url: '', count: 1, titles: [] }, { title: 'B', url: '', count: null, titles: [] }], zahari);
    expect(m.subject).toBe('🎬 Нови задачи за снимки (2) — 1 видео');
    expect(m.content).toContain('броят видеа не е посочен');
  });
});
