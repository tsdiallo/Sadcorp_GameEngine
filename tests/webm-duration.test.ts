import { expect, test } from 'vitest';
import { withWebmDuration } from '../engine/capture/webm-duration.ts';

const HEADER = [0x1a, 0x45, 0xdf, 0xa3, 0x82, 0x42, 0x86];
const SEGMENT = [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
const INFO_ID = [0x15, 0x49, 0xa9, 0x66];
const SCALE = [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40];
const REST = [0x16, 0x54, 0xae, 0x6b, 0x80];
const file = (...parts: number[][]) => new Uint8Array(parts.flat());

test('ajoute la durée et corrige la taille du bloc', () => {
  const result = withWebmDuration(file(HEADER, SEGMENT, INFO_ID, [0x80 + SCALE.length], SCALE, REST), 10_020);
  const at = HEADER.length + SEGMENT.length;
  expect([...result.subarray(at, at + 8)]).toEqual([...INFO_ID, 0x10, 0, 0, SCALE.length + 11]);
  const duration = at + 8 + SCALE.length;
  expect([...result.subarray(duration, duration + 3)]).toEqual([0x44, 0x89, 0x88]);
  expect(new DataView(result.buffer).getFloat64(duration + 3)).toBe(10_020);
  expect([...result.subarray(duration + 11)]).toEqual(REST);
});

test('rend tel quel un fichier déjà daté, de taille connue, tronqué ou étranger', () => {
  const dated = [...SCALE, 0x44, 0x89, 0x84, 0, 0, 0, 0];
  for (const bytes of [
    file(HEADER, SEGMENT, INFO_ID, [0x80 + dated.length], dated, REST),
    file(HEADER, [0x18, 0x53, 0x80, 0x67, 0x90], INFO_ID, [0x80 + SCALE.length], SCALE, REST),
    file(HEADER, SEGMENT.slice(0, 6)),
    file([1, 2, 3]),
    file([]),
  ]) {
    expect(withWebmDuration(bytes, 1000)).toBe(bytes);
  }
});
