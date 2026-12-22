import type { Point3 } from '../assets/collider.ts';
import type { LevelTriggerData } from './format.ts';

const RADIANS = Math.PI / 180;

/** `true` si un point du monde est dans la zone, dont la base est à l'altitude `floor`. */
export function isInTrigger({ shape, position, heading = 0, size }: LevelTriggerData, floor: number, point: Point3): boolean {
  if (point.y < floor || point.y > floor + size[1]) return false;
  const [dx, dz] = [point.x - position[0], point.z - position[2]];
  const [cos, sin] = [Math.cos(heading * RADIANS), Math.sin(heading * RADIANS)];
  // Ramené dans la boîte de la zone : les bords sont à ±1.
  const across = (dx * cos - dz * sin) / (size[0] / 2);
  const along = (dx * sin + dz * cos) / (size[2] / 2);
  return shape === 'box' ? Math.abs(across) <= 1 && Math.abs(along) <= 1 : across * across + along * along <= 1;
}
