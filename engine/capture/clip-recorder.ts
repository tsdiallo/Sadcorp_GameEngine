import type { AudioManager } from '../feel/audio.ts';
import { applyStyles, FONT } from '../ui/styles.ts';
import { withWebmDuration } from './webm-duration.ts';

export interface ClipRecorderOptions {
  /** Durée au bout de laquelle l'enregistrement s'arrête seul. Par défaut 10 s. */
  readonly maxSeconds?: number;
  /** Début du nom de fichier. Par défaut « clip ». */
  readonly name?: string;
}

/** VP8 d'abord : bien plus léger à encoder que VP9, donc moins d'images perdues en jeu. */
const FORMATS = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
const BITS_PER_PIXEL = 6;
const BITRATE_LIMITS = [4e6, 24e6] as const;
const NOTICE_MS = 4000;
/** Au-delà, l'encodeur ne démarrera plus : son suspendu par le système, par exemple. */
const START_TIMEOUT_MS = 5000;

/** Enregistre le rendu et le son du jeu, sans l'interface HTML, puis télécharge le fichier. */
export class ClipRecorder {
  /** Indicateur « REC », placé par le moteur au-dessus du jeu. */
  readonly element = document.createElement('div');
  readonly #canvas: HTMLCanvasElement;
  readonly #audio: AudioManager;
  readonly #maxMs: number;
  readonly #name: string;
  #recorder: MediaRecorder | null = null;
  #finish: (() => void) | null = null;
  #noticeTimer = 0;

  /** @internal Utiliser `context.createClipRecorder`. */
  constructor(
    canvas: HTMLCanvasElement,
    audio: AudioManager,
    { maxSeconds = 10, name = 'clip' }: ClipRecorderOptions,
    signal: AbortSignal,
  ) {
    this.#canvas = canvas;
    this.#audio = audio;
    this.#maxMs = maxSeconds * 1000;
    this.#name = name;
    this.element.dataset.engineClip = 'idle';
    this.element.setAttribute('role', 'status');
    applyStyles(this.element, {
      position: 'absolute',
      left: '50%',
      top: 'calc(104px + env(safe-area-inset-top))',
      transform: 'translateX(-50%)',
      padding: '4px 12px',
      borderRadius: '999px',
      background: 'rgb(10 14 22 / 78%)',
      color: '#fff',
      font: FONT,
      fontWeight: '600',
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
      visibility: 'hidden',
    });
    // Onglet masqué : le rendu s'arrête, on garde ce qui est déjà filmé.
    document.addEventListener('visibilitychange', () => document.hidden && this.stop(), { signal });
    signal.addEventListener('abort', () => this.stop());
  }

  get recording(): boolean {
    return this.#recorder !== null;
  }

  toggle(): void {
    if (this.recording) this.stop();
    else this.start();
  }

  start(): void {
    if (this.recording) return;
    const format =
      typeof MediaRecorder === 'undefined' ? undefined : FORMATS.find((type) => MediaRecorder.isTypeSupported(type));
    if (!format || !('captureStream' in this.#canvas)) {
      this.#notice('Enregistrement impossible sur ce navigateur');
      return;
    }
    const { width, height } = this.#canvas;
    const [low, high] = BITRATE_LIMITS;
    const sound = this.#audio.tap();
    let stream: MediaStream | null = null;
    const release = () => {
      stream?.getTracks().forEach((track) => track.stop());
      sound?.release();
    };
    try {
      stream = this.#canvas.captureStream();
      for (const track of sound?.stream.getAudioTracks() ?? []) stream.addTrack(track);
      const recorder = new MediaRecorder(stream, {
        mimeType: format,
        videoBitsPerSecond: Math.min(high, Math.max(low, width * height * BITS_PER_PIXEL)),
      });
      this.#record(recorder, release);
    } catch (error) {
      release();
      console.warn('Enregistrement impossible :', error);
      this.#notice('Enregistrement impossible');
    }
  }

  stop(): void {
    this.#finish?.();
  }

  #record(recorder: MediaRecorder, release: () => void): void {
    const chunks: Blob[] = [];
    let startedAt = 0;
    let durationMs = 0;
    let failed = false;
    // Arrêt demandé avant la première tranche de l'encodeur : on l'attend, sinon le clip serait vide.
    let stopRequestedAt = 0;
    const stopNow = () => {
      if (recorder.state === 'inactive') return;
      durationMs = startedAt ? performance.now() - startedAt : 0;
      recorder.stop();
    };
    recorder.ondataavailable = ({ data }) => {
      if (data.size > 0) chunks.push(data);
      if (stopRequestedAt && chunks.length > 0) stopNow();
    };
    const requestedAt = performance.now();
    const show = () => {
      const now = performance.now();
      if (!startedAt && now - requestedAt > START_TIMEOUT_MS) return stopNow();
      if (stopRequestedAt) {
        if (now - stopRequestedAt > START_TIMEOUT_MS) return stopNow();
        return this.#show('recording', '● Finalisation du clip…', '#ff5a4d');
      }
      const elapsed = startedAt ? now - startedAt : 0;
      if (elapsed >= this.#maxMs) this.stop();
      else this.#show('recording', `● REC ${(elapsed / 1000).toFixed(1)} / ${this.#maxMs / 1000} s`, '#ff5a4d');
    };
    // L'encodeur met un instant à démarrer : le chronomètre l'attend, l'indicateur non.
    recorder.onstart = () => {
      startedAt = performance.now();
    };
    const refresh = window.setInterval(show, 50);
    show();
    recorder.onerror = (event) => {
      failed = true;
      console.warn('Enregistrement interrompu :', event);
    };
    recorder.onstop = () => {
      window.clearInterval(refresh);
      durationMs ||= startedAt ? performance.now() - startedAt : 0;
      release();
      this.#recorder = this.#finish = null;
      if (chunks.length === 0) {
        this.#notice('Enregistrement vide, réessaie');
        return;
      }
      void this.#save(new Blob(chunks, { type: recorder.mimeType }), durationMs, failed);
    };
    this.#recorder = recorder;
    this.#finish = () => {
      if (recorder.state === 'inactive' || stopRequestedAt) return;
      if (chunks.length > 0) return stopNow();
      stopRequestedAt = performance.now();
      recorder.requestData();
    };
    // Tranches d'une seconde : une erreur en cours de route laisse un fichier exploitable.
    recorder.start(1000);
  }

  async #save(clip: Blob, durationMs: number, failed: boolean): Promise<void> {
    const isWebm = clip.type.includes('webm');
    let file = clip;
    if (isWebm) {
      const bytes = new Uint8Array(await clip.arrayBuffer());
      file = new Blob([withWebmDuration(bytes, durationMs)], { type: 'video/webm' });
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '');
    link.href = url;
    link.download = `${this.#name}-${stamp}.${isWebm ? 'webm' : 'mp4'}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    const seconds = (durationMs / 1000).toFixed(1);
    this.#notice(failed ? `Clip interrompu, ${seconds} s enregistrées` : `Clip de ${seconds} s enregistré`);
  }

  #show(state: 'idle' | 'recording' | 'notice', text = '', color = '#fff'): void {
    window.clearTimeout(this.#noticeTimer);
    this.element.dataset.engineClip = state;
    this.element.textContent = text;
    applyStyles(this.element, { color, visibility: state === 'idle' ? 'hidden' : 'visible' });
  }

  #notice(text: string): void {
    this.#show('notice', text);
    this.#noticeTimer = window.setTimeout(() => this.#show('idle'), NOTICE_MS);
  }
}
