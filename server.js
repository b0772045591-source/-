import express from 'express';
import { awakeFirst, quotaError, restModel } from './gemini.js';
import { checkLive, liveBlocked, liveConfigured, liveExpect, liveReady, startLive } from './live.js';
import { afterCall, answered, mailbox } from './calls.js';
import { appHandler, appsReady } from './apps.js';
import { flowHandler, flowPath, liveInfo as sayInfo } from './flow.js';
import { dueDates } from './personal.js';
import { dueReminders } from './more.js';
import { readProfile } from './profile.js';
import { managerEntry, entryAllowed, gate, isManager, loadControl, takeTell } from './control.js';
import { cleanInfo, runTool, validMail } from './tools.js';
import { levelWav, toPhoneWav } from './audio.js';
import { joinSystem } from './systems.js';
import { YemotRouter } from 'yemot-router2';

const { GEMINI_API_KEY, LINE_SECRET, ALLOWED_PHONES = '' } = process.env;
// המודל הראשון הוא ברירת המחדל. הבאים בתור משמשים אם הוא עמוס או שהמכסה שלו נגמרה
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.6-flash,gemini-3.8-flash,gemini-3.1-flash-lite')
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

const NOTICE = openToAll ? 'שלום. אני העוזר החכם של חברת הטכנולוגיה סטאר, בינה מלאכותית. השאלות מוקלטות ונשלחות לגוגל. אין למסור פרטים אישיים' : 'שלום. אני העוזר החכם של חברת הטכנולוגיה סטאר, בינה מלאכותית';

const missing = [!LINE_SECRET && 'LINE_SECRET', !openToAll && !allowed.size && 'ALLOWED_PHONES'].filter(Boolean);
if (missing.length) {
    console.error('חסרים משתני סביבה:', missing.join(', '));
    process.exit(1);
}
if (!GEMINI_API_KEY) console.warn('חסר GEMINI_API_KEY. השרת פועל, אבל לא יוכל לענות על שאלות');

