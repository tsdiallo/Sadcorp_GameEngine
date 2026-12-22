import { registerServiceWorker, startEngine } from '@engine';
import { createSandboxScene } from './scene.ts';

const container = document.querySelector<HTMLElement>('#app');
if (!container) throw new Error('Conteneur #app introuvable');

registerServiceWorker();
void startEngine(container, createSandboxScene);
