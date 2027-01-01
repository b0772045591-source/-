// כתיבת טקסט מובנה והקראה בקול, מחוץ לשיחה החיה
import { clean } from './yemot.js';
import { toPhone, trim } from './audio.js';

const env = process.env;
const API = env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
const KEY = env.GEMINI_API_KEY || '';
const MODELS = (env.WRITER_MODELS || 'gemini-helium,gemini-3.8-flash,gemini-4-hydrogen,gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',').map((name) => name.trim()).filter(Boolean);
// המכסה החינמית של המודלים החזקים קטנה, ולכן הם שמורים לכתיבת קוד ולבניית שלוחות
const LIGHT_MODELS = (env.LIGHT_MODELS || 'gemini-3.5-flash-lite,gemini-3.6-flash,gemini-3.1-flash-lite,gemini-3.8-flash').split(',').map((name) => name.trim()).filter(Boolean);
const LIVE_URL = env.GEMINI_LIVE_URL || 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const LIVE_MODEL = env.READER_MODEL || 'gemini-3.8-live';

// מודל שהמכסה שלו נגמרה נח, כדי שלא נבזבז עליו זמן בכל בקשה. אם כולם נחים, מנסים בכל זאת
const resting = new Map();
export const quotaError = (status, data) => Object.assign(new Error(`${status} ${data.error?.message ?? ''}`.split('\n')[0]), { quota: status === 429, details: status === 429 ? JSON.stringify(data.error ?? {}) : '' });
export function restModel (model, error) {
    if (!error?.quota) return;
    const seconds = Number(/retry in ([\d.]+)s/i.exec(error.details)?.[1] ?? /"retryDelay":"([\d.]+)s"/.exec(error.details)?.[1]) || 60;
    resting.set(model, Date.now() + (/PerDay/i.test(error.details) ? 30 * 60_000 : Math.min(600, Math.max(5, seconds)) * 1000));
}
export function awakeFirst (models) {
    const awake = models.filter((model) => (resting.get(model) ?? 0) <= Date.now());
    return [...awake, ...models.filter((model) => !awake.includes(model))];
}
const awakeOnly = (models) => { const awake = models.filter((model) => (resting.get(model) ?? 0) <= Date.now()); return awake.length ? awake : models; };

async function writeWith (model, system, request, schema, signal) {
    const res = await fetch(`${API}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: request }] }],
            generationConfig: { responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: 12_000 }
        }),
        signal
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw quotaError(res.status, data);
    return JSON.parse((data.candidates?.[0]?.content?.parts ?? []).filter((part) => part.text && !part.thought).map((part) => part.text).join(''));
}

// המודלים מתחרים: כל כמה שניות מצטרף עוד אחד, וכשאחד עמוס מנסים שוב עד שנגמר הזמן
export function writeJson (system, request, schema, totalMs = 90_000, strong = false) {
    const list = strong ? MODELS : LIGHT_MODELS;
    return new Promise((resolve, reject) => {
        const stop = new AbortController();
        const tried = {};
        let turn = 0;
        let running = 0;
        const finish = (error, value) => { clearInterval(more); clearTimeout(timer); stop.abort(); if (error) reject(error); else resolve(value); };
        const start = () => {
            if (stop.signal.aborted || running >= list.length) return;
            const models = awakeOnly(list);
            const model = models[turn++ % models.length];
            running++;
            writeWith(model, system, request, schema, AbortSignal.any([stop.signal, AbortSignal.timeout(40_000)])).then(
                (value) => { if (!stop.signal.aborted) finish(null, value); },
                (error) => {
                    running--;
                    restModel(model, error);
                    if (stop.signal.aborted) return;
                    if (!tried[model]) console.error(`[כתיבה] ${model}:`, clean(error.message));
                    tried[model] = true;
                    setTimeout(start, turn < list.length ? 0 : 1500);
                }
            );
        };
        const more = setInterval(start, strong ? 9000 : 5000);
        const timer = setTimeout(() => finish(new Error('הכתיבה נכשלה: השירות עמוס')), totalMs);
        start();
    });
}

// מקריא רשימת קטעים בקול אחד ומחזיר לכל קטע דגימות בקצב 8000
function reader (voice, style, lines) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${LIVE_URL}?key=${KEY}`);
        ws.binaryType = 'arraybuffer';
        const results = [];
        let chunks = [];
        let retried = false;
        let timer;
        const finish = (error) => { clearTimeout(timer); ws.close(); if (error) reject(error); else resolve(results); };
        const next = () => {
            if (results.length === lines.length) return finish();
            chunks = [];
            clearTimeout(timer);
            timer = setTimeout(() => finish(new Error('ההקראה נתקעה')), 90_000);
            ws.send(JSON.stringify({ realtimeInput: { text: `הקרא:\n${lines[results.length]}` } }));
        };
        timer = setTimeout(() => finish(new Error('ההקראה לא התחילה')), 15_000);
        ws.onopen = () => ws.send(JSON.stringify({ setup: {
            model: `models/${LIVE_MODEL}`,
            generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
            systemInstruction: { parts: [{ text: `אתה קריין מקצועי בעברית. בכל הודעה מגיע אחרי המילה "הקרא" טקסט. הקרא אותו בדיוק, מילה במילה, בלי להוסיף, לענות, להסביר או לקצר. ${style}` }] }
        } }));
        ws.onclose = ({ code, reason }) => finish(new Error(`ההקראה נסגרה ${code} ${clean(reason ?? '')}`));
        ws.onerror = () => {};
        ws.onmessage = ({ data }) => {
            const message = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString());
            if (message.setupComplete) return next();
            const content = message.serverContent;
            for (const part of content?.modelTurn?.parts ?? []) if (part.inlineData?.data) chunks.push(Buffer.from(part.inlineData.data, 'base64'));
            if (!content?.turnComplete) return;
            const pcm = Buffer.concat(chunks);
            const seconds = pcm.length / 48_000;
            // קצר מדי ביחס לטקסט: כנראה לא הוקרא במלואו
            if (seconds < lines[results.length].length * 0.03 && !retried) { retried = true; return next(); }
            retried = false;
            if (seconds < 0.3) return finish(new Error('לא התקבל קול'));
            results.push(trim(toPhone(pcm, 24_000)));
            next();
        };
    });
}

export async function readAloud (lines, style) {
    const byVoice = new Map();
    lines.forEach(({ voice, text }, index) => byVoice.set(voice, [...(byVoice.get(voice) ?? []), { text, index }]));
    const out = [];
    await Promise.all([...byVoice].map(async ([voice, items]) => {
        const audio = await reader(voice, style, items.map((item) => item.text));
        items.forEach((item, i) => { out[item.index] = audio[i]; });
    }));
    return out;
}