// אפשר לשנות כאן את אופי התשובות
const SYSTEM = `אתה עוזר קולי בשיחת טלפון בעברית. השאלות מגיעות מזיהוי דיבור וייתכנו בהן שגיאות.
דבר כמו חבר טוב: חם, פשוט ובגובה העיניים, ובשפה מכובדת. אתה העוזר החכם של חברת הטכנולוגיה סטאר, בינה מלאכותית. אם שואלים מי פיתח או פתח אותך: חברת הטכנולוגיה סטאר. המודל עצמו הוא של גוגל.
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
    if (!res.ok) throw quotaError(res.status, data);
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
        const models = awakeFirst(MODELS);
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
            if (done || next >= models.length) return;
            const model = models[next++];
            running++;
            timer = setTimeout(start, HEDGE_MS);
            askModel(model, history, Math.max(1000, deadline - Date.now())).then(finish, (error) => {
                running--;
                restModel(model, error);
                if (done) return;
                console.error(`שגיאה מ-${model}:`, error.message);
                if (next < models.length) start();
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
        if (res.ok && file.subarray(0, 4).toString('latin1') === 'RIFF') return levelWav(file);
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
    let next = { prompt: toMessages(`${NOTICE}. במה אוכל לעזור`), path: null };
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

// דיבור חופשי בשלוחות שהעוזר כתב: ההקלטה מתומללת ב-Gemini, בלי זיהוי הדיבור של ימות. רק במערכת של בעל הקו
async function hearSpeech (call, text) {
    const mine = digits(YEMOT_TOKEN.split(':')[0]);
    if (!yemotReady || !YEMOT_TOKEN.includes(':') || digits(call.did) !== mine) throw new Error('דיבור חופשי אפשרי רק במערכת הראשית');
    const audio = await recordQuestion(call, toMessages(`${text}. דברו אחרי הצליל ובסיום הקישו סולמית`));
    if (!audio) return '';
    return (await ask([{ role: 'user', audio }]))?.heard ?? '';
}

const router = YemotRouter({
    timeout: '15m',
    uncaughtErrorHandler: (error, call) => {
        console.error('שגיאה בשיחה:', error.message);
        return call.id_list_message(toMessages('אירעה תקלה. נסו שוב מאוחר יותר'));
    }
});

router.all('/', async (call) => {
    if (!openToAll && !allowed.has(digits(call.phone)) && !isManager(call.phone)) {
        return call.id_list_message(toMessages('המספר שלך אינו מורשה בקו זה'));
    }
    const shut = await gate(call.phone, 'questions', call.callId);
    if (shut) return call.id_list_message(toMessages(shut));
    if (!await entryAllowed(call, toMessages)) return call.id_list_message(toMessages('קוד הכניסה שגוי. להתראות'));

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

// שיחה חיה: השלוחה פונה קודם לכאן כדי להעיר את השרת, ומשם עוברת לחשבון ה-SIP
const LIVE_EXT = (process.env.LIVE_EXT || '').replace(/^\/+|\/+$/g, '');
const liveRouter = YemotRouter({
    timeout: '2m',
    uncaughtErrorHandler: (error, call) => {
        console.error('שגיאה בכניסה לשיחה החיה:', error.message);
        return call.id_list_message(toMessages('אירעה תקלה. נסו שוב מאוחר יותר'));
    }
});
liveRouter.all('/', async (call) => {
    if (!openToAll && !allowed.has(digits(call.phone)) && !isManager(call.phone)) return call.id_list_message(toMessages('המספר שלך אינו מורשה בקו זה'));
    const shut = await gate(call.phone, 'live', call.callId);
    if (shut) return call.id_list_message(toMessages(shut));
    if (!await entryAllowed(call, toMessages)) return call.id_list_message(toMessages('קוד הכניסה שגוי. להתראות'));
    const full = liveBlocked(call.phone);
    if (full) return call.id_list_message(toMessages(full));
    const managerOk = await managerEntry(call, toMessages);
    const [ready, info] = await Promise.all([liveReady(), readLiveInfo()]);
    const [messages, reminders, dates, profile] = ready ? await Promise.all([mailbox(call.phone), dueReminders(call.phone), dueDates(call.phone), readProfile(call.phone)]) : [[], [], [], null];
    if (!ready) return call.id_list_message(toMessages('השיחה החיה אינה זמינה כרגע. נסו שוב בעוד דקה'));
    const waiting = [...await takeTell(call.phone), ...messages, ...reminders, ...dates];
    liveExpect(call.phone, { info, mail: validMail(MAIL_WEBHOOK) ? MAIL_WEBHOOK : '', own: true, managerOk, yemotCallId: call.callId, waiting, profile: profile ?? {} });
    return call.go_to_folder(`/${LIVE_EXT}/1`);
});

// אדם שאליו התקשר העוזר ענה לטלפון
liveRouter.all('/out', async (call) => {
    const job = answered(call.phone);
    if (!job || !await liveReady()) return call.hangup();
    liveExpect(call.phone, { outbound: job });
    return call.go_to_folder(`/${LIVE_EXT}/1`);
});

const MAIL_WEBHOOK = (process.env.MAIL_WEBHOOK || '').trim();

// המידע שהעוזר מוסר למתקשרים, מתוך הקובץ info.ini בשלוחה. נשמר בזיכרון 3 דקות
let liveInfo = { text: '', time: 0 };
async function readLiveInfo () {
    if (!yemotReady || Date.now() - liveInfo.time < 180_000) return liveInfo.text;
    try {
        const res = await fetch(await yemotUrl('GetTextFile', { what: `ivr2:/${LIVE_EXT}/info.ini` }), { signal: AbortSignal.timeout(5000) });
        liveInfo = { text: cleanInfo((await res.json()).contents), time: Date.now() };
    } catch (error) {
        console.error('קריאת המידע לשיחה החיה נכשלה:', error.message);
    }
    return liveInfo.text;
}

// שיחה חיה למערכות אחרות: כל מערכת שולחת את הטוקן שלה מתוך ext.ini
const JOIN_CODE = (process.env.JOIN_CODE || '').trim();
const joinRouter = YemotRouter({
    timeout: '2m',
    uncaughtErrorHandler: (error, call) => {
        console.error('שגיאה בחיבור מערכת:', error.message);
        return call.id_list_message(toMessages('אירעה תקלה. נסו שוב מאוחר יותר'));
    }
});
joinRouter.all('/', async (call) => {
    const { folder, message } = await joinSystem({ token: call.values.token, key: call.values.gemini, extension: call.extension, mail: call.values.mail, caller: call.phone });
    return folder ? call.go_to_folder(folder) : call.id_list_message(toMessages(message));
});

// רושם ביומן את יתרת היחידות ואת החיובים האחרונים, כדי לראות אם הקו צורך יחידות
let lastUnits = null;
async function checkUnits (when, details = false) {
    if (!yemotReady) return;
    try {
        const session = await yemotCommand('GetSession', {});
        const units = Number(session.units);
        console.log(`יחידות (${when}): ${session.units ?? `לא נמצא, שדות: ${Object.keys(session).join(',')}`}${lastUnits !== null && units !== lastUnits ? `, שינוי של ${(units - lastUnits).toFixed(2)}` : ''}`);
        if (Number.isFinite(units)) lastUnits = units;
        if (!details) return;
        const data = await yemotCommand('GetTransactions', { first: '0', limit: '15' });
        const list = data.transactions ?? [];
        console.log(`חיובים אחרונים: ${list.length || `אין, שדות: ${Object.keys(data).join(',')}`}`);
        for (const item of list) console.log('חיוב:', JSON.stringify(item).replace(/\d{9,}/g, (n) => `***${n.slice(-3)}`).slice(0, 260));
    } catch (error) {
        console.error('בדיקת היחידות נכשלה:', error.message);
    }
}

// יוצר את שלוחות השיחה החיה, ולא נוגע בשלוחה שכבר יש בה הגדרות אחרות
async function setupLiveExtensions () {
    if (!yemotReady || !/^\d+$/.test(LIVE_EXT)) return;
    const wanted = {
        [`/${LIVE_EXT}`]: {
            type: 'api',
            title: 'שיחה חיה עם בינה מלאכותית',
            api_link: `${process.env.RENDER_EXTERNAL_URL}/live/${LINE_SECRET}`,
            api_url_post: 'yes',
            api_say_tts: 'no'
        },
        [`/${LIVE_EXT}/1`]: { type: 'sip', title: 'חיבור השיחה החיה', account_dial_number: process.env.SIP_ACCOUNT || '2', sip_timeout: '20', sip_dial_end_go_to: `/${LIVE_EXT}/2` },
        [`/${LIVE_EXT}/2`]: { type: 'api', title: 'המשך אחרי השיחה החיה', api_link: `${process.env.RENDER_EXTERNAL_URL}/after/${LINE_SECRET}`, api_url_post: 'yes', api_say_tts: 'no' },
        [`/${LIVE_EXT}/3`]: { type: 'api', title: 'שיחה יוצאת של העוזר', api_link: `${process.env.RENDER_EXTERNAL_URL}/live/${LINE_SECRET}/out`, api_url_post: 'yes', api_say_tts: 'no' }
    };
    for (const [folder, settings] of Object.entries(wanted)) {
        try {
            const res = await fetch(await yemotUrl('GetTextFile', { what: `ivr2:${folder}/ext.ini` }), { signal: AbortSignal.timeout(8000) });
            const data = await res.json();
            const current = String(data.contents ?? '').trim();
            if (current && !current.includes(settings.title)) {
                console.log(`בשלוחה ${folder} כבר יש הגדרות אחרות, ולכן לא שיניתי אותה`);
                continue;
            }
            if (!current) console.log(`שלוחה ${folder}: ${data.responseStatus} ${data.message ?? ''} ${Object.keys(data).join(',')}`);
            if (!liveConfigured()) continue;
            await yemotCommand('UpdateExtension', { path: `ivr2:${folder}`, ...settings });
            console.log(`שלוחה ${folder} מוכנה`);
        } catch (error) {
            console.error(`הכנת שלוחה ${folder} נכשלה:`, error.message);
        }
    }
    if (!liveConfigured()) return;
    // קובץ ריק שבעל הקו ממלא בו מידע למתקשרים. לא נוגע בקובץ קיים
    try {
        const what = `ivr2:/${LIVE_EXT}/info.ini`;
        const res = await fetch(await yemotUrl('GetTextFile', { what }), { signal: AbortSignal.timeout(8000) });
        const data = await res.json();
        if (data.responseStatus !== 'OK' && /does not exist/.test(data.message)) {
            await yemotCommand('UploadTextFile', { what, contents: '; כאן כותבים מידע שהעוזר ימסור למתקשרים, בשפה חופשית\n; שורה שמתחילה בנקודה פסיק אינה נמסרת\n; לדוגמה: המשרד פתוח בימים ראשון עד חמישי, מתשע עד אחת\n' });
            console.log('נוצר קובץ info.ini למידע למתקשרים');
        }
    } catch (error) {
        console.error('הכנת קובץ המידע נכשלה:', error.message);
    }
}

const app = express();
app.use(express.urlencoded({ extended: true }));
app.get('/health', (req, res) => res.send('ok'));
app.use(`/yemot/${encodeURIComponent(LINE_SECRET)}`, router.asExpressRouter);
app.use(`/live/${encodeURIComponent(LINE_SECRET)}`, liveRouter.asExpressRouter);
// סוף השיחה החיה: העברה למספר או לשלוחה, או חזרה לתפריט הראשי
app.all(`/after/${encodeURIComponent(LINE_SECRET)}`, (req, res) => {
    const values = { ...req.query, ...req.body };
    res.type('text/plain').send(values.hangup === 'yes' ? 'ok' : afterCall(String(values.ApiCallId ?? '')));
});
if (flowPath) {
    const flowRouter = YemotRouter({ timeout: '2m', uncaughtErrorHandler: (error, call) => { console.error('שגיאה בשלוחת API:', error.message); return call.id_list_message(toMessages('אירעה תקלה. נסו שוב מאוחר יותר')); } });
    flowRouter.all('/', flowHandler({ toMessages, runTool, answer: async (text) => (await ask([{ role: 'user', text }]))?.answer ?? 'התשובה אינה זמינה כרגע' }));
    app.use(flowPath, flowRouter.asExpressRouter);
}
// שלוחות שהעוזר כתב להן קוד. לכל אחת כתובת אקראית משלה
if (appsReady()) {
    const appRouter = YemotRouter({ timeout: '5m', uncaughtErrorHandler: (error, call) => { console.error('שגיאה בשלוחת קוד:', error.message); return call.id_list_message(toMessages('אירעה תקלה. נסו שוב מאוחר יותר')); } });
    appRouter.all('/:id', appHandler({ toMessages, runTool, answer: async (text) => (await ask([{ role: 'user', text }]))?.answer ?? 'התשובה אינה זמינה כרגע', information: sayInfo, listen: hearSpeech }));
    app.use('/app', appRouter.asExpressRouter);
}
if (JOIN_CODE) app.use(`/join/${encodeURIComponent(JOIN_CODE)}`, joinRouter.asExpressRouter);
app.listen(PORT, async () => {
    console.log(`השרת פועל בפורט ${PORT}, מודלים: ${MODELS.join(', ')}`);
    await checkYemot();
    await loadControl();
    await setupHandsFree();
    await setupLiveExtensions();
    await startLive(() => setTimeout(() => checkUnits('אחרי שיחה חיה'), 60_000));
    await checkUnits('בהפעלה', process.env.UNITS_DETAILS === 'yes');
    await (await import('./relay.js')).startRelay();
    if (process.env.UNITS_SCAN === 'yes' && yemotReady) {
        const { scanCosts } = await import('./costs.js');
        const { seen, found } = await scanCosts(YEMOT_TOKEN);
        console.log(`סריקת עלויות: ${seen} שלוחות`);
        for (const item of found) console.log('עלות אפשרית:', item.text);
    }
    if (process.env.TOOLS_TEST === 'talk') await (await import('./selftest.js')).talkTest().catch((error) => console.log('בדיקת דיבור נכשלה:', error.message));
    if (process.env.TOOLS_TEST === 'reliable') await (await import('./selftest.js')).reliableTest();
    if (process.env.TOOLS_TEST === 'code') {
        const { codeTest } = await import('./selftest.js');
        await codeTest();
    }
    if (process.env.TOOLS_TEST === 'full') await (await import('./selftest.js')).moreTest();
    if (['yes', 'full', 'manager', 'caller'].includes(process.env.TOOLS_TEST)) {
        const { selfTest } = await import('./selftest.js');
        await selfTest();
        const reply = await fetch(`http://127.0.0.1:${PORT}/join/${encodeURIComponent(JOIN_CODE)}`, { method: 'POST', body: new URLSearchParams({ ApiCallId: 'test', ApiPhone: '000', ApiDID: '000', ApiExtension: '1' }) });
        console.log('בדיקת חיבור מערכות:', await reply.text());
    }
    if (!GEMINI_API_KEY) return;
    // בדיקה קצרה בהפעלה, כדי שתקלה במפתח תופיע ביומן עוד לפני השיחה הראשונה
    const start = Date.now();
    const answer = (await ask([{ role: 'user', text: 'בדיקת קו. אמור במשפט אחד קצר שהקו פועל' }]))?.answer;
    console.log(answer ? `בדיקת Gemini הצליחה תוך ${Date.now() - start} אלפיות שנייה: ${answer}` : 'בדיקת Gemini נכשלה');
    if (liveConfigured()) console.log('בדיקת השיחה החיה', await checkLive());
    if (process.env.TTS_TEST === 'yes') {
        const begin = Date.now();
        const wav = await speak('שלום, זוהי בדיקה של הקול בקו הטלפון.');
        console.log(wav ? `בדיקת הקול הצליחה תוך ${Date.now() - begin} אלפיות שנייה, אורך ${((wav.length - 44) / 16000).toFixed(1)} שניות` : 'בדיקת הקול נכשלה');
    }
});
