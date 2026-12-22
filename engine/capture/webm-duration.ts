const SEGMENT = [0x18, 0x53, 0x80, 0x67];
const INFO = [0x15, 0x49, 0xa9, 0x66];
const DURATION_BYTES = 11; // identifiant (2) + taille (1) + flottant 64 bits (8)

/** Entier EBML de longueur variable. `null` si les octets manquent ou si la taille est inconnue. */
function readSize(bytes: Uint8Array, at: number): { length: number; value: number | null } | null {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23;
  if (at + length > bytes.length) return null;
  let value = first & (0xff >> length);
  let unknown = value === 0xff >> length;
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[at + i]!;
    unknown &&= bytes[at + i] === 0xff;
  }
  return { length, value: unknown ? null : value };
}

const startsWith = (bytes: Uint8Array, at: number, id: readonly number[]) => id.every((byte, i) => bytes[at + i] === byte);

/**
 * `MediaRecorder` écrit un WebM sans durée : beaucoup de lecteurs affichent alors 0:00 et refusent
 * d'avancer. Ajoute la durée dans l'en-tête. Un fichier de forme inattendue est rendu tel quel.
 */
export function withWebmDuration(bytes: Uint8Array<ArrayBuffer>, durationMs: number): Uint8Array<ArrayBuffer> {
  const header = readSize(bytes, 4);
  if (header?.value == null) return bytes;
  const segment = 4 + header.length + header.value;
  // Taille du segment connue : l'allonger obligerait à tout réécrire.
  const segmentSize = startsWith(bytes, segment, SEGMENT) ? readSize(bytes, segment + 4) : null;
  if (!segmentSize || segmentSize.value !== null) return bytes;
  const info = segment + 4 + segmentSize.length;
  const infoSize = startsWith(bytes, info, INFO) ? readSize(bytes, info + 4) : null;
  if (infoSize?.value == null) return bytes;

  const start = info + 4 + infoSize.length;
  const end = start + infoSize.value;
  for (let i = start; i < end - 1; i += 1) if (bytes[i] === 0x44 && bytes[i + 1] === 0x89) return bytes;

  const size = infoSize.value + DURATION_BYTES;
  const result = new Uint8Array(info + 4 + 4 + infoSize.value + DURATION_BYTES + (bytes.length - end));
  const view = new DataView(result.buffer);
  result.set(bytes.subarray(0, info + 4));
  view.setUint32(info + 4, 0x10000000 + size); // taille réécrite sur 4 octets
  result.set(bytes.subarray(start, end), info + 8);
  const at = info + 8 + infoSize.value;
  result.set([0x44, 0x89, 0x88], at);
  view.setFloat64(at + 3, durationMs); // l'unité par défaut du format est la milliseconde
  result.set(bytes.subarray(end), at + DURATION_BYTES);
  return result;
}
