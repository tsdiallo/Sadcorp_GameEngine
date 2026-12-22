/**
 * Ressort amorti, intégré de façon implicite : stable quels que soient la raideur et le pas.
 * `damping` 1 = retour sans rebond ; moins de 1 = léger dépassement.
 */
export class Spring {
  value: number;
  velocity = 0;

  constructor(value = 0) {
    this.value = value;
  }

  /** Saute directement à une valeur, sans élan. */
  snap(value: number): void {
    this.value = value;
    this.velocity = 0;
  }

  step(target: number, frequencyHz: number, damping: number, dt: number): number {
    const omega = 2 * Math.PI * frequencyHz;
    const f = 1 + 2 * dt * damping * omega;
    const pull = dt * omega * omega;
    const inverse = 1 / (f + dt * pull);
    const { value, velocity } = this;
    this.value = (f * value + dt * velocity + dt * pull * target) * inverse;
    this.velocity = (velocity + pull * (target - value)) * inverse;
    return this.value;
  }
}
