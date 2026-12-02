// Shared WAV playback for the chat and donation overlays.
SH.createSpeechPlayer = function () {
  let ctx = null;
  let audio = null;
  let nodes = [];

  function stop() {
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio = null;
    }
    for (const node of nodes) {
      try { node.stop?.(); node.disconnect(); } catch {}
    }
    nodes = [];
  }

  function connectEffect(source, effect, volume) {
    const out = ctx.createGain();
    out.gain.value = volume;
    out.connect(ctx.destination);
    nodes.push(source, out);
    if (effect === 'robot') {
      const ring = ctx.createGain();
      ring.gain.value = 0;
      const osc = ctx.createOscillator();
      osc.frequency.value = 55;
      osc.connect(ring.gain);
      osc.start();
      const dry = ctx.createGain();
      dry.gain.value = 0.35;
      source.connect(ring);
      source.connect(dry);
      ring.connect(out);
      dry.connect(out);
      nodes.push(ring, osc, dry);
    } else if (effect === 'radio') {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 450;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2800;
      const shape = ctx.createWaveShaper();
      shape.curve = Float32Array.from({ length: 256 }, (_, i) => Math.tanh((i / 128 - 1) * 3));
      source.connect(hp);
      hp.connect(lp);
      lp.connect(shape);
      shape.connect(out);
      nodes.push(hp, lp, shape);
    } else if (effect === 'echo') {
      const delay = ctx.createDelay(1);
      delay.delayTime.value = 0.16;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.42;
      const wet = ctx.createGain();
      wet.gain.value = 0.55;
      source.connect(out);
      source.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(wet);
      wet.connect(out);
      nodes.push(delay, feedback, wet);
    }
  }

  function play({ url, effect }, volume) {
    stop();
    if (SH.preview || volume <= 0) return;
    const track = audio = new Audio(url);
    track.volume = volume;
    if (effect !== 'none') {
      try {
        ctx ??= new AudioContext();
        const apply = () => {
          if (audio !== track || track.ended || ctx.state !== 'running') return;
          connectEffect(ctx.createMediaElementSource(track), effect, volume);
          track.volume = 1;
        };
        if (ctx.state === 'running') apply();
        else void ctx.resume().then(apply).catch(() => undefined);
      } catch {}
    }
    void track.play().catch(() => undefined);
  }

  return { play, stop };
};
