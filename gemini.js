// כתיבת טקסט מובנה והקראה בקול, מחוץ לשיחה החיה
import { clean } from './yemot.js';
import { toPhone, trim } from './audio.js';

const env = process.env;
const API = env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
const KEY = env.GEMINI_API_KEY || '';
const MODELS = (env.WRITER_MODELS || 'gemini-3.8-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',').map((name) => name.trim()).filter(Boolean);
const LIVE_URL = env.GEMINI_LIVE_URL || 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const LIVE_MODEL = env.LIVE_MODEL || 'gemini-3.8-live';

export async function writeJson (system, request, schema, timeoutMs = 25_000) {
    let last;
    for (const model of MODELS) {
        try {
            const res = await fetch(`${API}/models/${model}:generateContent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
                body: JSON.stringify({
                    systemInstruction: { parts: [{ text: system }] },
                    contents: [{ role: 'user', parts: [{ text: request }] }],
                    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: 12_000 }
                }),
                signal: AbortSignal.timeout(timeoutMs)
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(`${res.status} ${data.error?.message ?? ''}`);
            return JSON.parse((data.candidates?.[0]?.content?.parts ?? []).filter((part) => part.text && !part.thought).map((part) => part.text).join(''));
        } catch (error) {
            last = error;
            console.error(`[כתיבה] ${model}:`, clean(error.message));
        }
    }
    throw new Error(`הכתיבה נכשלה: ${last?.name === 'TimeoutError' ? 'זמן' : 'שירות'}`);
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
