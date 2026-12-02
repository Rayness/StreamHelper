import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '@shared/defaults';
import type { AppContext } from '../src/main/core/context';
import { EventBus } from '../src/main/core/eventBus';
import { StateHub } from '../src/main/core/state';
import { OverlayTests } from '../src/main/features/overlayTests';
import { AlertQueue } from '../src/main/features/alerts';
import { EmoteRain } from '../src/main/features/emotes';
import { newEventScene } from '@shared/eventStudio';
import { sampleEvent } from '@shared/alerts';
import type { TtsAudio } from '@shared/types';

const queues: AlertQueue[] = [];
afterEach(() => {
  queues.splice(0).forEach((queue) => queue.dispose());
  vi.useRealTimers();
});
function setup() {
  const settings = defaultSettings('ru');
  const bus = new EventBus();
  const toast = vi.fn();
  const ctx = {bus,settings:{get:(key:keyof typeof settings) => settings[key]},state:new StateHub(bus),toast} as unknown as AppContext;
  const show = vi.fn(), broadcast = vi.fn(), display = vi.fn(), realEvent = vi.fn();
  const synthesize = vi.fn(async (): Promise<TtsAudio> => ({ url: '/tts/test.wav', effect: 'robot', durationMs: 12000 }));
  const queue = new AlertQueue(ctx,show,vi.fn(),synthesize); queues.push(queue);
  new EmoteRain(ctx,{broadcast} as any);
  bus.on('event',realEvent);
  return {settings,bus,ctx,show,broadcast,display,realEvent,queue,synthesize,toast,tests:new OverlayTests(ctx,queue,broadcast,display)};
}

describe('isolated overlay tests with emote rain active', () => {
  it.each(['follow','sub','donation','raid','cheer','redemption'] as const)('tests %s only in alerts without running real-event listeners', (type) => {
    const f = setup(); f.settings.alerts.types[type].enabled=false;
    f.tests.alert(type);
    expect(f.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({type}));
    expect(f.realEvent).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
    expect(f.display).not.toHaveBeenCalled();
    expect(f.settings.alerts.types[type].enabled).toBe(false);
  });
  it.each([['events','donation','event'],['rewards','redemption','reward'],['collab','raid','collabRaid']] as const)('tests %s only in its own overlay', (kind,type,message) => {
    const f=setup(); f.tests.widget(kind,type);
    expect(f.broadcast).toHaveBeenCalledExactlyOnceWith(kind,expect.objectContaining({type:message}));
    expect(f.show).not.toHaveBeenCalled();
    expect(f.realEvent).not.toHaveBeenCalled();
    expect(f.display.mock.calls.length).toBe(kind==='events'?1:0);
  });
  it('tests the exact selected donation level, including disabled levels and identical thresholds', () => {
    const f=setup();
    f.settings.alerts.donationTiers=[
      {id:'first',minAmount:100,variant:{...f.settings.alerts.types.donation,title:'first'}},
      {id:'second',minAmount:100,variant:{...f.settings.alerts.types.donation,title:'second',enabled:false},style:{...f.settings.alerts.style,fontSize:90}},
    ];
    f.tests.alert('donation',100,'second');
    expect(f.show).toHaveBeenCalledWith(expect.objectContaining({title:'second',style:expect.objectContaining({fontSize:90})}));
    expect(f.realEvent).not.toHaveBeenCalled();
  });
  it('tests the base donation template even if a matching level exists', () => {
    const f=setup(); f.settings.alerts.donationTiers=[{id:'tier',minAmount:1,variant:{...f.settings.alerts.types.donation,title:'level'}}];
    f.tests.alert('donation');
    expect(f.show.mock.calls[0][0].title).not.toBe('level');
  });
  it('continues to burst emotes for a real subscription', () => {
    const f=setup(); f.bus.emit('event',{id:'live',source:'twitch',timestamp:Date.now(),userName:'Ann',type:'sub',tier:'1000',isPrime:false});
    expect(f.broadcast).toHaveBeenCalledWith('emotes',expect.objectContaining({type:'emotes',burst:true}));
    expect(f.show).toHaveBeenCalledTimes(1);
  });
});

describe('donation speech in the alerts overlay', () => {
  it('uses the raw message and the matching tier even when a published Studio scene replaces the alert', async () => {
    const f = setup();
    const scene = { ...newEventScene('donation'), id: 'scene', published: true, durationSec: 1 };
    const alerts = f.settings.alerts;
    alerts.studio = { ...alerts.studio!, enabled: true, scenes: [scene], bindings: { donation: scene.id } };
    alerts.donationTiers = [{ id: 'vip', minAmount: 100, variant: { ...alerts.types.donation, message: 'Hidden', tts: true, ttsVoice: 'robot' } }];
    const event = sampleEvent('donation', 'ru', f.settings.currency, 100);
    f.bus.emit('event', event);
    expect(f.synthesize).toHaveBeenCalledExactlyOnceWith({ text: expect.stringContaining('Отличный стрим!'), voice: 'robot' });
    expect(f.show).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(f.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: 'Hidden',
      durationSec: 12.6,
      scene: expect.objectContaining({ document: expect.objectContaining({ id: 'scene' }) }),
      speech: { url: '/tts/test.wav', effect: 'robot', durationMs: 12000, delayMs: 0 },
    }));
    expect(f.queue.activeAlert?.speech).toBeUndefined();
  });

  it('starts a test with the default voice from older settings and keeps the alert on synthesis failure', async () => {
    const f = setup();
    f.settings.alerts.types.donation.tts = true;
    f.synthesize.mockRejectedValueOnce(new Error('voice unavailable'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      f.tests.alert('donation');
      await Promise.resolve();
      expect(f.synthesize).toHaveBeenCalledExactlyOnceWith({ text: expect.any(String), voice: 'female' });
      expect(f.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'donation', durationSec: 8 }));
      expect(f.show.mock.calls[0][0].speech).toBeUndefined();
      expect(f.toast).toHaveBeenCalledWith('error', 'alerts.speechError');
      expect(f.realEvent).not.toHaveBeenCalled();
    } finally { warning.mockRestore(); }
  });

  it('ignores a synthesis result after skip and advances to an alert with an empty message', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.settings.alerts.types.donation.tts = true;
    let finish!: (audio: TtsAudio) => void;
    f.synthesize.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    f.tests.alert('donation');
    f.queue.enqueueEvent({ type: 'donation', id: 'empty', source: 'test', timestamp: 0, userName: 'Ann', amount: 1, currency: 'RUB', message: '  ' });
    f.queue.skip();
    finish({ url: '/tts/skipped.wav', effect: 'none', durationMs: 1000 });
    await vi.advanceTimersByTimeAsync(600);
    expect(f.synthesize).toHaveBeenCalledTimes(1);
    expect(f.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'empty' }));
  });
});
