/** Sous-ensemble de JSON Schema (2020-12) dont `level.schema.json` a besoin. */
export interface JsonSchema {
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, JsonSchema>>;
  readonly type?: string;
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly pattern?: string;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly items?: JsonSchema;
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly additionalProperties?: boolean;
}

const KNOWN = new Set([
  '$schema', '$id', '$ref', '$defs', 'title', 'description', 'type', 'const', 'enum', 'minimum', 'maximum',
  'minLength', 'pattern', 'minItems', 'maxItems', 'items', 'required', 'properties', 'additionalProperties',
]);
const TYPES: Readonly<Record<string, readonly [label: string, test: (value: unknown) => boolean]>> = {
  object: ['groupe de réglages attendu', (value) => typeof value === 'object' && value !== null && !Array.isArray(value)],
  array: ['liste attendue', Array.isArray],
  string: ['texte attendu', (value) => typeof value === 'string'],
  boolean: ['true ou false attendu', (value) => typeof value === 'boolean'],
  number: ['nombre attendu', (value) => typeof value === 'number' && Number.isFinite(value)],
  integer: ['nombre entier attendu', Number.isInteger],
};

/**
 * Compare une valeur au schéma et liste tous les écarts, avec leur chemin. Le fichier de schéma reste la
 * seule définition du format : un mot-clé que cette fonction ne connaît pas est refusé, jamais ignoré.
 */
export function findProblems(root: JsonSchema, value: unknown): string[] {
  const problems: string[] = [];
  const visit = (entry: JsonSchema, item: unknown, path: string): void => {
    const unknown = Object.keys(entry).find((key) => !KNOWN.has(key));
    if (unknown) throw new Error(`Schéma : mot-clé « ${unknown} » non pris en charge`);
    const { $ref, ...own } = entry;
    const target = $ref === undefined ? undefined : root.$defs?.[$ref.replace('#/$defs/', '')];
    if ($ref !== undefined && !target) throw new Error(`Schéma : référence « ${$ref} » introuvable`);
    const schema: JsonSchema = { ...target, ...own };
    const report = (message: string) => problems.push(`${path || 'racine'} : ${message}`);

    if ('const' in schema && item !== schema.const) return void report(`${JSON.stringify(schema.const)} attendu`);
    if (schema.enum && !schema.enum.includes(item)) {
      return void report(`une de ces valeurs attendue : ${schema.enum.join(', ')}`);
    }
    if (schema.type) {
      const [label, test] = TYPES[schema.type]!;
      if (!test(item)) return void report(label);
    }
    if (typeof item === 'number') {
      const { minimum = -Infinity, maximum = Infinity } = schema;
      if (item < minimum || item > maximum) report(`${item} est hors limites (${minimum} à ${maximum})`);
    } else if (typeof item === 'string') {
      if (item.length < (schema.minLength ?? 0)) report('texte vide');
      else if (schema.pattern && !new RegExp(schema.pattern, 'u').test(item)) {
        report(`« ${item} » n'a pas la forme attendue (${schema.pattern})`);
      }
    } else if (Array.isArray(item)) {
      const { minItems = 0, maxItems = Infinity, items } = schema;
      if (item.length < minItems || item.length > maxItems) {
        report(minItems === maxItems ? `${minItems} valeurs attendues` : `de ${minItems} à ${maxItems} éléments attendus`);
      }
      if (items) item.forEach((child, i) => visit(items, child, `${path}[${i}]`));
    } else if (typeof item === 'object' && item !== null) {
      const source = item as Record<string, unknown>;
      const { properties = {}, required = [], additionalProperties = true } = schema;
      const at = (key: string) => (path ? `${path}.${key}` : key);
      for (const key of required) if (!Object.hasOwn(source, key)) problems.push(`${at(key)} : réglage manquant`);
      for (const [key, child] of Object.entries(source)) {
        if (Object.hasOwn(properties, key)) visit(properties[key]!, child, at(key));
        else if (!additionalProperties) problems.push(`${at(key)} : réglage inconnu`);
      }
    }
  };
  visit(root, value, '');
  return problems;
}
