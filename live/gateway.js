// מחבר שיחת טלפון מ-Asterisk (AudioSocket) לשיחה חיה עם Gemini
import net from 'node:net';
import http from 'node:http';
import { GoogleGenAI, Modality } from '@google/genai';

const env = process.env;
const num = (name, fallback) => Number(env[name]) || fallback;
const KEY = (env.GEMINI_API_KEY || '').trim();
const MODEL = env.LIVE_MODEL || 'gemini-3.8-live';
const VOICE = env.LIVE_VOICE || 'Charon';
const MAX_CALLS = num('MAX_CALLS', 3);
const MAX_CALL_MS = num('MAX_CALL_MINUTES', 14) * 60_000;
const PHONE_DAILY_MS = num('PHONE_DAILY_MINUTES', 20) * 60_000;
const LINE_DAILY_MS = num('LINE_DAILY_MINUTES', 180) * 60_000;
const SILENCE_MS = num('SILENCE_MS', 600);
const FRAME = 320; // 20 אלפיות שנייה, 8000 דגימות בשנייה, 16 ביט

const SYSTEM = `אתה עוזר קולי בשיחת טלפון חיה בעברית. דבר בעברית טבעית וברורה, בקצרה, בדרך כלל משפט עד שלושה.
המתקשר יכול לקטוע אותך. כשזה קורה, הקשב וענה למה שאמר עכשיו. אל תקריא כתובות, סימנים או רשימות ארוכות.
המאזינים שומרי תורה ומצוות. דבר בשפה נקייה ומכובדת, אל תפסוק הלכה והפנה לרב מוסמך. בענייני רפואה הפנה לרופא.
אין לך גישה לאינטרנט. אם אינך יודע או שהמידע עשוי להשתנות, אמור זאת ואל תמציא.`;
const OPENING = env.OPENING || 'פתח את השיחה ואמור בדיוק: שלום, כאן עוזר בינה מלאכותית. השיחה מועברת לגוגל, אז אין למסור פרטים אישיים. במה אפשר לעזור?';

const clean = (text) => String(text ?? 'לא ידוע').replaceAll(KEY || '\0', '***').replace(/key=[^&\s]+/g, 'key=***').slice(0, 300);
const status = { started: new Date().toISOString(), gemini: 'טרם נבדק', calls: 0, active: 0, interruptions: 0, lastFirstAudioMs: null, lastCallSeconds: null, lastEnd: null, lastError: null };
const fail = (where, error) => {
    status.lastError = { time: new Date().toISOString(), where, message: clean(error?.message ?? error) };
    console.error(`שגיאה (${where}):`, status.lastError.message);
};

const client = KEY ? new GoogleGenAI({ apiKey: KEY, ...(env.GEMINI_BASE_URL ? { httpOptions: { baseUrl: env.GEMINI_BASE_URL } } : {}) }) : null;
const connect = (callbacks) => client.live.connect({
    model: MODEL,
    config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: SYSTEM,
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
        realtimeInputConfig: {
            automaticActivityDetection: {
                startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
                endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
                prefixPaddingMs: 200,
                silenceDurationMs: SILENCE_MS
            }
        }
    },
    callbacks
});

// מסנן ומוריד מ-24000 ל-8000 דגימות, ושומר את השארית בין קטע לקטע
const TAPS = 31;
const FIR = Array.from({ length: TAPS }, (_, i) => {
    const x = i - (TAPS - 1) / 2;
    const cut = 3400 / 24000;
    return (x === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * x) / (Math.PI * x)) * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (TAPS - 1)));
});
const GAIN = FIR.reduce((sum, value) => sum + value, 0);
export function makeDownsampler () {
    let samples = new Array(TAPS - 1).fill(0);
    let odd = Buffer.alloc(0);
    return (chunk) => {
        const data = Buffer.concat([odd, chunk]);
        odd = data.subarray(data.length & ~1);
        for (let i = 0; i + 1 < data.length; i += 2) samples.push(data.readInt16LE(i));
        const out = [];
        let pos = 0;
        for (; pos + TAPS <= samples.length; pos += 3) {
            let sum = 0;
            for (let k = 0; k < TAPS; k++) sum += samples[pos + k] * FIR[k];
            out.push(Math.max(-32768, Math.min(32767, Math.round(sum / GAIN))));
        }
        samples = samples.slice(pos);
        const buffer = Buffer.alloc(out.length * 2);
        out.forEach((value, i) => buffer.writeInt16LE(value, i * 2));
        return buffer;
    };
}

