// עיבוד קול: המרה לקצב של קו טלפון, חיבור קטעים וליווי מוזיקלי מקורי
const RATE = 8000;
const pause = () => new Promise((resolve) => setImmediate(resolve));

// ממיר PCM של 16 ביט מקצב כלשהו ל-8000
export function toPhone (pcm, rate) {
    const input = new Int16Array(Math.floor(pcm.length / 2));
    for (let i = 0; i < input.length; i++) input[i] = pcm.readInt16LE(i * 2);
    const step = rate / RATE;
    const half = Math.ceil(step * 8);
    const out = new Int16Array(Math.floor(input.length / step));
    for (let i = 0; i < out.length; i++) {
        const center = i * step;
        let sum = 0;
        let weight = 0;
        for (let j = Math.max(0, Math.ceil(center - half)); j <= Math.min(input.length - 1, center + half); j++) {
            const x = (j - center) / step * 0.9;
            const w = (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * (j - center) / half));
            sum += input[j] * w;
            weight += w;
        }
        out[i] = Math.max(-32768, Math.min(32767, Math.round(sum / weight)));
    }
    return out;
}

export function toWav (samples) {
    const out = Buffer.alloc(44 + samples.length * 2);
    for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]))), 44 + i * 2);
    out.write('RIFF', 0); out.writeUInt32LE(36 + samples.length * 2, 4); out.write('WAVEfmt ', 8);
    out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
    out.writeUInt32LE(RATE, 24); out.writeUInt32LE(RATE * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
    out.write('data', 36); out.writeUInt32LE(samples.length * 2, 40);
    return out;
}
export const toPhoneWav = (pcm, rate) => toWav(toPhone(pcm, rate));

// מוריד שקט מההתחלה ומהסוף
export function trim (samples) {
    let start = 0;
    let end = samples.length;
    while (start < end && Math.abs(samples[start]) < 250) start++;
    while (end > start && Math.abs(samples[end - 1]) < 250) end--;
    return samples.subarray(Math.max(0, start - 400), Math.min(samples.length, end + 800));
}

// סגנונות הליווי: מהירות, מהלך אקורדים (תו בסיס ב-MIDI, מינור או מז'ור) וכלי הקשה
export const STYLES = {
    calm: { title: 'שקט ומרגיע', bpm: 72, chords: [[57, 1], [53, 0], [48, 0], [55, 0]], beat: false },
    happy: { title: 'שמח וקצבי', bpm: 112, chords: [[50, 1], [55, 1], [57, 0], [50, 1]], beat: true },
    hasidic: { title: 'ניגון חסידי', bpm: 96, chords: [[57, 1], [50, 1], [52, 0], [57, 1]], beat: true },
    march: { title: 'מרש חגיגי', bpm: 104, chords: [[48, 0], [53, 0], [55, 0], [48, 0]], beat: true },
    moving: { title: 'מרגש ואיטי', bpm: 66, chords: [[52, 1], [48, 0], [55, 0], [50, 0]], beat: false },
    lullaby: { title: 'שיר ערש', bpm: 60, chords: [[48, 0], [57, 1], [53, 0], [55, 0]], beat: false }
};

function pluck (out, at, midi, seconds, gain) {
    const period = Math.max(2, Math.round(RATE / (440 * 2 ** ((midi - 69) / 12))));
    const line = new Float32Array(period);
    for (let i = 0; i < period; i++) line[i] = Math.random() * 2 - 1;
    const length = Math.min(out.length - at, Math.round(seconds * RATE));
    let previous = 0;
    for (let i = 0; i < length; i++) {
        const value = line[i % period];
        line[i % period] = (value + previous) * 0.498;
        previous = value;
        out[at + i] += value * gain * Math.min(1, (length - i) / 400);
    }
}

function tone (out, at, midi, seconds, gain) {
    const step = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / RATE;
    const length = Math.min(out.length - at, Math.round(seconds * RATE));
    for (let i = 0; i < length; i++) out[at + i] += (Math.sin(step * i) + 0.35 * Math.sin(2 * step * i)) * gain * Math.min(1, i / 160, (length - i) / 1200) * Math.exp(-i / (RATE * 0.9));
}

function tap (out, at, gain) {
    for (let i = 0; i < 500 && at + i < out.length; i++) out[at + i] += (Math.random() * 2 - 1) * gain * Math.exp(-i / 90);
}

