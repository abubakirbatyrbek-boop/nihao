/* Нихао: tone check of the learner's recording, in the browser (works offline), plus an optional
   pronunciation score from /api/pronounce (Azure, signed-in users, sent only when the learner asks).
   Tone check: pitch is tracked (YIN), the voiced part is cut into one piece per syllable and each piece's
   pitch shape is read as tone 1–4. Rough by nature — results are shown as a hint, never as a grade. */
(function () {
  'use strict';
  const SR = 16000;

  /* ---------- expected tones from pinyin ---------- */
  const MARK = {};
  ['āēīōūǖ', 'áéíóúǘ', 'ǎěǐǒǔǚ', 'àèìòùǜ'].forEach((v, i) => [...v].forEach((ch, j) => { MARK[ch] = [i + 1, 'aeiouü'[j]]; }));
  const INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w'];
  const FINALS = new Set('a o e ai ei ao ou an en ang eng ong er i ia ie iao iu ian in iang ing iong u ua uo uai ui uan un uang ueng ü üe üan ün ue'.split(' '));
  function validSyl(s) {
    if (FINALS.has(s) && /^[aoe]/.test(s)) return true; // a, ai, ou, er …
    if (/^(m|n|ng|hm|hng)$/.test(s)) return true;          // interjections
    for (const i of INITIALS) if (s.startsWith(i) && FINALS.has(s.slice(i.length))) return true;
    return s.length > 2 && s.endsWith('r') && validSyl(s.slice(0, -1)); // erhua: nǎr, diǎnr
  }
  // Split one written chunk (letters only) into the fewest valid syllables.
  function splitChunk(plain) {
    const n = plain.length, best = new Array(n + 1).fill(null); best[0] = [];
    for (let i = 0; i < n; i++) {
      if (!best[i]) continue;
      for (let j = Math.min(n, i + 7); j > i; j--) {
        if (!validSyl(plain.slice(i, j))) continue;
        if (!best[j] || best[i].length + 1 < best[j].length) best[j] = [...best[i], [i, j]];
      }
    }
    return best[n];
  }
  // pinyin → [{py, tone}] (tone 5 = neutral); null when it cannot be read.
  function syllables(py) {
    const out = [];
    for (const chunk of String(py || '').toLowerCase().split(/[^a-zāēīōūǖáéíóúǘǎěǐǒǔǚàèìòùǜüv]+/)) {
      if (!chunk) continue;
      let plain = '', tones = [];
      for (const ch of chunk) { const m = MARK[ch]; plain += m ? m[1] : ch === 'v' ? 'ü' : ch; tones.push(m ? m[0] : 0); }
      const parts = splitChunk(plain);
      if (!parts) return null;
      for (const [a, b] of parts) out.push({ py: chunk.slice(a, b), tone: Math.max(...tones.slice(a, b)) || 5 });
    }
    return out.length ? out : null;
  }
  const HAN = /\p{Script=Han}/u;
  // Tones the learner should produce, after tone sandhi. Each entry: {py, hz, tone (as written), ok: [accepted tones]}.
  function expected(hz, py) {
    const syl = syllables(py);
    if (!syl) return null;
    let chars = [...String(hz || '')].filter(ch => HAN.test(ch));
    if (chars.length && chars.length !== syl.length) {
      const noEr = chars.filter(ch => ch !== '儿');
      if (noEr.length === syl.length && syl.some(s => s.py.length > 2 && s.py.endsWith('r'))) chars = noEr; else return null;
    }
    const list = syl.map((s, i) => ({ py: s.py, hz: chars[i] || '', tone: s.tone, ok: s.tone === 5 ? [] : [s.tone] }));
    // 一 / 不 (often already written changed in the lesson pinyin; harmless if so)
    list.forEach((s, i) => {
      const next = list[i + 1];
      if (!next || next.tone === 5) return;
      if (s.hz === '不' && s.tone === 4 && next.tone === 4) s.ok = [2];
      if (s.hz === '一' && s.tone === 1) s.ok = next.tone === 4 ? [2] : [4];
    });
    // 3 + 3: every third tone but the last of a run becomes (usually) a second tone
    for (let i = 0; i < list.length;) {
      let j = i; while (j < list.length && list[j].tone === 3 && list[j].ok[0] === 3) j++;
      const run = j - i;
      if (run >= 2) for (let k = i; k < j - 1; k++) list[k].ok = run === 2 ? [2] : [2, 3];
      i = Math.max(j, i + 1);
    }
    return list;
  }

  /* ---------- pitch (YIN) ---------- */
  function track(x) {
    const W = 480, H = 160, minLag = 32, maxLag = 230; // 30 ms window, 10 ms hop, 70–500 Hz
    const frames = [];
    const d = new Float32Array(maxLag + 1);
    for (let s = 0; s + W + maxLag <= x.length; s += H) {
      let e = 0; for (let j = 0; j < W; j++) e += x[s + j] * x[s + j];
      const rms = Math.sqrt(e / W);
      let f0 = 0, per = 1;
      if (rms > 0.003) {
        let run = 0; d[0] = 1;
        for (let tau = 1; tau <= maxLag; tau++) {
          let sum = 0; for (let j = 0; j < W; j++) { const v = x[s + j] - x[s + j + tau]; sum += v * v; }
          run += sum; d[tau] = run ? sum * tau / run : 1;
        }
        let tau = -1;
        for (let t = minLag; t <= maxLag; t++) if (d[t] < 0.15) { while (t < maxLag && d[t + 1] < d[t]) t++; tau = t; break; }
        if (tau < 0) { let m = minLag; for (let t = minLag; t <= maxLag; t++) if (d[t] < d[m]) m = t; if (d[m] < 0.35) tau = m; }
        if (tau > 0) {
          let t = tau;
          if (tau > minLag && tau < maxLag) { const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c; if (den > 0) t = tau + (a - c) / (2 * den); }
          f0 = SR / t; per = d[tau];
        }
      }
      frames.push({ rms, f0, per });
    }
    const top = Math.max(0, ...frames.map(f => f.rms));
    const thr = Math.max(0.006, top * 0.1);
    const st = frames.map(f => (f.rms > thr && f.per < 0.3 && f.f0 >= 70 && f.f0 <= 500) ? 12 * Math.log2(f.f0 / 55) : null);
    // smooth (median of 5) and fix octave jumps against the utterance median
    const voiced = st.filter(v => v != null);
    const med = median(voiced);
    const fixed = st.map(v => v == null ? null : v - med > 9 ? v - 12 : med - v > 9 ? v + 12 : v);
    const smooth = fixed.map((v, i) => {
      if (v == null) return null;
      const w = []; for (let k = i - 2; k <= i + 2; k++) if (fixed[k] != null) w.push(fixed[k]);
      return median(w);
    });
    return { st: smooth, rms: frames.map(f => f.rms), top };
  }
  function median(a) { if (!a.length) return 0; const b = [...a].sort((p, q) => p - q), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; }
  const mean = a => a.reduce((p, q) => p + q, 0) / (a.length || 1);

  /* ---------- one piece of voice per syllable ---------- */
  function runs(st) {
    const out = []; let cur = null, gap = 0;
    st.forEach((v, i) => {
      if (v != null) { if (cur && gap <= 2) cur[1] = i; else { cur = [i, i]; out.push(cur); } gap = 0; }
      else gap++;
    });
    return out.filter(r => r[1] - r[0] >= 3);
  }
  function segments(tr, n, timing) {
    if (timing && timing.length === n) // Azure syllable times, in 100 ns ticks → 10 ms frames
      return timing.map(t => [Math.round(t.off / 1e5), Math.round((t.off + t.dur) / 1e5) - 1]);
    let r = runs(tr.st).map(x => [...x]);
    if (!r.length) return null;
    while (r.length > n) { // join the two pieces with the smallest gap
      let k = 0; for (let i = 1; i < r.length - 1; i++) if (r[i + 1][0] - r[i][1] < r[k + 1][0] - r[k][1]) k = i;
      r.splice(k, 2, [r[k][0], r[k + 1][1]]);
    }
    while (r.length < n) { // split the longest piece where the voice is weakest (middle 60 %)
      let k = 0; for (let i = 1; i < r.length; i++) if (r[i][1] - r[i][0] > r[k][1] - r[k][0]) k = i;
      const [a, b] = r[k], len = b - a; if (len < 8) return null;
      let cut = a + Math.round(len / 2), lo = Infinity;
      for (let i = a + Math.round(len * 0.2); i <= b - Math.round(len * 0.2); i++) if (tr.rms[i] < lo) { lo = tr.rms[i]; cut = i; }
      r.splice(k, 1, [a, cut - 1], [cut + 1, b]);
    }
    return r;
  }
  // Pitch shape → tone. ref = the speaker's middle pitch over the whole recording (several syllables only).
  // Pitch shape (+ height within the speaker's range, when known) → tone; 0 = not sure.
  // Tuned on the site's own clips: 1 = high and level, 2 = low, then a big late rise, 3 = low with a small dip
  // and small rise (in speech often just low), 4 = high, then a fall. Level pitch alone cannot tell 1 from 3:
  // that needs the speaker's range (cal = {lo, hi} in semitones), learned from earlier recordings.
  function classify(c, cal) {
    const n = c.length; if (n < 5) return 0;
    const part = (a, b) => c.slice(Math.floor(n * a), Math.max(Math.floor(n * a) + 1, Math.ceil(n * b)));
    const s = mean(part(0, 0.2)), e = mean(part(0.8, 1)), level = median(c);
    const midPart = part(0.1, 0.9); let lo = Infinity, loAt = 0;
    midPart.forEach((v, i) => { if (v < lo) { lo = v; loAt = i; } });
    const loPos = (loAt + Math.floor(n * 0.1)) / (n - 1), endPeak = Math.max(...part(0.7, 1)), span = Math.max(...c) - Math.min(...c);
    const at = v => cal ? (v - cal.lo) / Math.max(3, cal.hi - cal.lo) : null, pos = at(level), startPos = at(s);
    const fall = s - e, rise = endPeak - lo;
    if (fall >= 3) return 4;
    if (fall >= 1.5 && startPos != null && startPos >= 0.6) return 4;
    if (rise >= 3.5 && loPos <= 0.75 && e - s >= 2) return 2;
    if (rise >= 1.2 && rise < 3.5 && loPos >= 0.2 && s - lo >= 0.5) return 3;
    if (span < 2.5 && pos != null) return pos >= 0.55 ? 1 : pos <= 0.35 ? 3 : 0;
    if (fall >= 1.5 && pos != null && pos <= 0.4) return 3; // low fall = half third
    return 0;
  }
  // The speaker's pitch range, learned over recordings (localStorage). Needs 2+ recordings and a 4+ semitone spread.
  const CAL_KEY = 'nihao:pitch';
  function calibration(extra) {
    let c = null; try { c = JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch {}
    const ok = c && c.n >= 2 && c.hi - c.lo >= 4 ? { lo: c.lo, hi: c.hi } : null;
    if (extra && extra.hi - extra.lo >= 5) return ok ? { lo: Math.min(ok.lo, extra.lo), hi: Math.max(ok.hi, extra.hi) } : extra;
    return ok;
  }
  function learn(vals) {
    if (vals.length < 15) return;
    const v = [...vals].sort((a, b) => a - b), lo = v[Math.floor(v.length * 0.1)], hi = v[Math.floor(v.length * 0.9)];
    let c = null; try { c = JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch {}
    if (!c) c = { n: 0, lo, hi };
    // widen quickly, narrow slowly: a single flat recording must not shrink the range
    c.lo = lo < c.lo ? lo : c.lo + (lo - c.lo) * 0.1; c.hi = hi > c.hi ? hi : c.hi - (c.hi - hi) * 0.1; c.n++;
    try { localStorage.setItem(CAL_KEY, JSON.stringify(c)); } catch {}
  }
  // Main check. pcm: Float32Array at 16 kHz. timing (optional): [{off, dur}] per syllable from Azure.
  // opts.cal: speaker range to use instead of the stored one (tests); opts.learn: false = don't store this recording.
  function check(pcm, hz, py, timing, opts = {}) {
    const exp = expected(hz, py);
    if (!exp) return { error: 'notones' };
    const tr = track(pcm);
    const all = tr.st.filter(v => v != null);
    if (tr.top < 0.01 || all.length < 6) return { error: 'quiet', exp };
    const seg = segments(tr, exp.length, timing);
    if (!seg) return { error: 'quiet', exp };
    const sorted = [...all].sort((a, b) => a - b);
    const own = exp.length > 1 ? { lo: sorted[Math.floor(sorted.length * 0.1)], hi: sorted[Math.floor(sorted.length * 0.9)] } : null;
    const cal = opts.cal !== undefined ? opts.cal : calibration(own);
    const items = exp.map((e, i) => {
      const [a, b] = seg[i];
      let vals = []; for (let f = Math.max(0, a); f <= Math.min(tr.st.length - 1, b); f++) if (tr.st[f] != null) vals.push(tr.st[f]);
      const md = median(vals); vals = vals.filter(v => Math.abs(v - md) <= 6); // creak and octave slips
      const cut = Math.floor(vals.length * 0.1), tail = Math.floor(vals.length * 0.05); // onset and final creak
      const core = vals.length - cut - tail >= 5 ? vals.slice(cut, vals.length - tail) : vals;
      // Judged only in words of 1–2 syllables: in longer speech the check is right only about half the time.
      const judge = e.ok.length && exp.length <= 2;
      const got = judge ? classify(core, cal) : 0;
      return { ...e, got, verdict: !e.ok.length ? 'neutral' : !judge ? 'skip' : !got ? 'unclear' : e.ok.includes(got) ? 'ok' : 'wrong', seg: [a, b] };
    });
    if (opts.learn !== false) learn(all);
    return { items, contour: tr.st, calibrated: !!cal, long: exp.length > 2 };
  }

  /* ---------- audio helpers ---------- */
  async function decode16k(blob) {
    const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC(), raw = await blob.arrayBuffer();
    let src;
    try { src = await new Promise((ok, bad) => { const p = ctx.decodeAudioData(raw, ok, bad); if (p && p.then) p.then(ok, bad); }); }
    finally { try { ctx.close(); } catch {} }
    const len = Math.max(1, Math.ceil(Math.min(src.duration, 15) * SR));
    const off = new OfflineAudioContext(1, len, SR), s = off.createBufferSource();
    s.buffer = src; s.connect(off.destination); s.start();
    return (await off.startRendering()).getChannelData(0);
  }
  function wav(pcm) {
    const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const str = (o, t) => { for (let i = 0; i < t.length; i++) out.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt '); out.setUint32(16, 16, true);
    out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, SR, true); out.setUint32(28, SR * 2, true);
    out.setUint16(32, 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) { const v = Math.max(-1, Math.min(1, pcm[i])); out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
    return new Uint8Array(out.buffer);
  }
  const base64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
  // Azure score through /api/pronounce. Returns {total, accuracy, fluency, syllables:[{s, score, off, dur}], left} or {error}.
  async function score(pcm, text, token) {
    if (!navigator.onLine) return { error: 'offline' };
    try {
      const r = await fetch('/api/pronounce', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ lang: 'zh', text, audio: base64(wav(pcm)) }) });
      const j = await r.json().catch(() => ({ error: 'failed' }));
      return r.ok || j.error ? j : { error: 'failed' };
    } catch { return { error: 'offline' }; }
  }

  /* ---------- display ---------- */
  const S = {
    kk: {
      checking: 'Тексеріп жатырмын…', ok: 'дұрыс', heard: n => `${n}-тон естілді`, unclear: 'анық емес', neutral: 'бейтарап',
      sum: (a, b) => `Тон: ${b} буынның ${a} дұрыс`, quiet: 'Дауыс анық естілмеді. Микрофонға жақынырақ, қаттырақ айтып көріңіз.',
      notones: 'Бұл жазбада тонды тексеру мүмкін емес.', need: n => `керегі: ${n}-тон`,
      long: 'Сөйлемде тон буын-буынымен бағаланбайды (ұзын сөзде дәлдігі төмен). Үлгіні тыңдап, өз жазбаңызбен салыстырыңыз немесе жеке сөздермен жаттығыңыз.',
      learning: 'Сайт әлі сіздің дауыс диапазоныңызды білмейді. Тағы бірнеше рет жазсаңыз (әсіресе 妈 麻 马 骂), 1-тон мен 3-тонды да ажырата бастайды.',
      approx: 'Тон осы құрылғыда, дауыс биіктігі бойынша шамамен тексеріледі (интернетсіз де). Анық айтылмаса, қателесуі мүмкін.',
      tip: { 1: 'жоғары әрі тегіс ұстаңыз', 2: 'төменнен жоғары көтеріңіз, сұрақ қойғандай', 3: 'төмен түсіріңіз, сосын сәл көтеріңіз', 4: 'жоғарыдан төмен күрт түсіріңіз' },
      scoreBtn: '📊 Айтылым ұпайы', scoring: 'Айтылым бағаланып жатыр…', score: n => `Айтылым ұпайы: ${n} / 100`, left: n => `Бүгін тағы ${n} рет қалды.`,
      login: next => `Айтылым ұпайы үшін <a href="auth.html?next=${next}">кіріңіз</a> (тегін, күніне 10 рет). Тон тексеру кірмей-ақ жұмыс істейді.`,
      sendNote: 'Ұпай алу үшін жазба бағалауға жіберіледі және сақталмайды.',
      err: { limit: 'Бүгінгі 10 рет таусылды, ертең келіңіз.', nomatch: 'Сөз анық естілмеді, қайта айтып көріңіз (есепке кірмейді).', offline: 'Айтылым ұпайы интернет болғанда ғана есептеледі. Тон тексеру интернетсіз де жұмыс істейді.', not_configured: 'Айтылым ұпайы әзірге қосылмаған.', azure_quota: 'Бүгінгі бағалау қызметі толып қалды, ертең қайталаңыз.', audio: 'Жазба тым қысқа не тым ұзын (15 секундқа дейін).', login: 'Қайта кіріп көріңіз.', other: 'Бағалау сәтсіз болды, кейінірек қайталаңыз.' }
    },
    ru: {
      checking: 'Проверяю…', ok: 'верно', heard: n => `слышен ${n}-й тон`, unclear: 'неясно', neutral: 'нейтральный',
      sum: (a, b) => `Тоны: ${a} из ${b} верно`, quiet: 'Голос плохо слышен. Скажите громче и ближе к микрофону.',
      notones: 'Для этой записи тоны проверить не получается.', need: n => `нужен ${n}-й тон`,
      long: 'В предложениях тоны по слогам не оцениваются (на длинной речи точность низкая). Послушайте образец и сравните со своей записью или тренируйтесь на отдельных словах.',
      learning: 'Сайт ещё не знает диапазон вашего голоса. Запишите ещё несколько раз (особенно 妈 麻 马 骂) — тогда он начнёт различать и 1-й, и 3-й тон.',
      approx: 'Тоны проверяются примерно, по высоте голоса, прямо на этом устройстве (и без интернета). При нечётком произношении возможны ошибки.',
      tip: { 1: 'держите высоко и ровно', 2: 'поднимайте снизу вверх, как в вопросе', 3: 'опустите вниз, потом чуть поднимите', 4: 'резко вниз сверху' },
      scoreBtn: '📊 Оценка произношения', scoring: 'Оцениваю произношение…', score: n => `Произношение: ${n} из 100`, left: n => `Сегодня осталось ${n}.`,
      login: next => `Для оценки произношения <a href="auth.html?next=${next}">войдите</a> (бесплатно, 10 раз в день). Проверка тонов работает и без входа.`,
      sendNote: 'Для оценки запись отправляется на проверку и не сохраняется.',
      err: { limit: 'Сегодняшние 10 оценок закончились, приходите завтра.', nomatch: 'Слова не расслышать, скажите ещё раз (не засчитывается).', offline: 'Оценка произношения работает только с интернетом. Проверка тонов работает и без него.', not_configured: 'Оценка произношения пока не подключена.', azure_quota: 'Сервис оценки на сегодня перегружен, попробуйте завтра.', audio: 'Запись слишком короткая или длинная (до 15 секунд).', login: 'Войдите ещё раз.', other: 'Не удалось оценить, попробуйте позже.' }
    }
  };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Pitch line with one band per syllable.
  function curve(res) {
    const st = res.contour, items = res.items, first = Math.max(0, items[0].seg[0] - 5), last = Math.min(st.length - 1, items[items.length - 1].seg[1] + 5);
    const vals = st.slice(first, last + 1).filter(v => v != null); if (!vals.length) return '';
    const lo = Math.min(...vals) - 1, hi = Math.max(...vals) + 1, Wd = 300, Ht = 80, span = Math.max(1, last - first);
    const X = f => ((f - first) / span * Wd).toFixed(1), Y = v => (Ht - (v - lo) / Math.max(4, hi - lo) * Ht).toFixed(1);
    const bands = items.map(it => `<rect class="tc-band ${it.verdict}" x="${X(it.seg[0])}" y="0" width="${Math.max(2, X(it.seg[1]) - X(it.seg[0]))}" height="${Ht}"/>`).join('');
    let path = '', pen = false;
    for (let f = first; f <= last; f++) { const v = st[f]; if (v == null) { pen = false; continue; } path += (pen ? 'L' : 'M') + X(f) + ' ' + Y(v); pen = true; }
    return `<svg class="tone-curve" viewBox="0 0 ${Wd} ${Ht}" preserveAspectRatio="none" aria-hidden="true">${bands}<path d="${path}"/></svg>`;
  }
  function render(res, lang) {
    const s = S[lang] || S.kk;
    if (res.error) return `<p class="tone-msg">${s[res.error] || s.notones}</p>`;
    const judged = res.items.filter(i => i.verdict === 'ok' || i.verdict === 'wrong' || i.verdict === 'unclear');
    const good = res.items.filter(i => i.verdict === 'ok').length;
    const chips = res.items.map(i => {
      const want = i.ok.length ? i.ok[0] : 0;
      const note = i.verdict === 'ok' ? '✓ ' + s.ok : i.verdict === 'wrong' ? `${s.heard(i.got)} · ${s.need(want)}` : i.verdict === 'neutral' ? s.neutral : i.verdict === 'skip' ? s.need(want) : s.unclear;
      const tip = i.verdict === 'wrong' ? `<small class="tone-tip">${s.tip[want]}</small>` : '';
      return `<li class="tone-chip ${i.verdict}"><b class="t${want || 5}">${esc(i.hz || i.py)}</b><span>${esc(i.py)}</span><small>${note}</small>${tip}</li>`;
    }).join('');
    const extra = res.long ? s.long : res.items.some(i => i.verdict === 'unclear') && !res.calibrated ? s.learning : '';
    return `${judged.length ? `<p class="tone-sum">${s.sum(good, judged.length)}</p>` : ''}<ul class="tone-chips">${chips}</ul>${curve(res)}${extra ? `<p class="tone-msg">${extra}</p>` : ''}<p class="tone-approx muted">${s.approx}</p>`;
  }
  function scoreHtml(j, lang) {
    const s = S[lang] || S.kk;
    if (j.error) return `<p class="tone-msg">${s.err[j.error] || s.err.other}</p>`;
    const grade = n => n >= 85 ? 'good' : n >= 60 ? 'ok' : 'bad';
    const syl = (j.syllables || []).map(x => `<span class="pron-syl ${grade(x.score)}">${esc(x.s)} <b>${x.score}</b></span>`).join('');
    return `<p class="pron-total ${grade(j.total)}">${s.score(j.total)}</p>${syl ? `<p class="pron-syls">${syl}</p>` : ''}${j.left != null ? `<p class="muted">${s.left(j.left)}</p>` : ''}`;
  }
  window.NHSpeech = { syllables, expected, track, check, classify, calibration, decode16k, wav, score, render, scoreHtml, S };
})();
