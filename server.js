import express from 'express';
import { YemotRouter } from 'yemot-router2';

const { GEMINI_API_KEY, LINE_SECRET, ALLOWED_PHONES = '' } = process.env;
// המודל הראשון הוא ברירת המחדל. הבאים בתור משמשים אם הוא עמוס או שהמכסה שלו נגמרה
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.8-flash')
    .split(',').map((m) => m.trim()).filter(Boolean);
const PORT = process.env.PORT || 3000;
const ANSWER_TIMEOUT_MS = Number(process.env.ANSWER_TIMEOUT_MS) || 20_000;
const MAX_HISTORY = 20;

// עם אסימון של ימות המשיח הקו מקליט את השאלה ו-Gemini מאזין לה, בלי זיהוי הדיבור של ימות
const YEMOT_TOKEN = (process.env.YEMOT_TOKEN || '').trim();
const YEMOT_API = process.env.YEMOT_BASE_URL || 'https://www.call2all.co.il/ym/api';

const digits = (s) => String(s).replace(/\D/g, '');
const allowed = new Set(ALLOWED_PHONES.split(',').map(digits).filter(Boolean));

const missing = [!LINE_SECRET && 'LINE_SECRET', !allowed.size && 'ALLOWED_PHONES'].filter(Boolean);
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

async function ask (history) {
    for (const model of MODELS) {
        try {
            return await askModel(model, history, ANSWER_TIMEOUT_MS / MODELS.length);
        } catch (error) {
            console.error(`שגיאה מ-${model}:`, error.message);
        }
    }
    return null;
}

const yemotUrl = (command, params) => `${YEMOT_API}/${command}?${new URLSearchParams({ token: YEMOT_TOKEN, ...params })}`;

async function downloadRecording (path) {
    for (let attempt = 1; ; attempt++) {
        const res = await fetch(yemotUrl('DownloadFile', { path: `ivr2:${path}` }), { signal: AbortSignal.timeout(8000) });
        const file = Buffer.from(await res.arrayBuffer());
        if (res.ok && file.subarray(0, 4).toString('latin1') === 'RIFF') return file;
        if (attempt === 3) throw new Error(`ההורדה נכשלה (${res.status}): ${file.subarray(0, 200).toString()}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

// מוחק רק קובץ שהקו הזה הקליט: השם חייב להיות ai ואחריו 13 ספרות
async function deleteRecording (path) {
    if (!/^(\/\w+)*\/ai\d{13}\.wav$/.test(path)) return;
    try {
        const res = await fetch(yemotUrl('FileAction', { action: 'delete', what: `ivr2:${path}` }), { signal: AbortSignal.timeout(8000) });
        const data = await res.json();
        if (data.responseStatus !== 'OK') console.error('מחיקת ההקלטה נכשלה:', data.message);
    } catch (error) {
        console.error('מחיקת ההקלטה נכשלה:', error.name);
    }
}

// מקליט שאלה ומחזיר אותה כקובץ wav, או null אם לא התקבלה הקלטה
async function recordQuestion (call, prompt) {
    const folder = `/${String(call.extension ?? '').replace(/^\/+|\/+$/g, '')}`;
    const name = `ai${Date.now()}`;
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
    if (!allowed.has(digits(call.phone))) {
        return call.id_list_message(toMessages('המספר שלך אינו מורשה בקו זה'));
    }

    if (!GEMINI_API_KEY) {
        return call.id_list_message(toMessages('הקו מחובר אבל עדיין חסר מפתח בשרת'));
    }

    let history = [];
    let empty = 0;
    let prompt = toMessages(YEMOT_TOKEN
        ? 'שלום. שאלו את שאלתכם אחרי הצליל ובסיום הקישו סולמית'
        : 'שלום. שאלו את שאלתכם אחרי הצליל. להתחלת שיחה חדשה הקישו אפס וסולמית');

    while (true) {
        let question = null;
        if (YEMOT_TOKEN) {
            try {
                const audio = await recordQuestion(call, prompt);
                if (audio) question = { role: 'user', audio };
            } catch (error) {
                // ניתוק או סיום שיחה חייבים להגיע לספרייה
                if (!/^ההורדה נכשלה|fetch failed|aborted/.test(error.message)) throw error;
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
        prompt = [...toMessages(reply.answer), ...toMessages(YEMOT_TOKEN ? 'אפשר להמשיך לשאול ובסיום להקיש סולמית' : 'אפשר להמשיך לשאול')];
    }
});

const app = express();
app.use(express.urlencoded({ extended: true }));
app.get('/health', (req, res) => res.send('ok'));
app.use(`/yemot/${encodeURIComponent(LINE_SECRET)}`, router.asExpressRouter);
app.listen(PORT, async () => {
    console.log(`השרת פועל בפורט ${PORT}, מודלים: ${MODELS.join(', ')}, קליטת דיבור: ${YEMOT_TOKEN ? 'הקלטה ו-Gemini' : 'ימות המשיח'}`);
    if (YEMOT_TOKEN) {
        const status = await fetch(yemotUrl('GetIVR2Dir', { path: 'ivr2:/' }), { signal: AbortSignal.timeout(8000) })
            .then((res) => res.json()).then((data) => data.responseStatus ?? 'לא ידוע', (error) => error.name);
        console.log(`בדיקת החיבור לימות המשיח: ${status}`);
    }
    if (!GEMINI_API_KEY) return;
    // בדיקה קצרה בהפעלה, כדי שתקלה במפתח תופיע ביומן עוד לפני השיחה הראשונה
    const start = Date.now();
    const answer = (await ask([{ role: 'user', text: 'בדיקת קו. אמור במשפט אחד קצר שהקו פועל' }]))?.answer;
    console.log(answer ? `בדיקת Gemini הצליחה תוך ${Date.now() - start} אלפיות שנייה: ${answer}` : 'בדיקת Gemini נכשלה');
});
