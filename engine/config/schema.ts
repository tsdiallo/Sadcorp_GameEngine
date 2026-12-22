/** Un réglage : `read` retourne la valeur validée, ou lève une erreur lisible. */
export class Field<T> {
  readonly read: (value: unknown) => T;

  constructor(read: (value: unknown) => T) {
    this.read = read;
  }
}

export interface Schema {
  readonly [key: string]: Field<unknown> | Schema;
}

export type Infer<S extends Schema> = {
  readonly [K in keyof S]: S[K] extends Field<infer T> ? T : S[K] extends Schema ? Infer<S[K]> : never;
};

/** Constructeurs de réglages. */
export const field = {
  number: (min: number, max: number) =>
    new Field<number>((value) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('nombre attendu');
      if (value < min || value > max) throw new Error(`${value} est hors limites (${min} à ${max})`);
      return value;
    }),
  integer: (min: number, max: number) =>
    new Field<number>((value) => {
      if (!Number.isInteger(value)) throw new Error('nombre entier attendu');
      if ((value as number) < min || (value as number) > max) throw new Error(`${value} est hors limites (${min} à ${max})`);
      return value as number;
    }),
  boolean: () =>
    new Field<boolean>((value) => {
      if (typeof value !== 'boolean') throw new Error('true ou false attendu');
      return value;
    }),
  color: () =>
    new Field<string>((value) => {
      if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error('couleur « #rrggbb » attendue');
      return value;
    }),
  choice: <const T extends string>(...options: readonly T[]) =>
    new Field<T>((value) => {
      if (!options.includes(value as T)) throw new Error(`une de ces valeurs attendue : ${options.join(', ')}`);
      return value as T;
    }),
};

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`config.json : ${problems.join(' ; ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** Vérifie toute la configuration et signale tous les problèmes d'un coup, fautes de frappe comprises. */
export function parseConfig<S extends Schema>(schema: S, raw: unknown): Infer<S> {
  const problems: string[] = [];
  const visit = (shape: Schema, value: unknown, path: string): unknown => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      problems.push(`${path || 'racine'} : groupe de réglages attendu`);
      return {};
    }
    const source = value as Record<string, unknown>;
    const at = (key: string) => (path ? `${path}.${key}` : key);
    for (const key of Object.keys(source)) {
      if (!Object.hasOwn(shape, key)) problems.push(`${at(key)} : réglage inconnu`);
    }
    return Object.fromEntries(
      Object.entries(shape).map(([key, entry]) => {
        if (!Object.hasOwn(source, key)) {
          problems.push(`${at(key)} : réglage manquant`);
          return [key, undefined];
        }
        if (!(entry instanceof Field)) return [key, visit(entry, source[key], at(key))];
        try {
          return [key, entry.read(source[key])];
        } catch (error) {
          problems.push(`${at(key)} : ${(error as Error).message}`);
          return [key, undefined];
        }
      }),
    );
  };
  const result = visit(schema, raw, '');
  if (problems.length) throw new ConfigError(problems);
  return result as Infer<S>;
}
