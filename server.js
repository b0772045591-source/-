import express from 'express';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { YemotRouter } from 'yemot-router2';

const { GEMINI_API_KEY, LINE_SECRET, ALLOWED_PHONES = '' } = process.env;
// המודל הראשון הוא ברירת המחדל. הבאים בתור משמשים אם הוא עמוס או שהמכסה שלו נגמרה
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.8-flash,gemini-3.1-flash-lite')
    .split(',').map((m) => m.trim()).filter(Boolean);
const PORT = process.env.PORT || 3000;
const ANSWER_TIMEOUT_MS = Number(process.env.ANSWER_TIMEOUT_MS) || 20_000;
const MAX_HISTORY = 20;

// עם אסימון של ימות המשיח הקו מקליט את השאלה ו-Gemini מאזין לה, בלי זיהוי הדיבור של ימות
const YEMOT_TOKEN = (process.env.YEMOT_TOKEN || '').trim();
const YEMOT_API = process.env.YEMOT_BASE_URL || 'https://www.call2all.co.il/ym/api';

const digits = (s) => String(s).replace(/\D/g, '');
const allowed = new Set(ALLOWED_PHONES.split(',').map(digits).filter(Boolean));

// ALLOWED_PHONES=* פותח את הקו לכל מספר, עם מגבלת שאלות יומית לכל מתקשר ולכל הקו
const openToAll = ALLOWED_PHONES.trim() === '*';
const PHONE_DAILY_LIMIT = Number(process.env.PHONE_DAILY_LIMIT) || 30;
const LINE_DAILY_LIMIT = Number(process.env.LINE_DAILY_LIMIT) || 300;
let usage = { day: '', total: 0, phones: new Map() };

// סופר שאלה ומחזיר הודעה אם המתקשר או הקו הגיעו למגבלה. הספירה מתאפסת בחצות ובהפעלה מחדש
function overLimit (call) {
    if (!openToAll) return null;
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    if (usage.day !== day) usage = { day, total: 0, phones: new Map() };
    const phone = digits(call.phone) || 'חסוי';
    const count = usage.phones.get(phone) ?? 0;
    if (count >= PHONE_DAILY_LIMIT) return 'הגעתם למספר השאלות היומי. אפשר להתקשר שוב מחר';
    if (usage.total >= LINE_DAILY_LIMIT) return 'הקו הגיע למספר השאלות היומי. אפשר להתקשר שוב מחר';
    usage.phones.set(phone, count + 1);
    usage.total++;
    return null;
}

const NOTICE = openToAll ? 'שלום. כאן עוזר בינה מלאכותית. השאלות מוקלטות ונשלחות לגוגל. אין למסור פרטים אישיים' : 'שלום';

const missing = [!LINE_SECRET && 'LINE_SECRET', !openToAll && !allowed.size && 'ALLOWED_PHONES'].filter(Boolean);
if (missing.length) {
    console.error('חסרים משתני סביבה:', missing.join(', '));
    process.exit(1);
}
if (!GEMINI_API_KEY) console.warn('חסר GEMINI_API_KEY. השרת פועל, אבל לא יוכל לענות על שאלות');

// אפשר לשנות כאן את אופי התשובות
const SYSTEM = `אתה עוזר קולי בשיחת טלפון בעברית. השאלות מגיעות מזיהוי דיבור וייתכנו בהן שגיאות.
ענה בקצרה, עד ארבעה משפטים, במשפטים קצרים ופשוטים שנוח לשמוע.
בלי רשימות, סימני עיצוב, קישורים, אימוג'י או ראשי תיבות.
המאזינים שומרי תורה ומצוות. דבר בשפה נקייה ומכובדת, אל תפסוק הלכה והפנה לרב מוסמך.
אין לך גישה לאינטרנט או לשעון. אם אינך יודע, אמור זאת ואל תמציא.`;

