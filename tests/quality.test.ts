import { describe, expect, it } from 'vitest';
import { selectQualityTier, type GpuProfile } from '../engine/gpu/quality.ts';

const desktop: GpuProfile = {
  vendor: '',
  architecture: '',
  isFallback: false,
  isMobile: false,
  maxTextureSize: 16384,
};
const mobile: GpuProfile = { ...desktop, vendor: 'arm', isMobile: true, maxTextureSize: 8192 };

describe('selectQualityTier', () => {
  it.each<[string, GpuProfile, string]>([
    ['rendu logiciel', { ...desktop, vendor: 'google', isFallback: true }, 'low'],
    ['GPU inconnu', desktop, 'medium'],
    ['NVIDIA récent', { ...desktop, vendor: 'nvidia', architecture: 'ampere' }, 'high'],
    ['NVIDIA ancien', { ...desktop, vendor: 'nvidia', architecture: 'maxwell' }, 'medium'],
    ['AMD RDNA', { ...desktop, vendor: 'amd', architecture: 'rdna-3' }, 'high'],
    ['Mac', { ...desktop, vendor: 'apple', architecture: 'metal-3' }, 'high'],
    ['Intel ancien', { ...desktop, vendor: 'intel', architecture: 'gen-9' }, 'low'],
    ['Intel intégré', { ...desktop, vendor: 'intel', architecture: 'gen-12lp' }, 'medium'],
    ['Intel Arc', { ...desktop, vendor: 'intel', architecture: 'xe-2hpg' }, 'high'],
    ['mobile', { ...mobile, deviceMemoryGb: 8 }, 'medium'],
    ['mobile sans info mémoire', mobile, 'medium'],
    ['mobile modeste', { ...mobile, deviceMemoryGb: 2 }, 'low'],
  ])('%s', (_name, profile, expected) => {
    expect(selectQualityTier(profile)).toBe(expected);
  });
});
