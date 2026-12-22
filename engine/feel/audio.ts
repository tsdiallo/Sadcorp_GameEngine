export interface PlayOptions {
  /** 0 à 1. */
  readonly volume?: number;
  /** Vitesse de lecture : 1 = normale, 2 = une octave plus haut. */
  readonly rate?: number;
}

export interface ToneOptions {
  readonly frequency: number;
  /** Fréquence atteinte en fin de son. Par défaut : constante. */
  readonly endFrequency?: number;
  readonly durationMs: number;
  readonly type?: OscillatorType;
  readonly volume?: number;
}

const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'keydown'] as const;

/**
 * Sons du jeu via Web Audio. Les navigateurs bloquent le son avant le premier geste :
 * le contexte est donc créé à ce moment-là, et tout son demandé plus tôt est ignoré.
 */
export class AudioManager {
  #context: AudioContext | null = null;
  #master: GainNode | null = null;
  #volume = 1;
  #muted = false;
  readonly #buffers = new Map<string, AudioBuffer>();
  readonly #abort = new AbortController();

  constructor() {
    const { signal } = this.#abort;
    // Écouteurs permanents : iOS peut interrompre le son à tout moment (appel, verrouillage).
    for (const type of GESTURES) {
      window.addEventListener(type, () => this.#unlock(), { signal, capture: true, passive: true });
    }
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.#run((context) => context.suspend());
        else this.#run((context) => context.resume());
      },
      { signal },
    );
  }

  /** `true` une fois le son autorisé par le navigateur. */
  get unlocked(): boolean {
    return this.#context?.state === 'running';
  }

  get volume(): number {
    return this.#volume;
  }

  set volume(value: number) {
    this.#volume = Math.min(1, Math.max(0, value));
    this.#applyVolume();
  }

  get muted(): boolean {
    return this.#muted;
  }

  set muted(value: boolean) {
    this.#muted = value;
    this.#applyVolume();
  }

  /** Charge et décode un fichier audio. Possible avant le premier geste. */
  async load(name: string, url: string): Promise<void> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Son introuvable : ${url} (HTTP ${response.status})`);
    const decoder = new OfflineAudioContext(1, 1, 44100);
    this.#buffers.set(name, await decoder.decodeAudioData(await response.arrayBuffer()));
  }

  play(name: string, { volume = 1, rate = 1 }: PlayOptions = {}): void {
    const buffer = this.#buffers.get(name);
    if (!buffer) throw new Error(`Son non chargé : « ${name} »`);
    const output = this.#output(volume);
    if (!output) return;
    const source = new AudioBufferSourceNode(output.context, { buffer, playbackRate: rate });
    source.connect(output);
    source.start();
  }

  /** Son synthétisé, sans fichier : utile pour prototyper. */
  tone({ frequency, endFrequency = frequency, durationMs, type = 'sine', volume = 0.5 }: ToneOptions): void {
    const output = this.#output(volume);
    if (!output) return;
    const { context } = output;
    const now = context.currentTime;
    const end = now + durationMs / 1000;
    const oscillator = new OscillatorNode(context, { type, frequency });
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, endFrequency), end);
    output.gain.setValueAtTime(volume, now);
    output.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(output);
    oscillator.start(now);
    oscillator.stop(end);
  }

  /** @internal Copie du son du jeu, pour l'enregistrer. `null` si le son n'est pas encore autorisé. */
  tap(): { readonly stream: MediaStream; release(): void } | null {
    const [context, master] = [this.#context, this.#master];
    if (!context || !master || context.state === 'closed') return null;
    const output = new MediaStreamAudioDestinationNode(context);
    master.connect(output);
    // Sans aucun son en cours, la piste n'émettrait rien et `MediaRecorder` attendrait sans fin.
    const silence = new ConstantSourceNode(context, { offset: 0 });
    silence.connect(output);
    silence.start();
    return {
      stream: output.stream,
      release: () => {
        silence.stop();
        master.disconnect(output);
      },
    };
  }

  dispose(): void {
    this.#abort.abort();
    this.#run((context) => context.close());
    this.#context = this.#master = null;
  }

  #output(volume: number): GainNode | null {
    if (!this.unlocked || !this.#context || !this.#master || volume <= 0) return null;
    const gain = new GainNode(this.#context, { gain: volume });
    gain.connect(this.#master);
    return gain;
  }

  #unlock(): void {
    // `pointerdown` au doigt n'autorise pas encore le son : on attend le geste qui compte.
    if (this.unlocked || navigator.userActivation?.isActive === false) return;
    if (!this.#context) {
      this.#context = new AudioContext({ latencyHint: 'interactive' });
      this.#master = new GainNode(this.#context);
      this.#master.connect(this.#context.destination);
      this.#applyVolume();
    }
    this.#run((context) => context.resume());
  }

  #applyVolume(): void {
    if (!this.#context || !this.#master) return;
    const gain = this.#muted ? 0 : this.#volume;
    // Rampe très courte : un changement instantané produit un clic audible.
    this.#master.gain.setTargetAtTime(gain, this.#context.currentTime, 0.01);
  }

  #run(action: (context: AudioContext) => Promise<void>): void {
    if (!this.#context || this.#context.state === 'closed') return;
    action(this.#context).catch((error: unknown) => console.warn('Audio indisponible :', error));
  }
}