// ימות משתמשת בנקודה, מקף, גרשיים ועוד כתווי בקרה, ולכן מנקים אותם ומפצלים למשפטים
export function toMessages (text) {
    const parts = text
        .replace(/(\d),(?=\d{3})/g, '$1')
        .replace(/(\d)\.(?=\d)/g, '$1 נקודה ')
        .replace(/%/g, ' אחוז ')
        .replace(/["'`׳״’‘“”]/g, '')
        .split(/[.!?;\n]+|:(?!\d)/)
        .map((s) => s.replace(/[^\p{L}\p{M}\p{N}: ]/gu, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
    return (parts.length ? parts : ['לא התקבלה תשובה']).map((data) => ({ type: 'text', data }));
}

const API = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';

const AUDIO_NOTE = 'השאלה האחרונה מצורפת כהקלטה. החזר JSON: בשדה heard תמלול מדויק של ההקלטה, ובשדה answer התשובה. אם אין בהקלטה דיבור ברור, השאר את שני השדות ריקים.';

// כל תור הוא { role, text } או { role, audio } כשהשאלה היא הקלטת wav. מחזיר { heard, answer }
async function askModel (model, history, timeoutMs) {
    const audio = history.at(-1).audio;
    const generationConfig = { maxOutputTokens: 2000 };
    if (!model.includes('lite')) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
    if (audio) {
        generationConfig.responseMimeType = 'application/json';
        generationConfig.responseSchema = {
            type: 'OBJECT',
            properties: { heard: { type: 'STRING' }, answer: { type: 'STRING' } },
            required: ['heard', 'answer']
        };
    }
    const res = await fetch(`${API}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: audio ? `${SYSTEM}\n${AUDIO_NOTE}` : SYSTEM }] },
            contents: history.map((turn) => ({
                role: turn.role,
                parts: [turn.audio
                    ? { inlineData: { mimeType: 'audio/wav', data: turn.audio.toString('base64') } }
                    : { text: turn.text }]
            })),
            generationConfig
        }),
        signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${res.status} ${data.error?.message ?? ''}`);
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(audio ? '' : ' ').trim();
    if (!text) throw new Error(`תשובה ריקה (${data.candidates?.[0]?.finishReason ?? data.promptFeedback?.blockReason ?? 'ללא סיבה'})`);
    if (!audio) return { heard: history.at(-1).text, answer: text };
    const { heard = '', answer = '' } = JSON.parse(text);
    return { heard: heard.trim(), answer: answer.trim() };
}

// פונה למודל הראשון. אם הוא נכשל או מתעכב, מצרף את הבא בתור, והתשובה הראשונה קובעת
const HEDGE_MS = Number(process.env.HEDGE_MS) || 3500;

function ask (history) {
    return new Promise((resolve) => {
        const deadline = Date.now() + ANSWER_TIMEOUT_MS;
        let next = 0;
        let running = 0;
        let done = false;
        let timer;
        const finish = (reply) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(reply);
        };
        const start = () => {
            clearTimeout(timer);
            if (done || next >= MODELS.length) return;
            const model = MODELS[next++];
            running++;
            timer = setTimeout(start, HEDGE_MS);
            askModel(model, history, Math.max(1000, deadline - Date.now())).then(finish, (error) => {
                running--;
                if (done) return;
                console.error(`שגיאה מ-${model}:`, error.message);
                if (next < MODELS.length) start();
                else if (!running) finish(null);
            });
        };
        start();
    });
}

// קול של גוגל. התשובה מוקראת לקובץ, עולה לימות ומושמעת. אם משהו נכשל, ימות מקריאה את הטקסט
const TTS_MODELS = (process.env.GEMINI_TTS_MODELS ?? 'gemini-3.8-flash-lite-tts,gemini-3.8-flash-tts')
    .split(',').map((m) => m.trim()).filter(Boolean);
const VOICE = process.env.GEMINI_VOICE || 'Charon';
const TTS_TIMEOUT_MS = Number(process.env.TTS_TIMEOUT_MS) || 12_000;

// ממיר PCM של 16 ביט לקובץ wav בקצב 8000, הקצב של קו טלפון
export function toPhoneWav (pcm, rate) {
    const input = new Int16Array(Math.floor(pcm.length / 2));
    for (let i = 0; i < input.length; i++) input[i] = pcm.readInt16LE(i * 2);
    const step = rate / 8000;
    const half = Math.ceil(step * 8);
    const length = Math.floor(input.length / step);
    const out = Buffer.alloc(44 + length * 2);
    for (let i = 0; i < length; i++) {
        const center = i * step;
        let sum = 0;
        let weight = 0;
        for (let j = Math.max(0, Math.ceil(center - half)); j <= Math.min(input.length - 1, center + half); j++) {
            const x = (j - center) / step * 0.9;
            const w = (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * (j - center) / half));
            sum += input[j] * w;
            weight += w;
        }
        out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sum / weight))), 44 + i * 2);
    }
    out.write('RIFF', 0); out.writeUInt32LE(36 + length * 2, 4); out.write('WAVEfmt ', 8);
    out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
    out.writeUInt32LE(8000, 24); out.writeUInt32LE(16000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
    out.write('data', 36); out.writeUInt32LE(length * 2, 40);
    return out;
}

