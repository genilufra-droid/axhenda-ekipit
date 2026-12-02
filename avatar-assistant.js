/* Voice assistant window ("avatar"): state machine, Albanian summary of a task draft
 * and a speaker with fallbacks. Dependency-free; works in the browser and in
 * Node tests. Everything that touches the page or hardware is injected.
 *
 * The window is only a presentation layer around the dictation that already exists:
 * it never records, never saves a task and never sends a notification. The owner
 * confirms in the confirmation window, and notifying stays his own click.
 *
 * Voice, best first:
 *   1. server voice  (Supabase function "assistant-speak", Gemini; WAV <audio> + WebAudio)
 *   2. the browser's own Albanian voice, when the phone has one
 *   3. text only (the avatar still "talks" on screen, nothing is spoken)
 */
(function (root) {
  'use strict';

  const MONTHS = ['janar', 'shkurt', 'mars', 'prill', 'maj', 'qershor', 'korrik', 'gusht', 'shtator', 'tetor', 'nëntor', 'dhjetor'];
  const PRIORITY = { Ulet: 'e ulët', Mesme: 'e mesme', Lart: 'e lartë' };
  const MAX_SPOKEN = 600;          // longer texts are shown, never sent to the voice service
  const SERVER_WAIT_MS = 16000;    // after this the browser voice / text takes over
  const FAIL_BACKOFF_MS = 60000;   // do not retry a failing voice service on every sentence
  const AUTH_BACKOFF_MS = 600000;

  const isoParts = value => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const dayNumber = value => {
    const p = isoParts(value);
    return p ? Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000) : null;
  };

  /* "2026-10-29" -> "nesër" / "29 tetor". Only an exact calendar date is spoken. */
  function speakDate(iso, today) {
    const p = isoParts(iso);
    if (!p) return '';
    const here = dayNumber(iso), now = dayNumber(today);
    if (here != null && now != null) {
      if (here === now) return 'sot';
      if (here === now + 1) return 'nesër';
      if (here === now + 2) return 'pasnesër';
    }
    const t = isoParts(today);
    const sameYear = t && t[0] === p[0];
    return p[2] + ' ' + MONTHS[p[1] - 1] + (sameYear ? '' : ' ' + p[0]);
  }

  const clip = (text, max) => {
    const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    return value.length > max ? value.slice(0, max - 1).trim() + '…' : value;
  };

  /* Diella-style salutation: follows the hour of day, like e-Albania's assistant. */
  function partOfDay(hour) {
    const h = typeof hour === 'number' ? hour : new Date().getHours();
    if (h >= 5 && h < 12) return 'Mirëmëngjes';
    if (h >= 12 && h < 17) return 'Mirëdita';
    return 'Mirëmbrëma';
  }

  /* Personalized Albanian greeting for the logged-in user (Owner or Employee).
   * Diella-style: warm salutation by hour + the user's real name + simple, natural
   * language that immediately orients them on what to do next. */
  function greeting(name, options) {
    const who = clip(name, 60);
    const opts = options || {};
    const hello = partOfDay(opts.hour) + (who ? ', ' + who + '!' : '!');
    if (opts.role === 'employee') {
      const count = typeof opts.openCount === 'number' ? opts.openCount : null;
      if (count === 0) return hello + ' Aktualisht nuk ke detyra në pritje. Si mund të të ndihmoj sot?';
      if (count === 1) return hello + ' Ke 1 detyrë në pritje. Cilën detyrë do të pranosh, raportosh ose shënosh të kryer?';
      if (count != null && count > 1) return hello + ' Ke ' + count + ' detyra në pritje. Cilën detyrë do të pranosh, raportosh ose shënosh të kryer?';
      return hello + ' Cilën detyrë do të pranosh, raportosh ose shënosh të kryer?';
    }
    return who
      ? hello + ' Çfarë detyre do të shkruajmë sot?'
      : hello + ' Çfarë detyre do të shkruajmë sot?';
  }

  /* Diella-style orientation: answers simple questions from LIVE data and, when the
   * request is unclear, explains what the assistant can do instead of failing. */
  function guidance(role) {
    if (role === 'employee') {
      return 'Nuk jam e sigurt që e kuptova saktë. Unë mund të: lexoj detyrat e tua në pritje; ' +
        'shënoj një detyrë si të pranuar ose të kryer; shtoj një raport pune me zë; ose të përgjigjem ' +
        'pyetjeve të thjeshta si "sa detyra kam" dhe "sa është ora". Provo të ma thuash edhe një herë me fjalë të thjeshta.';
    }
    return 'Nuk jam e sigurt që e kuptova saktë. Unë mund të: shkruaj detyra me zë (titull, punonjës, afat, prioritet); ' +
      'të tregoj sa detyra janë të hapura dhe cilat; ose të përgjigjem pyetjeve të thjeshta si "sa është ora" dhe "çfarë mund të bësh". ' +
      'Provo të ma thuash edhe një herë me fjalë të thjeshta.';
  }

  function answerQuestion(text, ctx) {
    const raw = String(text == null ? '' : text).toLowerCase().replace(/\s+/g, ' ').trim();
    if (!raw) return null;
    const c = ctx || {};
    const now = c.now instanceof Date ? c.now : new Date();

    if (/faleminderit|falënderoj|te falenderoj/.test(raw)) {
      return 'Me kënaqësi! Jam këtu sa herë të duash, ditë e natë.';
    }
    if (/mirupafshim|natën e mirë|naten e mire|tungmirë|tung mire/.test(raw)) {
      return 'Mirupafshim! Detyrat dhe njoftimet vazhdojnë edhe kur ti mungon.';
    }
    if (/kush je|si quhesh|çfarë je|cfare je|çfarë bën|cfare ben|çfarë mund të bësh|cfare mund te bësh|si funksionon|ndihmë|ndihmo/.test(raw)) {
      return c.role === 'employee'
        ? 'Unë jam asistentja e Axhendës: të lexoj detyrat në pritje, pranoj ose shënoj të kryera detyrat me zë, ' +
          'shtoj raporte pune dhe të përgjigjem me zë në shqip, 24 orë në 7 ditë.'
        : 'Unë jam asistentja e Axhendës: shkruaj detyra nga zëri yt (titull, punonjës, afat, prioritet), ' +
          'të tregoj detyrat e hapura dhe të përgjigjem me zë në shqip, 24 orë në 7 ditë.';
    }
    if (/sa është ora|sa eshte ora|sa është saat|çfarë date|cfare date|data sot|çfarë dita|cfare dita/.test(raw)) {
      const days = ['e diel', 'e hënë', 'e martë', 'e mërkurë', 'e enjte', 'e premte', 'e shtunë'];
      const months = ['janar', 'shkurt', 'mars', 'prill', 'maj', 'qershor', 'korrik', 'gusht', 'shtator', 'tetor', 'nëntor', 'dhjetor'];
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      return 'Sot është ' + days[now.getDay()] + ', ' + now.getDate() + ' ' + months[now.getMonth()] +
        (now.getFullYear() ? ' ' + now.getFullYear() : '') + ', ora ' + hh + ':' + mm + '.';
    }
    if (c.role === 'employee') {
      if (/detyrat e mia|çfarë detyrash kam|cfare detyrash kam|detyra kam|listën e detyrave|listen e detyrave/.test(raw)) {
        return summarizeEmployeeTasks(c.myTasks || [], { today: c.today });
      }
      return null;
    }
    if (/sa detyra|detyra të hapura|detyra te hapura|detyra kanë mbetur|detyra kane mbetur|çfarë detyrash ka|cfare detyrash ka/.test(raw)) {
      const open = Array.isArray(c.openTasks) ? c.openTasks.filter(t => t && !t.done) : null;
      if (open) {
        if (!open.length) return 'Aktualisht ekipi nuk ka asnjë detyrë të hapur. Mund të diktojmë një të re kur të duash.';
        const top = open.slice(0, 3).map(t => clip(t.title, 60));
        return 'Ekipi ka ' + open.length + ' detyra të hapura' + (top.length ? ': ' + top.join('; ') : '') + '.';
      }
      if (typeof c.openCount === 'number') {
        return c.openCount === 1 ? 'Aktualisht ekipi ka 1 detyrë të hapur.' : 'Aktualisht ekipi ka ' + c.openCount + ' detyra të hapura.';
      }
      return null;
    }
    return null;
  }

  /* What the assistant says (and writes) when an owner task proposal is ready. */
  function summarize(draft, options) {
    const d = draft || {};
    const today = options && options.today;
    const parts = ['E përgatita detyrën: ' + (clip(d.title, 140) || 'pa titull') + '.'];
    parts.push(d.assignee ? 'Për ' + clip(d.assignee, 100) + '.' : 'Nuk ka punonjës të zgjedhur.');
    const when = speakDate(d.due, today);
    parts.push(when ? 'Afati: ' + when + '.' : 'Nuk ka afat.');
    parts.push('Prioriteti ' + (PRIORITY[d.priority] || PRIORITY.Mesme) + '.');
    parts.push('Kontrollo fushat dhe shtyp “Konfirmo dhe dërgo”. Njoftimin e zgjedh vetë.');
    return parts.join(' ');
  }

  /* Reads an employee's open assigned tasks aloud in natural Albanian. */
  function summarizeEmployeeTasks(tasks, options) {
    const open = Array.isArray(tasks) ? tasks.filter(t => t && !t.done) : [];
    const today = options && options.today;
    if (!open.length) return 'Aktualisht nuk ke asnjë detyrë të hapur në pritje.';
    const shown = open.slice(0, 4).map((t, idx) => {
      const when = speakDate(t.due, today);
      return (idx + 1) + '. ' + clip(t.title, 90) + (when ? ' (afati: ' + when + ')' : '');
    });
    const extra = open.length > 4 ? ' Dhe ' + (open.length - 4) + ' të tjera.' : '';
    const intro = open.length === 1 ? 'Ke 1 detyrë në pritje: ' : 'Ke ' + open.length + ' detyra në pritje: ';
    return intro + shown.join('; ') + '.' + extra + ' Thuaj cilën ke pranuar, përfunduar ose çfarë do të raportosh.';
  }

  /* Reads an employee's prepared task update before confirmation. */
  function summarizeEmployeeAction(proposal) {
    const p = proposal || {};
    const title = clip(p.taskTitle, 110);
    const target = title ? 'detyrën “' + title + '”' : 'detyrën tënde';
    if (p.action === 'complete') {
      return 'Gati për konfirmim: po shënon si të kryer ' + target + '. Kontrollo shënimin dhe shtyp “Konfirmo veprimin”.';
    }
    if (p.action === 'acknowledge') {
      return 'Gati për konfirmim: po pranon ' + target + '. Kontrollo dhe shtyp “Konfirmo veprimin”.';
    }
    return 'Gati për konfirmim: po shton raport pune te ' + (title ? '“' + title + '”' : 'detyra jote') + '. Kontrollo dhe shtyp “Konfirmo veprimin”.';
  }

  /* ---------- speaker ---------- */
  const decodeBase64 = base64 => (typeof atob === 'function' ? atob : s => Buffer.from(s, 'base64').toString('binary'))(base64);

  function pcmToFloat32(base64) {
    const binary = decodeBase64(base64);
    const length = binary.length >> 1;
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      let v = binary.charCodeAt(i * 2) | (binary.charCodeAt(i * 2 + 1) << 8);
      if (v & 0x8000) v -= 0x10000;
      out[i] = v / 32768;
    }
    return out;
  }

  /* Wraps raw 16-bit mono little-endian PCM into a standard RIFF WAVE byte array. */
  function pcmToWav(base64, sampleRate) {
    const rate = Number(sampleRate) || 24000;
    const binary = decodeBase64(base64);
    const dataLen = binary.length & ~1;
    const buf = new ArrayBuffer(44 + dataLen);
    const view = new DataView(buf);
    const out = new Uint8Array(buf);
    const put = (offset, str) => { for (let i = 0; i < str.length; i++) out[offset + i] = str.charCodeAt(i); };
    put(0, 'RIFF');
    view.setUint32(4, 36 + dataLen, true);
    put(8, 'WAVE');
    put(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    put(36, 'data');
    view.setUint32(40, dataLen, true);
    for (let i = 0; i < dataLen; i++) out[44 + i] = binary.charCodeAt(i) & 0xff;
    return out;
  }

  async function explainVoiceError(result) {
    const direct = result && result.data && typeof result.data.error === 'string' ? result.data.error.trim() : '';
    if (direct) return direct.slice(0, 140);
    const err = result && result.error;
    const ctx = err && err.context;
    if (ctx && typeof ctx === 'object') {
      try {
        const res = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
        if (typeof res.json === 'function') {
          const body = await res.json();
          if (body && typeof body.error === 'string' && body.error.trim()) return body.error.trim().slice(0, 140);
        }
      } catch (e) { /* ignore non-JSON body */ }
      const status = Number(ctx.status) || 0;
      if (status === 0) return 'pa lidhje me serverin';
      if (status === 404) return 'funksioni assistant-speak nuk është publikuar (404)';
      if (status === 401) return 'sesioni ka skaduar — hyr përsëri';
      if (status === 403) return 'vetëm Pronari mund ta përdorë zërin';
      if (status === 429) return 'kufiri falas i zërit u arrit';
      if (status === 500) return 'zëri nuk është konfiguruar (GEMINI_API_KEY)';
      if (status === 504) return 'zëri i serverit u vonua';
      return 'zëri në server ktheu HTTP ' + status;
    }
    const msg = String((err && err.message) || '').trim();
    return msg ? msg.slice(0, 140) : 'zëri në server dështoi';
  }

  function createSpeaker(o) {
    o = o || {};
    const timers = o.timers || { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) };
    const now = o.now || (() => Date.now());
    const waitMs = Number(o.serverWaitMs) > 0 ? Number(o.serverWaitMs) : SERVER_WAIT_MS;
    const cache = new Map();
    let token = 0, pending = null, downUntil = 0;

    const reportError = reason => { try { o.onError && o.onError(reason); } catch (e) { /* ignore */ } };
    const reportReady = () => { try { o.onReady && o.onReady(); } catch (e) { /* ignore */ } };

    function finish(result) {
      const p = pending;
      if (!p) return;
      pending = null;
      try { p.cleanup && p.cleanup(); } catch (e) { /* nothing to clean */ }
      p.resolve(result);
    }
    function stop() {
      token++;
      finish('stopped');
      try { o.speechSynthesis && o.speechSynthesis.cancel(); } catch (e) { /* no synthesis */ }
    }

    function withTimeout(promise, ms) {
      let id;
      return Promise.race([
        promise,
        new Promise((_, reject) => { id = timers.set(() => reject(new Error('timeout')), ms); }),
      ]).finally(() => timers.clear(id));
    }

    async function serverAudio(text) {
      if (cache.has(text)) return cache.get(text);
      const ctx = o.getAudioContext && o.getAudioContext();
      const canBuffer = !!(ctx && typeof ctx.createBuffer === 'function');
      const hasWav = typeof o.playWav === 'function';
      if (!o.invoke || (!canBuffer && !hasWav)) return null;
      const result = await withTimeout(o.invoke('assistant-speak', { body: { text } }), waitMs);
      if (result && (result.error || (result.data && result.data.error))) {
        const status = result.error && result.error.context && result.error.context.status;
        if (status !== 0) {
          downUntil = now() + (status === 401 || status === 403 ? AUTH_BACKOFF_MS : FAIL_BACKOFF_MS);
        }
        reportError(await explainVoiceError(result));
        return null;
      }
      const base64 = result && result.data && result.data.audioBase64;
      if (!base64) { downUntil = now() + FAIL_BACKOFF_MS; reportError('përgjigje pa audio nga serveri'); return null; }
      const match = /rate=(\d+)/.exec(String(result.data.mimeType || ''));
      const rate = match ? Number(match[1]) || 24000 : 24000;
      const samples = pcmToFloat32(base64);
      if (!samples.length) { downUntil = now() + FAIL_BACKOFF_MS; reportError('audio bosh nga serveri'); return null; }
      let buffer = null;
      if (canBuffer && !hasWav) {
        buffer = ctx.createBuffer(1, samples.length, rate);
        buffer.getChannelData(0).set(samples);
      }
      const entry = { buffer, base64, rate, length: samples.length };
      if (cache.size >= 20) cache.delete(cache.keys().next().value);
      cache.set(text, entry);
      return entry;
    }

    /* Phones suspend/interrupt WebAudio while the microphone is open; resume it before playing. */
    async function ensureRunning(ctx) {
      if (!ctx) return false;
      if (!ctx.state || ctx.state === 'running') return true;
      if (typeof ctx.resume === 'function') {
        try { await withTimeout(Promise.resolve(ctx.resume()), 800); } catch (e) { /* stayed locked */ }
      }
      return !ctx.state || ctx.state === 'running';
    }

    function playBuffer(ctx, entry, mine) {
      return new Promise(resolve => {
        let buffer = entry.buffer;
        if (!buffer && ctx.createBuffer) {
          const samples = pcmToFloat32(entry.base64);
          buffer = ctx.createBuffer(1, samples.length, entry.rate);
          buffer.getChannelData(0).set(samples);
          entry.buffer = buffer;
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        const maxMs = Math.max(2500, Math.ceil((entry.length / (entry.rate || 24000)) * 1000) + 1500);
        let guardId = timers.set(() => { guardId = null; if (mine === token) finish('server'); }, maxMs);
        pending = {
          resolve,
          cleanup() {
            if (guardId != null) { timers.clear(guardId); guardId = null; }
            source.onended = null;
            try { source.stop(); } catch (e) { /* already ended */ }
          },
        };
        source.onended = () => { if (mine === token) finish('server'); };
        try { source.start(); reportReady(); } catch (e) { finish('failed'); }
      });
    }

    function playWavElement(entry, mine) {
      return new Promise(resolve => {
        let stopWav = null;
        const maxMs = Math.max(2500, Math.ceil((entry.length / (entry.rate || 24000)) * 1000) + 1500);
        let guardId = timers.set(() => { guardId = null; if (mine === token) finish('server'); }, maxMs);
        pending = {
          resolve,
          cleanup() {
            if (guardId != null) { timers.clear(guardId); guardId = null; }
            try { stopWav && stopWav(); } catch (e) { /* already stopped */ }
          },
        };
        try {
          const wav = entry.wav || (entry.wav = pcmToWav(entry.base64, entry.rate));
          const ctl = o.playWav(wav, () => { if (mine === token) finish('server'); }, () => { if (mine === token) finish('failed'); });
          if (ctl && typeof ctl.stop === 'function') stopWav = () => ctl.stop();
          if (ctl && typeof ctl.started?.then === 'function') {
            ctl.started.then(ok => {
              if (mine !== token) return;
              if (ok === false) finish('failed');
              else reportReady();
            }, () => { if (mine === token) finish('failed'); });
          } else reportReady();
        } catch (e) { finish('failed'); }
      });
    }

    function albanianVoice() {
      try {
        const voices = (o.speechSynthesis && o.speechSynthesis.getVoices && o.speechSynthesis.getVoices()) || [];
        return voices.find(v => /^sq(\b|[-_])/i.test(String(v.lang || '')) || /albanian|shqip/i.test(String(v.name || ''))) || null;
      } catch (e) { return null; }
    }

    function browserSpeak(text, voice, mine) {
      return new Promise(resolve => {
        const u = new o.Utterance(text);
        u.voice = voice; u.lang = voice.lang || 'sq-AL'; u.rate = 0.95; u.pitch = 1;
        pending = { resolve, cleanup() { u.onend = null; u.onerror = null; } };
        u.onend = () => { if (mine === token) finish('browser'); };
        u.onerror = () => { if (mine === token) finish('failed'); };
        try { o.speechSynthesis.speak(u); } catch (e) { finish('failed'); }
      });
    }

    /* No voice at all: the avatar still "talks" on screen for as long as reading takes. */
    function silentSpeak(text, mine) {
      return new Promise(resolve => {
        const wait = Math.min(6000, 1200 + String(text).length * 45);
        let id = timers.set(() => { id = null; if (mine === token) finish('text'); }, wait);
        pending = { resolve, cleanup() { if (id != null) timers.clear(id); } };
      });
    }

    async function speak(text) {
      const value = String(text == null ? '' : text).trim();
      stop();
      const mine = token;
      if (!value) return 'text';
      if (value.length <= MAX_SPOKEN && now() >= downUntil) {
        try {
          const entry = await serverAudio(value);
          if (mine !== token) return 'stopped';
          if (entry) {
            // Prefer HTMLAudioElement (<audio playsinline>) on browsers: plays through the
            // media speaker channel even when iPhone's silent switch is on or after mic capture.
            if (typeof o.playWav === 'function') {
              const playedWav = await playWavElement(entry, mine);
              if (playedWav === 'server' || playedWav === 'stopped') return playedWav;
            }
            if (mine !== token) return 'stopped';
            const ctx = o.getAudioContext && o.getAudioContext();
            if (ctx && await ensureRunning(ctx)) {
              if (mine !== token) return 'stopped';
              const played = await playBuffer(ctx, entry, mine);
              if (played === 'server' || played === 'stopped') return played;
            }
            reportError('audioja u bllokua nga pajisja — prek ekranin ose rrit volumin');
          }
        } catch (e) {
          downUntil = now() + FAIL_BACKOFF_MS;
          reportError(e && e.message === 'timeout' ? 'zëri i serverit u vonua' : 'zëri në server dështoi');
          if (mine !== token) return 'stopped';
        }
      }
      const voice = o.Utterance && albanianVoice();
      if (voice) {
        const res = await browserSpeak(value, voice, mine);
        if (res === 'browser' || res === 'stopped') return res;
      }
      return await silentSpeak(value, mine);
    }

    /* Must run inside a tap: phones keep audio locked until then. */
    function unlock() {
      try {
        const ctx = o.getAudioContext && o.getAudioContext();
        if (ctx) {
          if (ctx.state && ctx.state !== 'running' && ctx.resume) ctx.resume().catch(() => {});
          if (ctx.state === 'running' && ctx.createBuffer && ctx.createBufferSource && !ctx._silentPrimed) {
            ctx._silentPrimed = true;
            const b = ctx.createBuffer(1, 1, 22050);
            const s = ctx.createBufferSource();
            s.buffer = b;
            s.connect(ctx.destination);
            s.start(0);
          }
        }
      } catch (e) { /* audio stays locked */ }
      try { o.unlockAudio && o.unlockAudio(); } catch (e) { /* ignore */ }
      try { o.speechSynthesis && o.speechSynthesis.getVoices && o.speechSynthesis.getVoices(); } catch (e) { /* ignore */ }
    }

    return { speak, stop, unlock, get cache() { return cache; } };
  }

  /* ---------- window controller ---------- */
  const TEXT = {
    greeting: 'Përshëndetje! Çfarë detyre do të shkruajmë?',
    greetingPill: 'Po flas',
    speaking: 'Po flas',
    ready: 'Klikoni për të thënë një detyrë',
    readyEmp: 'Klikoni për të folur për detyrën',
    opening: 'Po hap mikrofonin…',
    openingHint: 'Lejo mikrofonin nëse të kërkohet.',
    listening: 'Po dëgjoj…',
    listeningHint: 'Fol lirshëm. Ndalon vetë pas 3 sekondash heshtjeje.',
    thinking: 'Po e përgatis detyrën…',
    thinkingHint: 'Po e kuptoj çfarë the.',
    thinkingEmp: 'Po kontrolloj detyrën…',
    thinkingHintEmp: 'Po gjej detyrën tënde dhe po përgatis përditësimin.',
    review: 'Kontrollo fushat te dritarja',
    reviewEmp: 'Konfirmo veprimin te dritarja',
    reminder: 'Punonjësi NUK do të njoftohet. Kliko katrorin “Njofto punonjësit” nëse do ta njoftosh, ose shtyp “Konfirmo dhe dërgo” sërish për ta ruajtur pa njoftim.',
    savedNotified: 'Detyra u ruajt dhe punonjësit e zgjedhur u njoftuan.',
    saved: 'Detyra u ruajt. Asnjë njoftim nuk u dërgua.',
    discarded: 'Asgjë nuk u ruajt. Klikoni mikrofonin për një detyrë tjetër.',
    discardedEmp: 'Asgjë nuk u ndryshua. Klikoni mikrofonin kur të jesh gati.',
  };

  function formatClock(date) {
    const d = date instanceof Date && !isNaN(date) ? date : new Date();
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + m + ' ' + ap;
  }

  function create(o) {
    o = o || {};
    const els = o.els || {};
    const speaker = o.speaker || { speak: () => Promise.resolve('text'), stop() {}, unlock() {} };
    const today = o.today || (() => '');
    const ownerName = o.ownerName || (() => '');
    const roleFn = o.role || (() => 'owner');
    const openCountFn = o.openTaskCount || (() => null);
    const isEmp = () => roleFn() === 'employee';
    const readyPill = () => (isEmp() ? TEXT.readyEmp : TEXT.ready);
    const currentGreeting = customName => greeting(
      customName != null ? customName : ownerName(),
      isEmp() ? { role: 'employee', openCount: openCountFn() } : undefined,
    );
    const clockNow = o.clock || (() => formatClock(new Date()));
    let state = 'closed', muted = false, speechToken = 0, hasHistory = false, afterSpeakPill = TEXT.ready;

    const setText = (el, text) => { if (el) el.textContent = text; };
    const toggle = (el, name, on) => { if (el && el.classList) el.classList[on ? 'add' : 'remove'](name); };
    const markHistory = on => {
      hasHistory = !!on;
      toggle(els.stage, 'has-history', hasHistory);
      toggle(els.clearBtn, 'show', hasHistory);
    };

    function paint(next, pill, chat, isError) {
      state = next;
      if (pill != null) setText(els.pill, pill);
      if (chat != null) {
        setText(els.chat, chat);
        setText(els.chatTime, clockNow());
        toggle(els.bubble, 'error', !!isError);
      }
      toggle(els.body, 'listening', next === 'listening');
      toggle(els.body, 'talking', next === 'speaking');
      toggle(els.body, 'thinking', next === 'thinking');
      toggle(els.avatar, 'listening', next === 'listening');
      toggle(els.mic, 'listening', next === 'listening');
      toggle(els.mic, 'disabled', next === 'thinking');
      if (els.mic && 'disabled' in els.mic) els.mic.disabled = next === 'thinking';
      toggle(els.stopAudio, 'show', next === 'speaking');
      if (els.stage && els.stage.setAttribute) els.stage.setAttribute('data-state', next);
    }

    function stopSpeaking() {
      speechToken++;
      try { speaker.stop(); } catch (e) { /* nothing was playing */ }
      if (state === 'speaking') paint('idle', afterSpeakPill || readyPill(), null);
    }

    function say(text, options) {
      const opts = options || {};
      const mine = ++speechToken;
      try { speaker.stop(); } catch (e) { /* nothing was playing */ }
      const pill = opts.pill != null ? opts.pill : TEXT.speaking;
      const after = opts.after != null ? opts.after : readyPill();
      afterSpeakPill = after;
      if (muted) {
        paint('idle', after, text, false);
        return Promise.resolve('muted');
      }
      paint('speaking', pill, text, false);
      return Promise.resolve(speaker.speak(text)).then(result => {
        if (mine === speechToken && state === 'speaking') paint('idle', after, null);
        return result;
      }, () => {
        if (mine === speechToken && state === 'speaking') paint('idle', after, null);
        return 'failed';
      });
    }

    const api = {
      get state() { return state; },
      get muted() { return muted; },
      get hasHistory() { return hasHistory; },
      isOpen() { return state !== 'closed'; },

      unlock() {
        try { speaker.unlock(); } catch (e) { /* audio stays locked */ }
      },
      open() {
        const wasClosed = state === 'closed';
        toggle(els.stage, 'show', true);
        try { speaker.unlock(); } catch (e) { /* audio stays locked */ }
        if (wasClosed) {
          markHistory(false);
          paint('idle', readyPill(), currentGreeting(), false);
          if (els.liveField) els.liveField.value = '';
        }
      },
      /* Opens the window AND greets the logged-in user aloud in Albanian. */
      greet(customName) {
        toggle(els.stage, 'show', true);
        try { speaker.unlock(); } catch (e) { /* audio stays locked */ }
        markHistory(false);
        if (els.liveField) els.liveField.value = '';
        const hi = currentGreeting(customName);
        return say(hi, { pill: TEXT.greetingPill, after: readyPill() });
      },
      /* Clears conversation back to initial greeting ("Faqja bosh" / trash action). */
      clear() {
        if (state === 'closed') return;
        stopSpeaking();
        markHistory(false);
        if (els.liveField) els.liveField.value = '';
        paint('idle', readyPill(), currentGreeting(), false);
      },
      /* Replays the current bubble text aloud ("dëgjo" button below bubble). */
      replay() {
        if (state === 'closed' || state === 'listening' || state === 'thinking') return Promise.resolve('busy');
        const current = els.chat && els.chat.textContent ? String(els.chat.textContent).trim() : '';
        if (!current) return Promise.resolve('empty');
        return say(current, { pill: TEXT.speaking, after: afterSpeakPill || readyPill() });
      },
      close() {
        speechToken++;
        try { speaker.stop(); } catch (e) { /* nothing was playing */ }
        toggle(els.stage, 'show', false);
        paint('closed', null, null, false);
        toggle(els.body, 'talking', false);
      },
      /* Escape: true when the window itself handled it (closing it). While the
       * microphone or the AI is busy the caller cancels that work instead. */
      escape() {
        if (state === 'closed') return false;
        if (state === 'speaking') { stopSpeaking(); return true; }
        if (state === 'idle') { api.close(); return true; }
        return false;
      },

      beforeListen() {                                      // the microphone must never hear the avatar
        api.open(); stopSpeaking();
        const who = clip(ownerName(), 60);
        paint('idle', TEXT.opening, who ? 'Përshëndetje ' + who + '! ' + TEXT.openingHint : TEXT.openingHint, false);
      },
      listening() {
        if (state === 'closed') return;
        stopSpeaking();
        markHistory(true);
        if (els.liveField) els.liveField.value = '';
        paint('listening', TEXT.listening, TEXT.listeningHint, false);
      },
      listeningCountdown(msLeft) {
        if (state !== 'listening') return;
        if (msLeft != null && msLeft > 0 && msLeft < 2800) {
          setText(els.pill, 'Po dëgjoj… ndalon pas ' + (msLeft / 1000).toFixed(1) + 's');
        } else {
          setText(els.pill, TEXT.listening);
        }
      },
      heard(text) {
        if (els.liveField && state !== 'closed') {
          if (text) markHistory(true);
          els.liveField.value = String(text || '');
          try { els.liveField.scrollLeft = els.liveField.scrollWidth; } catch (e) { /* ignore */ }
        }
      },
      thinking() {
        if (state !== 'closed') {
          markHistory(true);
          paint('thinking', isEmp() ? TEXT.thinkingEmp : TEXT.thinking, isEmp() ? TEXT.thinkingHintEmp : TEXT.thinkingHint, false);
        }
      },

      draft(draft) {
        if (state === 'closed') return Promise.resolve('closed');
        markHistory(true);
        return say(summarize(draft, { today: today() }), { pill: TEXT.speaking, after: TEXT.review });
      },
      employeeDraft(proposal) {
        if (state === 'closed') return Promise.resolve('closed');
        markHistory(true);
        return say(summarizeEmployeeAction(proposal), { pill: TEXT.speaking, after: TEXT.reviewEmp });
      },
      sayText(text, options) {
        if (state === 'closed') api.open();
        markHistory(true);
        return say(String(text || ''), options || { pill: TEXT.speaking, after: readyPill() });
      },
      reminder() {
        if (state === 'closed') return Promise.resolve('closed');
        markHistory(true);
        return say(TEXT.reminder, { pill: TEXT.speaking, after: TEXT.review });
      },
      saved(info) {
        if (state === 'closed') return Promise.resolve('closed');
        markHistory(true);
        if (els.liveField) els.liveField.value = '';
        const notified = !!(info && info.notified);
        return say(notified ? TEXT.savedNotified : TEXT.saved, { pill: TEXT.speaking, after: TEXT.ready });
      },
      employeeSaved(info) {
        if (state === 'closed') return Promise.resolve('closed');
        markHistory(true);
        if (els.liveField) els.liveField.value = '';
        const d = info || {};
        const title = clip(d.title, 90);
        const msg = d.action === 'complete'
          ? 'Detyra' + (title ? ' “' + title + '”' : '') + ' u shënua si e kryer.' + (d.chatSent ? ' Përditësimi u dërgua edhe në Chat.' : '')
          : d.action === 'acknowledge'
          ? 'Detyra' + (title ? ' “' + title + '”' : '') + ' u pranua.' + (d.chatSent ? ' Pronari u njoftua në Chat.' : '')
          : 'Raporti për detyrën' + (title ? ' “' + title + '”' : '') + ' u ruajt.' + (d.chatSent ? ' U dërgua edhe në Chat.' : '');
        return say(msg, { pill: TEXT.speaking, after: TEXT.readyEmp });
      },
      discarded() {
        if (state !== 'closed') {
          stopSpeaking();
          markHistory(true);
          afterSpeakPill = readyPill();
          paint('idle', readyPill(), isEmp() ? TEXT.discardedEmp : TEXT.discarded, false);
        }
      },
      /* Dictation ended without a proposal (cancelled, no voice, failure). */
      idle(message) {
        if (state === 'closed') return;
        stopSpeaking();
        afterSpeakPill = readyPill();
        if (message) markHistory(true);
        paint('idle', readyPill(), message || currentGreeting(), !!message);
      },

      toggleMute() {
        muted = !muted;
        if (muted) stopSpeaking();
        toggle(els.stage, 'muted', muted);
        if (els.mute) {
          toggle(els.mute, 'muted', muted);
          if (!els.mute.dataset || !els.mute.dataset.svgIcon) {
            els.mute.textContent = muted ? '🔇' : '🔊';
          }
          if (els.mute.setAttribute) {
            els.mute.setAttribute('aria-pressed', muted ? 'true' : 'false');
            els.mute.setAttribute('aria-label', muted ? 'Ndiz zërin' : 'Hesht zërin');
            els.mute.title = muted ? 'Ndiz zërin' : 'Hesht zërin';
          }
        }
        return muted;
      },
      stopSpeaking,
    };
    return api;
  }

  const api = { create, createSpeaker, summarize, summarizeEmployeeTasks, summarizeEmployeeAction, greeting, partOfDay, answerQuestion, guidance, speakDate, pcmToFloat32, pcmToWav, formatClock, TEXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AvatarAssistant = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
