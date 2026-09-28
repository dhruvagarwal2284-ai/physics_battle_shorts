// Browser entry point. Driven by Playwright (see video/capture.js):
//   await PBS_init({scenario, defs, seed, fps, width, height})
//   await PBS_renderRange(start, count, mime) -> [base64 frame, ...]
// Frame i shows the battle state after i simulation frames.
(function () {
  'use strict';
  const PBS = window.PBS;
  let battle = null, renderer = null, canvas = null;

  async function loadFont() {
    const face = new FontFace('Anton', 'url(/assets/fonts/Anton-Regular.ttf)');
    await face.load();
    document.fonts.add(face);
    await document.fonts.ready;
  }

  window.PBS_init = async function (cfg) {
    await loadFont();
    canvas = document.getElementById('stage');
    canvas.width = cfg.width;
    canvas.height = cfg.height;
    battle = PBS.battle.createBattle({
      Matter: window.Matter,
      scenario: cfg.scenario,
      defs: cfg.defs,
      objects: PBS.objects,
      layout: PBS.layout.LAYOUT,
      seed: cfg.seed,
      fps: cfg.fps,
    });
    renderer = PBS.renderer.createRenderer(canvas, battle, {
      layout: PBS.layout.LAYOUT, objects: PBS.objects, scenario: cfg.scenario,
    });
    return { ok: true, fonts: document.fonts.check('40px "Anton"') };
  };

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  function encode(mime, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, mime, quality)).then(toBase64);
  }

  window.PBS_renderRange = async function (start, count, mime = 'image/png', quality) {
    while (battle.state.frame < start) battle.step();
    const out = [];
    for (let i = 0; i < count; i++) {
      if (battle.state.frame !== start + i) throw new Error(`frame desync ${battle.state.frame} != ${start + i}`);
      renderer.render();
      out.push(await encode(mime, quality));
      battle.step();
    }
    return out;
  };

  window.PBS_summary = () => battle.summary();
  // Profiling helper: time draw vs PNG encode over the next `count` frames.
  window.PBS_profile = async function (count) {
    let draw = 0, enc = 0;
    for (let i = 0; i < count; i++) {
      const t0 = performance.now();
      renderer.render();
      const ctx = canvas.getContext('2d'); ctx.getImageData(0, 0, 1, 1); // flush GPU work
      const t1 = performance.now();
      await encode('image/png');
      enc += performance.now() - t1; draw += t1 - t0;
      battle.step();
    }
    return { drawMs: draw / count, encodeMs: enc / count };
  };
  // Run a fresh copy of the battle to completion without rendering (determinism checks).
  window.PBS_runHeadless = (cfg) => PBS.battle.runHeadless({
    Matter: window.Matter, scenario: cfg.scenario, defs: cfg.defs, objects: PBS.objects,
    layout: PBS.layout.LAYOUT, seed: cfg.seed, fps: cfg.fps,
  }).summary();
  window.PBS_ready = true;
})();
