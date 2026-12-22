import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Le premier geste débloque le son, à condition d'en être un.
 *
 * Au doigt, `pointerdown` n'est pas une activation pour le navigateur : seuls
 * `pointerup` et `touchend` le sont. L'écouteur, armé pour une fois, se
 * consommait donc sur l'événement qui ne compte pas.
 */

/** L'utilisateur vient-il d'activer la page, au sens de la spécification HTML ? */
let activated = false;
let contexts: FakeContext[] = [];

class FakeContext extends EventTarget {
  state = 'suspended';
  currentTime = 0;
  onstatechange: (() => void) | null = null;
  constructor() {
    super();
    contexts.push(this);
  }
  become(state: string) {
    this.state = state;
    this.onstatechange?.();
  }
  async resume() {
    if (activated) this.become('running');
  }
  decodeAudioData = () => Promise.reject(new Error('sans son'));
}

let page: EventTarget & { listening?: number };
const touch = () => {
  page.dispatchEvent(new Event('pointerdown'));
  activated = true;
  page.dispatchEvent(new Event('pointerup'));
  page.dispatchEvent(new Event('touchend'));
  activated = false;
};

beforeEach(async () => {
  activated = false;
  contexts = [];
  page = new EventTarget();
  vi.resetModules();
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
  (await import('../src/audio')).initAudio();
});
afterEach(() => void vi.unstubAllGlobals());

describe('le déverrouillage du son', () => {
  it('attend le geste qui compte, au doigt', () => {
    touch();
    expect(contexts[0]?.state).toBe('running');
  });

  it('réessaie tant que le navigateur refuse', () => {
    page.dispatchEvent(new Event('pointerup'));
    expect(contexts[0]?.state).toBe('suspended');
    touch();
    expect(contexts[0]?.state).toBe('running');
  });

  it('reprend au premier geste après un appel téléphonique', () => {
    touch();
    contexts[0].become('interrupted');
    touch();
    expect(contexts[0].state).toBe('running');
  });

  it('n’écoute plus une fois le son lancé', () => {
    touch();
    const resume = vi.spyOn(contexts[0], 'resume');
    touch();
    expect(resume).not.toHaveBeenCalled();
    expect(contexts).toHaveLength(1);
  });
});
