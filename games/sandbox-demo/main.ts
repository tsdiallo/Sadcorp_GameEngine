import { registerServiceWorker, startEngine } from '@engine';
import { createDemoScene } from './scene.ts';

const container = document.querySelector<HTMLElement>('#app');
if (!container) throw new Error('Conteneur #app introuvable');

registerServiceWorker();
void startEngine(container, createDemoScene, { antialias: false }); // `createPostProcess` s'en charge.