// מנגן ליווי מתחת לקטעי הקול. כל קטע מתחיל בתחילת תיבה, וביניהם קטע מעבר
export async function withMusic (parts, styleName, { intro = 2, gap = 1, outro = 2 } = {}) {
    const style = STYLES[styleName] ?? STYLES.calm;
    const beat = Math.round(RATE * 60 / style.bpm);
    const bar = beat * 4;
    const starts = [];
    let at = intro * bar;
    for (const part of parts) {
        starts.push(at);
        at += (Math.ceil(part.length / bar) + gap) * bar;
    }
    const bars = Math.round(at / bar) - gap + outro;
    const music = new Float32Array(bars * bar);
    for (let n = 0; n < bars; n++) {
        const start = n * bar;
        const [root, minor] = style.chords[n % style.chords.length];
        const notes = [root, root + (minor ? 3 : 4), root + 7, root + 12];
        const talking = starts.some((from, i) => start + bar > from && start < from + parts[i].length);
        tone(music, start, root - 12, beat * 2 / RATE, 5200);
        tone(music, start + beat * 2, root - 5, beat * 1.8 / RATE, 4300);
        [0, 2, 1, 3, 2, 1, 3, 2].forEach((note, i) => pluck(music, start + Math.round(i * beat / 2), notes[note], 0.9, 5200));
        // מנגינה קצרה רק כשאין דיבור
        if (!talking && n < bars - 1) [3, 2, 1, 2].forEach((note, i) => pluck(music, start + i * beat, notes[(note + n) % 4] + 12, 1.2, 8500));
        if (style.beat) for (let i = 0; i < 4; i++) tap(music, start + i * beat + (i % 2 ? 0 : beat / 2 | 0), i % 2 ? 2600 : 1200);
        await pause();
    }
    const out = new Float32Array(music.length);
    let level = 1;
    let index = 0;
    for (let i = 0; i < out.length; i++) {
        while (index < parts.length && i >= starts[index] + parts[index].length) index++;
        const inside = index < parts.length && i >= starts[index];
        const target = inside ? 0.42 : 1;
        level += (target - level) * 0.0006;
        const fade = Math.min(1, i / 2000, (out.length - i) / (bar * 1.5));
        out[i] = music[i] * level * fade * 0.8 + (inside ? parts[index][i - starts[index]] * 0.95 : 0);
        if (i % 200_000 === 0) await pause();
    }
    return out;
}

export function join (parts, gapMs) {
    const gap = Math.round(gapMs * RATE / 1000);
    const out = new Int16Array(parts.reduce((sum, part) => sum + part.length + gap, 0));
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length + gap; }
    return out;
}

// מחזק דיבור חלש מקו הטלפון לעוצמה אחידה, ומסיר זמזום נמוך.
// ההגברה נקבעת רק לפי דיבור ומוגבלת לפי רעש הרקע, כדי שהרעש לא יישמע כמו דיבור
const TARGET = 3500;
const MAX_GAIN = 6;
const MAX_NOISE = 200;
export function makeLeveler () {
    let noise = 60;
    let level = 0;
    let gain = 1;
    let lastIn = 0;
    let lastOut = 0;
    const stats = { frames: 0, sum: 0, gain: 0 };
    // hold: העוזר מדבר עכשיו, ולכן לא מגבירים, כדי שההד שלו לא יקטע אותו
    const process = (pcm, hold = false) => {
        const count = pcm.length >> 1;
        const samples = new Float64Array(count);
        let power = 0;
        let peak = 1;
        for (let i = 0; i < count; i++) {
            const x = pcm.readInt16LE(i * 2);
            lastOut = 0.92 * (lastOut + x - lastIn);
            lastIn = x;
            samples[i] = lastOut;
            power += lastOut * lastOut;
            peak = Math.max(peak, Math.abs(lastOut));
        }
        const rms = Math.sqrt(power / (count || 1));
        // האם יש דיבור במקטע הזה. כשהעוזר מדבר נדרש קול חזק יותר, כדי שהד ורעש לא ייחשבו
        process.voiced = hold ? rms > Math.max(260, noise * 5, level * 0.22) : rms > Math.max(100, noise * 3, level * 0.06);
        if (!hold) {
            noise = rms < noise ? noise * 0.8 + rms * 0.2 : Math.min(noise * 1.005 + 0.05, 400);
            if (rms > Math.max(90, noise * 3)) {
                level = !level || rms > level ? rms : level * 0.985 + rms * 0.015;
                stats.frames++;
                stats.sum += rms;
                stats.gain += gain;
            }
        }
        const wanted = hold || !level ? 1 : Math.max(1, Math.min(MAX_GAIN, TARGET / level, MAX_NOISE / Math.max(noise, 1)));
        const next = Math.max(1, Math.min(wanted, 30_000 / peak));
        const out = Buffer.alloc(count * 2);
        for (let i = 0; i < count; i++) {
            const value = samples[i] * (gain + (next - gain) * (i + 1) / count);
            out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), i * 2);
        }
        gain = next;
        return out;
    };
    process.summary = () => stats.frames ? `עוצמת דיבור ${Math.round(stats.sum / stats.frames)}, הגברה ${(stats.gain / stats.frames).toFixed(1)}` : 'לא זוהה דיבור';
    return process;
}