async function speakWith (model, text) {
    const res = await fetch(`${API}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text }] }],
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } }
            }
        }),
        signal: AbortSignal.timeout(TTS_TIMEOUT_MS)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${res.status} ${data.error?.message ?? ''}`);
    const chunks = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.inlineData).filter(Boolean);
    if (!chunks.length) throw new Error(`לא התקבל קול (${data.candidates?.[0]?.finishReason ?? 'ללא סיבה'})`);
    let audio = Buffer.concat(chunks.map((c) => Buffer.from(c.data, 'base64')));
    let rate = Number(/rate=(\d+)/.exec(chunks[0].mimeType)?.[1]) || 24000;
    if (audio.subarray(0, 4).toString('latin1') === 'RIFF') {
        rate = audio.readUInt32LE(24);
        audio = audio.subarray(audio.indexOf('data') + 8);
    }
    return toPhoneWav(audio, rate);
}

// מחזיר קובץ wav, או null אם אין קול זמין
async function speak (text) {
    if (!yemotReady && process.env.TTS_TEST !== 'yes') return null;
    for (const model of TTS_MODELS) {
        try {
            return await speakWith(model, text);
        } catch (error) {
            console.error(`שגיאת קול מ-${model}:`, error.message);
            if (error.name === 'TimeoutError') return null;
        }
    }
    return null;
}

async function uploadAudio (path, wav) {
    const form = new FormData();
    form.append('file', new Blob([wav], { type: 'audio/wav' }), path.split('/').at(-1));
    const res = await fetch(await yemotUrl('UploadFile', { path: `ivr2:${path}`, convertAudio: '0' }), {
        method: 'POST', body: form, signal: AbortSignal.timeout(10_000)
    });
    const data = await res.json().catch(() => ({}));
    if (data.responseStatus !== 'OK') throw new Error(data.message ?? `${res.status}`);
}

// הופך טקסט להודעה בקול של גוגל. path הוא הקובץ שיש למחוק אחרי ההשמעה
async function voiceMessage (folder, text) {
    const wav = await speak(text);
    if (wav) {
        const path = `${folder === '/' ? '' : folder}/ag${stamp()}`;
        try {
            await uploadAudio(`${path}.wav`, wav);
            return { prompt: [{ type: 'file', data: path }], path: `${path}.wav` };
        } catch (error) {
            console.error('העלאת הקול לימות נכשלה:', error.message);
        }
    }
    return { prompt: toMessages(text), path: null };
}

// חותמת זמן של 13 ספרות שאינה חוזרת גם כששתי שיחות מגיעות באותו רגע
let lastStamp = 0;
const stamp = () => (lastStamp = Math.max(lastStamp + 1, Date.now()));

const callFolder = (call) => `/${String(call.extension ?? '').replace(/^\/+|\/+$/g, '')}`;

// YEMOT_TOKEN הוא מפתח API, או 'מספר מערכת:סיסמה' ואז מתחברים ומקבלים אסימון זמני
let yemotReady = false;
let session = { token: '', expires: 0 };

async function yemotToken () {
    const colon = YEMOT_TOKEN.indexOf(':');
    if (colon < 0) return YEMOT_TOKEN;
    if (Date.now() < session.expires) return session.token;
    const res = await fetch(`${YEMOT_API}/Login`, {
        method: 'POST',
        body: new URLSearchParams({ username: digits(YEMOT_TOKEN.slice(0, colon)), password: YEMOT_TOKEN.slice(colon + 1).trim() }),
        signal: AbortSignal.timeout(8000)
    });
    const data = await res.json().catch(() => ({}));
    if (!data.token) throw new Error(`ההתחברות נדחתה: ${data.message ?? data.responseStatus ?? res.status}`);
    session = { token: data.token, expires: Date.now() + 10 * 60_000 };
    return session.token;
}

const yemotUrl = async (command, params) => `${YEMOT_API}/${command}?${new URLSearchParams({ token: await yemotToken(), ...params })}`;

