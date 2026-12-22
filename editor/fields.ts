/** Champs de formulaire du panneau : chacun affiche une valeur et signale les changements de l'utilisateur. */
export interface FieldRow<T> {
  readonly element: HTMLElement;
  show(value: T): void;
}

const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

function createRow(label: string, ...content: readonly HTMLElement[]): HTMLElement {
  const row = document.createElement(content.length > 1 ? 'div' : 'label');
  row.className = 'row';
  const caption = document.createElement('span');
  caption.textContent = label;
  const values = document.createElement('span');
  values.className = 'values';
  values.append(...content);
  row.append(caption, values);
  return row;
}

/** Une frappe en cours ne doit pas être écrasée par le rafraîchissement du panneau. */
const setValue = (input: HTMLInputElement | HTMLSelectElement, value: string) => {
  if (input.value !== value) input.value = value;
};

export function numberField(label: string, names: readonly string[], step: number, onChange: (values: number[]) => void): FieldRow<readonly number[]> {
  let shown: readonly number[] = [];
  const inputs = names.map((name) => {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = String(step);
    input.setAttribute('aria-label', name ? `${label} ${name}` : label);
    input.addEventListener('change', () => {
      const values = inputs.map((entry) => entry.valueAsNumber);
      if (values.some(Number.isNaN)) inputs.forEach((entry, i) => (entry.value = String(shown[i])));
      else onChange(values);
    });
    return input;
  });
  return {
    element: createRow(label, ...inputs),
    show(values) {
      shown = values;
      inputs.forEach((input, i) => setValue(input, String(values[i])));
    },
  };
}

/** `onInput` pendant le glissement, `onChange` au relâchement. */
export function sliderField(
  label: string,
  { min, max, step, unit = '' }: { readonly min: number; readonly max: number; readonly step: number; readonly unit?: string },
  onInput: (value: number) => void,
  onChange: (value: number) => void,
): FieldRow<number> {
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', min: String(min), max: String(max), step: String(step) });
  input.setAttribute('aria-label', label);
  const output = document.createElement('output');
  const write = (value: number) => (output.textContent = `${number.format(value)}${unit}`);
  input.addEventListener('input', () => {
    write(input.valueAsNumber);
    onInput(input.valueAsNumber);
  });
  input.addEventListener('change', () => onChange(input.valueAsNumber));
  return {
    element: createRow(label, input, output),
    show(value) {
      setValue(input, String(value));
      write(value);
    },
  };
}

export function choiceField<T extends string>(
  label: string,
  options: Readonly<Record<T, { readonly label: string }>>,
  onChange: (value: T) => void,
): FieldRow<T> {
  const select = document.createElement('select');
  for (const [value, option] of Object.entries(options) as [T, { label: string }][]) select.add(new Option(option.label, value));
  select.addEventListener('change', () => onChange(select.value as T));
  return { element: createRow(label, select), show: (value) => setValue(select, value) };
}

export function textField(label: string, onChange: (value: string) => void): FieldRow<string> {
  const input = document.createElement('input');
  input.type = 'text';
  input.addEventListener('change', () => onChange(input.value.trim()));
  return { element: createRow(label, input), show: (value) => setValue(input, value) };
}

export function createButton(text: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.addEventListener('click', onClick);
  return button;
}
