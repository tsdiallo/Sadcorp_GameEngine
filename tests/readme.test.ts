import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const READMES = {
  'README.md': { title: '## Open tasks', sizes: ['Starter', 'Medium', 'Large'], total: /\*\*(\d+) tasks? .*?:\*\* (\d+) starter, (\d+) medium and (\d+) large/ },
  'README.fr.md': { title: '## Tâches ouvertes', sizes: ['Facile', 'Moyenne', 'Grande'], total: /\*\*(\d+) tâches? .*?:\*\* (\d+) faciles?, (\d+) moyennes? et (\d+) grandes?/ },
} as const;

function readTasks(file: keyof typeof READMES) {
  const { title, sizes, total } = READMES[file];
  const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const section = text.split(`${title}\n`)[1]!.split('\n## ')[0]!;
  const tasks = section.split('\n').filter((line) => line.startsWith('| ')).slice(2).map((line) => line.split(' | ').at(-1)!.replace(' |', ''));
  return {
    announced: total.exec(section)?.slice(1).map(Number),
    counted: [tasks.length, ...sizes.map((size) => tasks.filter((task) => task === size).length)],
    badge: Number(/img\.shields\.io\/badge\/(?:open%20tasks|t%C3%A2ches%20ouvertes)-(\d+)-/.exec(text)?.[1]),
  };
}

describe('tâches ouvertes du README', () => {
  it.each(Object.keys(READMES) as (keyof typeof READMES)[])('%s annonce le bon nombre de tâches', (file) => {
    const { announced, counted, badge } = readTasks(file);
    expect(announced).toEqual(counted);
    expect(badge).toBe(counted[0]);
  });

  it('les deux langues listent les mêmes tâches', () => {
    expect(readTasks('README.fr.md').counted).toEqual(readTasks('README.md').counted);
  });
});