// בודק את הגישה לימות. בלי גישה תקינה הקו מודיע על תקלה, ולא עובר לזיהוי הדיבור של ימות
async function checkYemot () {
    if (!YEMOT_TOKEN) return;
    try {
        const res = await fetch(await yemotUrl('GetIVR2Dir', { path: 'ivr2:/' }), { signal: AbortSignal.timeout(8000) });
        const data = await res.json();
        if (data.responseStatus !== 'OK') throw new Error(data.message ?? data.responseStatus);
        yemotReady = true;
        console.log('החיבור לימות המשיח תקין');
    } catch (error) {
        yemotReady = false;
        const kind = YEMOT_TOKEN.includes(':')
            ? `מספר וסיסמה, ${digits(YEMOT_TOKEN.split(':')[0]).length} ספרות במספר`
            : 'מפתח בלי נקודתיים';
        console.error(`החיבור לימות המשיח נכשל (${kind}): ${error.message.replaceAll(YEMOT_TOKEN, '***')}`);
    }
}

async function downloadRecording (path) {
    for (let attempt = 1; ; attempt++) {
        const res = await fetch(await yemotUrl('DownloadFile', { path: `ivr2:${path}` }), { signal: AbortSignal.timeout(8000) });
        const file = Buffer.from(await res.arrayBuffer());
        if (res.ok && file.subarray(0, 4).toString('latin1') === 'RIFF') return file;
        if (attempt === 3) throw new Error(`ההורדה נכשלה (${res.status}): ${file.subarray(0, 200).toString()}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

// מוחק רק קובץ שהקו הזה הקליט: השם חייב להיות ai או ag ואחריו 13 ספרות, או הקלטה בתיקיית השאלות שלו
async function deleteRecording (path) {
    const own = /^(\/\w+)*\/a[ig]\d{13}\.wav$/.test(path);
    const question = LINE_EXT && RECORD_FOLDERS.some((folder) => path.startsWith(`${folder}/`) && /^\d+\.wav$/.test(path.slice(folder.length + 1)));
    if (!own && !question) return;
    try {
        const res = await fetch(await yemotUrl('FileAction', { action: 'delete', what: `ivr2:${path}` }), { signal: AbortSignal.timeout(8000) });
        const data = await res.json();
        if (data.responseStatus !== 'OK') console.error('מחיקת ההקלטה נכשלה:', data.message);
    } catch (error) {
        console.error('מחיקת ההקלטה נכשלה:', error.name);
    }
}

// מצב בלי סולמית: שלוחת הקלטה פנימית מסיימת לבד אחרי שקט ומחזירה את השיחה לקו.
// LINE_EXT הוא מספר השלוחה של הקו. בלי המשתנה המצב כבוי
const LINE_EXT = (process.env.LINE_EXT || '').replace(/^\/+|\/+$/g, '');
// לכל שיחה פעילה תיקיית הקלטה משלה, כדי ששאלות של מתקשרים שונים לא יתערבבו
const RECORD_FOLDERS = [7391, 7392, 7393, 7394, 7395, 7396].map((n) => `/${LINE_EXT}/${n}`);
const CALL_IDLE_MS = 4 * 60_000;
const SILENCE_SEC = Number(process.env.SILENCE_SEC) || 2;
const handsFreeCalls = new Map();
let handsFree = false;

async function yemotCommand (command, params) {
    const res = await fetch(await yemotUrl(command, params), { signal: AbortSignal.timeout(8000) });
    const data = await res.json();
    if (data.responseStatus !== 'OK') throw new Error(`${command}: ${data.message ?? data.responseStatus}`);
    return data;
}

async function setupHandsFree () {
    if (!yemotReady || !/^\d+(\/\d+)*$/.test(LINE_EXT)) return;
    try {
        for (const folder of RECORD_FOLDERS) {
            await yemotCommand('UpdateExtension', {
                path: `ivr2:${folder}`,
                type: 'record',
                title: 'הקלטת שאלות לקו הבינה',
                option_record: `${SILENCE_SEC}-1-60`,
                say_record_menu: 'no',
                say_record_number: 'no',
                record_name: 'no',
                record_ok: '#',
                record_end_goto: `/${LINE_EXT}`
            });
        }
        await listRecordings(RECORD_FOLDERS[0]);
        handsFree = true;
        console.log('מצב בלי סולמית מוכן');
    } catch (error) {
        console.error('הכנת המצב בלי סולמית נכשלה:', error.message);
    }
}

async function listRecordings (folder) {
    const data = await yemotCommand('GetIVR2Dir', { path: `ivr2:${folder}` });
    return (data.files ?? [])
        .map((file) => String(file.name ?? file.what ?? '').split('/').at(-1))
        .filter((name) => /^\d+\.wav$/.test(name));
}

async function handsFreeTurn (call) {
    for (const [id, old] of handsFreeCalls) if (Date.now() - old.time > CALL_IDLE_MS) handsFreeCalls.delete(id);
    const start = Date.now();
    const state = handsFreeCalls.get(call.callId);
    const taken = new Set([...handsFreeCalls.values()].map((other) => other.folder));
    const folder = state?.folder ?? RECORD_FOLDERS.find((item) => !taken.has(item));
    if (!folder) return 'fallback';
    // תופסים את התיקייה מיד, לפני כל המתנה, כדי ששיחה מקבילה לא תקבל אותה
    if (!state) handsFreeCalls.set(call.callId, { history: [], misses: 0, spoken: null, known: [], time: Date.now(), folder });
    let history = [];
    let next = { prompt: toMessages(`${NOTICE}. במה אפשר לעזור`), path: null };
    let misses = 0;
    let removed = null;

    if (state) {
        history = state.history;
        if (state.spoken) deleteRecording(state.spoken);
        const fresh = (await listRecordings(folder)).filter((name) => !state.known.includes(name)).sort((a, b) => parseInt(b) - parseInt(a));
        let reply = null;
        if (fresh.length) {
            const path = `${folder}/${fresh[0]}`;
            const limit = overLimit(call);
            if (limit) {
                deleteRecording(path);
                handsFreeCalls.delete(call.callId);
                return call.id_list_message(toMessages(limit));
            }
            const audio = await downloadRecording(path);
            removed = deleteRecording(path);
            reply = await ask([...history, { role: 'user', audio }]);
        }
        if (reply?.answer) {
            history = [...history, { role: 'user', text: reply.heard || 'שאלה קולית' }, { role: 'model', text: reply.answer }].slice(-MAX_HISTORY);
            next = await voiceMessage(`/${LINE_EXT}`, reply.answer);
        } else {
            misses = state.misses + 1;
            if (misses >= 3) {
                handsFreeCalls.delete(call.callId);
                // שלוש פעמים בלי הקלטה: ממשיכים את השיחה במצב הרגיל, עם סולמית
                return fresh.length ? call.hangup() : 'fallback';
            }
            next.prompt = toMessages(fresh.length && !reply ? 'לא הצלחתי לענות. נסו שוב' : 'לא שמעתי. נסו שוב');
        }
        console.log(`תור: ${fresh.length ? 'התקבלה הקלטה' : 'אין הקלטה'}, ${reply?.answer ? 'נענה' : 'לא נענה'}, ${Date.now() - start} אלפיות שנייה`);
    }
    // ימות עשויה להשתמש שוב באותו מספר קובץ, לכן מחכים למחיקה לפני רישום הקבצים הקיימים
    await removed;
    handsFreeCalls.set(call.callId, { history, misses, spoken: next.path, known: await listRecordings(folder), time: Date.now(), folder });
    call.id_list_message(next.prompt, { prependToNextAction: true });
    return call.go_to_folder(folder);
}

// מקליט שאלה ומחזיר אותה כקובץ wav, או null אם לא התקבלה הקלטה
async function recordQuestion (call, prompt) {
    const folder = callFolder(call);
    const name = `ai${stamp()}`;
    const result = String(await call.read(prompt, 'record', {
        path: folder, file_name: name, no_confirm_menu: true, max_length: 60
    }) ?? '');
    if (!result || result === 'None') return null;
    const path = `${folder === '/' ? '' : folder}/${name}.wav`;
    try {
        return await downloadRecording(path);
    } finally {
        deleteRecording(path);
    }
}

const router = YemotRouter({
    timeout: '15m',
    uncaughtErrorHandler: (error, call) => {
        console.error('שגיאה בשיחה:', error.message);
        return call.id_list_message(toMessages('אירעה תקלה. נסו שוב מאוחר יותר'));
    }
});

router.all('/', async (call) => {
    if (!openToAll && !allowed.has(digits(call.phone))) {
        return call.id_list_message(toMessages('המספר שלך אינו מורשה בקו זה'));
    }

    if (!GEMINI_API_KEY) {
        return call.id_list_message(toMessages('הקו מחובר אבל עדיין חסר מפתח בשרת'));
    }

    if (YEMOT_TOKEN && !yemotReady) await checkYemot();
    // כשהוגדר YEMOT_TOKEN לא משתמשים לעולם בזיהוי הדיבור של ימות, כי הוא מחייב יחידות
    if (YEMOT_TOKEN && !yemotReady) return call.id_list_message(toMessages('יש תקלה זמנית בקו. נסו שוב מאוחר יותר'));
    const recording = yemotReady;
    if (handsFree && String(call.extension).replace(/^\/+|\/+$/g, '') === LINE_EXT) {
        try {
            if (await handsFreeTurn(call) !== 'fallback') return;
        } catch (error) {
            // יציאה וניתוק הם חלק רגיל מהזרימה של הספרייה
            if (['ExitError', 'HangupError', 'TimeoutError'].includes(error.constructor.name) && error.name !== 'TimeoutError') throw error;
            console.error('תקלה במצב בלי סולמית, עוברים למצב הרגיל:', error.message);
            handsFreeCalls.delete(call.callId);
        }
    }
    let history = [];
    let empty = 0;
    let spoken = null;
    let prompt = toMessages(recording
        ? `${NOTICE}. שאלו את שאלתכם אחרי הצליל ובסיום הקישו סולמית`
        : `${NOTICE}. שאלו את שאלתכם אחרי הצליל. להתחלת שיחה חדשה הקישו אפס וסולמית`);

    while (true) {
        let question = null;
        if (recording) {
            try {
                const played = spoken;
                spoken = null;
                const audio = await recordQuestion(call, prompt).finally(() => played && deleteRecording(played));
                if (audio) question = { role: 'user', audio };
            } catch (error) {
                // ניתוק או סיום שיחה חייבים להגיע לספרייה
                if (!/^ההורדה נכשלה|^ההתחברות נדחתה|fetch failed|aborted/.test(error.message)) throw error;
                console.error('שגיאה בקבלת ההקלטה:', error.message);
                prompt = toMessages('לא הצלחתי לקבל את ההקלטה. נסו שוב ובסיום הקישו סולמית');
                if (++empty >= 3) return call.id_list_message(toMessages('יש תקלה בקבלת ההקלטות. נסו שוב מאוחר יותר'));
                continue;
            }
        } else {
            const said = String(await call.read(prompt, 'stt') ?? '').trim();
            if (said === '0') {
                history = [];
                prompt = toMessages('התחלנו שיחה חדשה. מה השאלה');
                continue;
            }
            if (said && said !== 'None') question = { role: 'user', text: said };
        }

        const limit = question && overLimit(call);
        if (limit) return call.id_list_message(toMessages(limit));

        const reply = question && await ask([...history, question]);
        if (question && !reply) {
            prompt = toMessages('לא הצלחתי לענות. נסו לשאול שוב');
            continue;
        }
        if (!reply?.answer) {
            if (++empty >= 3) return call.hangup();
            prompt = toMessages('לא שמעתי. נסו שוב');
            continue;
        }

        empty = 0;
        history = [...history, { role: 'user', text: reply.heard || 'שאלה קולית' }, { role: 'model', text: reply.answer }].slice(-MAX_HISTORY);
        if (recording) {
            ({ prompt, path: spoken } = await voiceMessage(callFolder(call), reply.answer));
        } else {
            prompt = [...toMessages(reply.answer), ...toMessages('אפשר להמשיך לשאול')];
        }
    }
});

const app = express();
app.use(express.urlencoded({ extended: true }));
app.get('/health', (req, res) => res.send('ok'));
app.use(`/yemot/${encodeURIComponent(LINE_SECRET)}`, router.asExpressRouter);
app.listen(PORT, async () => {
    console.log(`השרת פועל בפורט ${PORT}, מודלים: ${MODELS.join(', ')}`);
    await checkYemot();
    await setupHandsFree();
    if (!GEMINI_API_KEY) return;
    // בדיקה קצרה בהפעלה, כדי שתקלה במפתח תופיע ביומן עוד לפני השיחה הראשונה
    const start = Date.now();
    const answer = (await ask([{ role: 'user', text: 'בדיקת קו. אמור במשפט אחד קצר שהקו פועל' }]))?.answer;
    console.log(answer ? `בדיקת Gemini הצליחה תוך ${Date.now() - start} אלפיות שנייה: ${answer}` : 'בדיקת Gemini נכשלה');
    if (process.env.TTS_TEST === 'yes') {
        const begin = Date.now();
        const wav = await speak('שלום, זוהי בדיקה של הקול בקו הטלפון.');
        console.log(wav ? `בדיקת הקול הצליחה תוך ${Date.now() - begin} אלפיות שנייה, אורך ${((wav.length - 44) / 16000).toFixed(1)} שניות` : 'בדיקת הקול נכשלה');
    }
    if (process.env.LIVE_TEST === 'yes') liveTest();
    if (process.env.UDP_TEST === 'yes') udpTest();
});

// בדיקה חד פעמית: האם המפתח מקבל שיחה חיה מ-Gemini
function liveTest () {
    const begin = Date.now();
    const ws = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${GEMINI_API_KEY}`);
    const timer = setTimeout(() => finish('נכשלה: אין תשובה תוך 15 שניות'), 15_000);
    let first = 0;
    let bytes = 0;
    function finish (result) {
        clearTimeout(timer);
        console.log(`בדיקת שיחה חיה ${result.replaceAll(GEMINI_API_KEY, '***')}`);
        finish = () => {};
        ws.close();
    }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(JSON.stringify({ setup: {
        model: 'models/gemini-3.8-live',
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } } } },
        systemInstruction: { parts: [{ text: 'ענה בעברית' }] },
        realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: 'START_SENSITIVITY_LOW', endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH', prefixPaddingMs: 200, silenceDurationMs: 600 } }
    } }));
    ws.onmessage = ({ data }) => {
        const message = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString());
        if (message.setupComplete) ws.send(JSON.stringify({ realtimeInput: { text: 'אמור רק: הקו פועל' } }));
        for (const part of message.serverContent?.modelTurn?.parts ?? []) {
            if (!part.inlineData) continue;
            first ||= Date.now() - begin;
            bytes += part.inlineData.data.length * 0.75;
        }
        if (message.serverContent?.turnComplete) finish(`הצליחה: קול ראשון תוך ${first} אלפיות שנייה, אורך ${(bytes / 48000).toFixed(1)} שניות`);
    };
    ws.onclose = (event) => finish(`נכשלה: ${event.code} ${event.reason}`);
    ws.onerror = () => {};
}