// אותו חיזוק להקלטה שלמה. קובץ שאינו PCM של 16 ביט בערוץ אחד חוזר כמו שהוא
export function levelWav (file) {
    try {
        let rate = 0;
        for (let at = 12; at + 8 <= file.length;) {
            const id = file.toString('latin1', at, at + 4);
            const size = file.readUInt32LE(at + 4);
            const start = at + 8;
            if (id === 'fmt ') {
                if (file.readUInt16LE(start) !== 1 || file.readUInt16LE(start + 2) !== 1 || file.readUInt16LE(start + 14) !== 16) return file;
                rate = file.readUInt32LE(start + 4);
            }
            if (id === 'data') {
                if (!rate) return file;
                const out = Buffer.from(file);
                const end = Math.min(file.length, start + size);
                const frame = Math.round(rate / 50) * 2;
                const level = makeLeveler();
                for (let pos = start; pos + 1 < end; pos += frame) level(file.subarray(pos, Math.min(end, pos + frame))).copy(out, pos);
                return out;
            }
            at = start + size + size % 2;
        }
    } catch {}
    return file;
}

// זיהוי צלילי מקשים מתוך הקול עצמו, למקרה שהקו אינו מעביר אותם בנפרד.
// מחזיר { digit, tone }: digit פעם אחת לכל הקשה, ו-tone כשיש במקטע צליל של מקש
const LOW = [697, 770, 852, 941];
const HIGH = [1209, 1336, 1477];
const PAD = ['123', '456', '789', '*0#'];
const power = (samples, frequency) => {
    const k = 2 * Math.cos(2 * Math.PI * frequency / RATE);
    let a = 0;
    let b = 0;
    for (const x of samples) { const next = x + k * a - b; b = a; a = next; }
    return (a * a + b * b - k * a * b) * 2 / samples.length;
};
export function makeKeyDetector () {
    let last = null;
    let run = 0;
    let gap = 5;
    let sent = false;
    return (pcm) => {
        const samples = Float64Array.from({ length: pcm.length >> 1 }, (_, i) => pcm.readInt16LE(i * 2));
        const total = samples.reduce((sum, x) => sum + x * x, 0);
        let digit = null;
        if (total / (samples.length || 1) > 150 ** 2) {
            const low = LOW.map((f) => power(samples, f));
            const high = HIGH.map((f) => power(samples, f));
            const [i, j] = [low.indexOf(Math.max(...low)), high.indexOf(Math.max(...high))];
            const twist = low[i] / high[j];
            const clean = low.every((x, n) => n === i || x < low[i] * 0.16) && high.every((x, n) => n === j || x < high[j] * 0.16);
            if ((low[i] + high[j]) / total > 0.72 && twist > 0.1 && twist < 10 && clean) digit = PAD[i][j];
        }
        if (digit && digit === last) run++; else if (digit) { last = digit; run = 1; sent = false; }
        if (digit) gap = 0; else if (++gap >= 2) { last = null; run = 0; sent = false; }
        const ready = Boolean(digit) && run >= 2 && !sent;
        if (ready) sent = true;
        return { digit: ready ? digit : null, tone: Boolean(digit) };
    };
}
