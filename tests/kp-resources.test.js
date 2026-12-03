// „Необходими ресурси по КП" (Венци, 03.12.2026): редът от видеото → to-do задача.
const r = require('../src/services/kp-resources');

describe('parseResources', () => {
  test('вади стойността от /Необходими ресурси - …/', () => {
    expect(r.parseResources('^^Видео 1^^\n/Участници - 1/\n/Необходими ресурси - Балон/\nДата')).toBe('Балон');
    expect(r.parseResources('/Необходими ресурси - Airdog X5 и стандартен пречиствател/')).toBe('Airdog X5 и стандартен пречиствател');
  });
  test('шаблонът ХХХ, празно и „няма" = нищо', () => {
    expect(r.parseResources('/Необходими ресурси - ХХХ/')).toBe('');
    expect(r.parseResources('/Необходими ресурси - XXX/')).toBe('');
    expect(r.parseResources('/Необходими ресурси - /')).toBe('');
    expect(r.parseResources('/Необходими ресурси - няма/')).toBe('');
    expect(r.parseResources('Описание без ресурси')).toBe('');
  });
});

describe('buildTodo', () => {
  const a = { person_id: '1', name: 'Ана', attachable_sgid: 'SGA' };
  const b = { person_id: '2', name: 'Боби', attachable_sgid: '' };
  test('един to-do за плана, групирано по човек, тагове и видеографи', () => {
    const t = r.buildTodo({
      planTitle: 'Clean Air КП-1',
      items: [
        { cardTitle: 'Clean Air КП-1 - Видео 1 - Балон', resources: 'Балон', creator: a },
        { cardTitle: 'Clean Air КП-1 - Видео 2 - X', resources: 'Стол <голям>', creator: b },
        { cardTitle: 'Clean Air КП-1 - Видео 3 - Y', resources: 'Лампа', creator: a },
      ],
      videographerNames: ['Иво', 'Захари'],
    });
    expect(t.title).toBe('Необходими ресурси — Clean Air КП-1');
    expect(t.assigneeIds).toEqual([1, 2]);
    expect(t.description).toContain('sgid="SGA"');
    expect(t.description).toContain('Боби');
    expect(t.description).toContain('Стол &lt;голям&gt;');
    expect(t.description).toContain('тагни видеографите (Иво, Захари)');
    expect(t.description.indexOf('Видео 3')).toBeLessThan(t.description.indexOf('Боби'));
  });
  test('редът в задачата е само името', () => {
    expect(r.creatorLine(' Венци ')).toBe('Контент криейтър - Венци');
  });
});