// בדיקה חד פעמית: האם אפשר להוציא UDP מהשרת, ואם שרת ה-SIP של ימות עונה
async function udpTest () {
    const probe = async (name, host, port, packet) => {
        try {
            const { address } = await dns.lookup(host, 4);
            const socket = dgram.createSocket('udp4');
            const begin = Date.now();
            const reply = await new Promise((resolve) => {
                setTimeout(() => resolve(null), 5000);
                socket.on('message', (data) => resolve(data));
                socket.on('error', () => resolve(null));
                socket.bind(0, () => socket.send(packet(socket.address().port), port, address));
            });
            socket.close();
            console.log(`בדיקת UDP ${name}: ${reply ? `התקבלה תשובה תוך ${Date.now() - begin} אלפיות שנייה, ${reply.length} בתים, ${reply.toString('latin1').split('\r\n').filter((l) => /^(SIP|Server|User-Agent|Allow)/.test(l)).join(' | ')}` : 'אין תשובה'}`);
        } catch (error) {
            console.log(`בדיקת UDP ${name} נכשלה: ${error.message}`);
        }
    };
    const stun = () => Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), Buffer.from('abcdefghijkl')]);
    await probe('כללית', 'stun.l.google.com', 19302, stun);
    await probe('ימות המשיח', 'sip.yemot.co.il', 5060, (port) => Buffer.from([
        'OPTIONS sip:sip.yemot.co.il SIP/2.0', `Via: SIP/2.0/UDP 0.0.0.0:${port};branch=z9hG4bK${Date.now()};rport`,
        'Max-Forwards: 70', 'From: <sip:check@sip.yemot.co.il>;tag=1', 'To: <sip:sip.yemot.co.il>',
        `Call-ID: ${Date.now()}@check`, 'CSeq: 1 OPTIONS', 'Content-Length: 0', '', ''].join('\r\n')));
}