const frame = (type, payload = Buffer.alloc(0)) => {
    const head = Buffer.alloc(3);
    head[0] = type;
    head.writeUInt16BE(payload.length, 1);
    return Buffer.concat([head, payload]);
};

// מגבלה יומית בדקות לכל מתקשר ולכל הקו
let usage = { day: '', total: 0, phones: new Map() };
function today () {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    if (usage.day !== day) usage = { day, total: 0, phones: new Map() };
    return usage;
}
const phones = new Map();

class Call {
    constructor (socket) {
        this.socket = socket;
        this.input = Buffer.alloc(0);
        this.output = [];
        this.outputBytes = 0;
        this.waiting = [];
        this.resample = makeDownsampler();
        this.startedAt = Date.now();
        socket.setNoDelay(true);
        socket.on('data', (chunk) => this.read(chunk));
        socket.on('error', () => this.end('ניתוק'));
        socket.on('close', () => this.end('המתקשר ניתק'));
        // בלי זיהוי תוך 5 שניות זה לא Asterisk
        this.guard = setTimeout(() => this.uuid || this.end('אין מזהה'), 5000);
    }

    read (chunk) {
        this.input = Buffer.concat([this.input, chunk]);
        while (this.input.length >= 3) {
            const size = this.input.readUInt16BE(1);
            if (this.input.length < 3 + size) return;
            const type = this.input[0];
            const payload = this.input.subarray(3, 3 + size);
            this.input = this.input.subarray(3 + size);
            if (type === 0x00) return this.end('המתקשר ניתק');
            if (type === 0x01 && !this.uuid) this.start(payload.toString('hex'));
            else if (type === 0x10) this.listen(Buffer.from(payload));
        }
    }

    async start (uuid) {
        this.uuid = uuid;
        this.phone = phones.get(uuid) || 'חסוי';
        phones.delete(uuid);
        const limits = today();
        if (status.active >= MAX_CALLS) return this.end('הקו מלא');
        const left = Math.min(PHONE_DAILY_MS - (limits.phones.get(this.phone) ?? 0), LINE_DAILY_MS - limits.total);
        if (left <= 0) return this.end('מגבלה יומית');
        this.counted = true;
        status.active++;
        status.calls++;
        this.limit = setTimeout(() => this.end('סוף הזמן'), Math.min(left, MAX_CALL_MS));
        this.player = setInterval(() => this.play(), 10);
        this.nextFrame = Date.now();
        try {
            const session = await connect({
                onmessage: (message) => this.message(message),
                onerror: (event) => fail('שיחה', event?.message ?? event?.error),
                onclose: (event) => {
                    if (this.ended) return;
                    if (event?.reason) fail('Gemini סגר', event.reason);
                    this.end('Gemini סגר את החיבור');
                }
            });
            if (this.ended) return session.close();
            this.session = session;
            session.sendRealtimeInput({ text: OPENING });
            for (const audio of this.waiting.splice(0)) this.send(audio);
        } catch (error) {
            fail('התחברות', error);
            this.end('ההתחברות נכשלה');
        }
    }

    listen (audio) {
        if (this.ended) return;
        if (this.session) this.send(audio);
        else if (this.waiting.push(audio) > 100) this.waiting.shift();
    }

    send (audio) {
        try {
            this.session.sendRealtimeInput({ audio: { data: audio.toString('base64'), mimeType: 'audio/pcm;rate=8000' } });
        } catch (error) {
            fail('שליחת קול', error);
        }
    }

    message (message) {
        const content = message.serverContent;
        if (!content || this.ended) return;
        if (content.interrupted) {
            this.output = [];
            this.outputBytes = 0;
            this.resample = makeDownsampler();
            status.interruptions++;
        }
        for (const part of content.modelTurn?.parts ?? []) {
            if (!part.inlineData?.data) continue;
            if (!this.heard) {
                this.heard = true;
                status.lastFirstAudioMs = Date.now() - this.startedAt;
            }
            const audio = this.resample(Buffer.from(part.inlineData.data, 'base64'));
            this.output.push(audio);
            this.outputBytes += audio.length;
        }
        if (content.turnComplete || content.generationComplete) this.flush = true;
    }

