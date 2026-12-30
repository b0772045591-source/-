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
