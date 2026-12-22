import type { LevelData } from '@engine';

const LIMIT = 200;

/** Niveau en cours d'édition, avec annulation. Un niveau n'est jamais modifié sur place : chaque état est gardé tel quel. */
export class LevelHistory {
  #past: LevelData[] = [];
  #future: LevelData[] = [];
  #committed: LevelData;
  #current: LevelData;
  #saved: LevelData;

  constructor(level: LevelData) {
    this.#committed = this.#current = this.#saved = level;
  }

  get current(): LevelData {
    return this.#current;
  }

  get canUndo(): boolean {
    return this.#past.length > 0;
  }

  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  /** `true` si des modifications n'ont pas été exportées. */
  get isDirty(): boolean {
    return JSON.stringify(this.#committed) !== JSON.stringify(this.#saved);
  }

  /** Montre un état sans l'enregistrer : curseur en train de glisser. */
  preview(level: LevelData): void {
    this.#current = level;
  }

  commit(level: LevelData): void {
    this.#current = level;
    if (JSON.stringify(level) === JSON.stringify(this.#committed)) return;
    this.#past = [...this.#past, this.#committed].slice(-LIMIT);
    this.#future = [];
    this.#committed = level;
  }

  undo(): void {
    const level = this.#past.pop();
    if (!level) return;
    this.#future.push(this.#committed);
    this.#committed = this.#current = level;
  }

  redo(): void {
    const level = this.#future.pop();
    if (!level) return;
    this.#past.push(this.#committed);
    this.#committed = this.#current = level;
  }

  markSaved(): void {
    this.#saved = this.#committed;
  }
}