    // שולח 20 אלפיות שנייה של קול בכל פעם, לפי השעון, כדי שאפשר יהיה לעצור מיד כשקוטעים
    play () {
        const now = Date.now();
        if (now - this.nextFrame > 200) this.nextFrame = now;
        while (this.nextFrame <= now) {
            this.nextFrame += 20;
            let audio = Buffer.alloc(FRAME);
            if (this.outputBytes >= FRAME || (this.flush && this.outputBytes)) {
                const all = this.output.length === 1 ? this.output[0] : Buffer.concat(this.output);
                all.copy(audio, 0, 0, FRAME);
                const rest = all.subarray(FRAME);
                this.output = rest.length ? [rest] : [];
                this.outputBytes = rest.length;
            } else if (!this.outputBytes) this.flush = false;
            if (!this.socket.destroyed) this.socket.write(frame(0x10, audio));
        }
    }

    end (reason) {
        if (this.ended) return;
        this.ended = true;
        clearTimeout(this.guard);
        clearTimeout(this.limit);
        clearInterval(this.player);
        try { this.session?.close(); } catch {}
        if (!this.socket.destroyed) this.socket.end(frame(0x00));
        if (this.counted) {
            status.active--;
            const used = Date.now() - this.startedAt;
            const limits = today();
            limits.total += used;
            limits.phones.set(this.phone, (limits.phones.get(this.phone) ?? 0) + used);
            status.lastCallSeconds = Math.round(used / 1000);
        }
        if (this.uuid) {
            status.lastEnd = reason;
            console.log(`שיחה הסתיימה: ${reason}, ${Math.round((Date.now() - this.startedAt) / 1000)} שניות`);
        }
    }
}

net.createServer((socket) => new Call(socket)).listen(9092, '127.0.0.1');

// Asterisk מוסר כאן את מספר המתקשר לפני שהקול מתחיל. פתוח רק מתוך השרת
http.createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    const uuid = (url.searchParams.get('uuid') || '').replaceAll('-', '');
    if (/^[0-9a-f]{32}$/.test(uuid)) {
        phones.set(uuid, (url.searchParams.get('phone') || '').replace(/\D/g, '') || 'חסוי');
        setTimeout(() => phones.delete(uuid), 60_000).unref();
    }
    res.end('ok');
}).listen(9093, '127.0.0.1');

// דף מצב לבדיקה מרחוק. אין בו מספרי טלפון, תוכן שיחות או מפתחות
http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ...status, version: env.VERSION || '', model: MODEL, minutesToday: Math.round(today().total / 60_000) }, null, 2));
}).listen(num('STATUS_PORT', 80), '0.0.0.0');

// בדיקה בהפעלה: פותחים שיחה קצרה ומוודאים שמתקבל קול
async function selfTest () {
    if (!client) { status.gemini = 'חסר מפתח'; return; }
    let session;
    const start = Date.now();
    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('לא התקבל קול תוך 15 שניות')), 15_000);
            const done = (action, value) => { clearTimeout(timer); action(value); };
            connect({
                onmessage: (message) => message.serverContent?.modelTurn?.parts?.some((part) => part.inlineData?.data) && done(resolve),
                onerror: (event) => done(reject, new Error(event?.message ?? 'שגיאת חיבור')),
                onclose: (event) => done(reject, new Error(event?.reason || 'החיבור נסגר'))
            }).then((opened) => { session = opened; opened.sendRealtimeInput({ text: 'אמור רק: הקו פועל' }); }, (error) => done(reject, error));
        });
        status.gemini = `תקין, קול ראשון תוך ${Date.now() - start} אלפיות שנייה`;
    } catch (error) {
        status.gemini = `נכשל: ${clean(error.message)}`;
    }
    try { session?.close(); } catch {}
    console.log('בדיקת Gemini:', status.gemini);
}
process.on('unhandledRejection', (error) => fail('כללי', error));
selfTest();
