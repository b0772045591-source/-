import express from 'express';
import { YemotRouter } from 'yemot-router2';

const { GEMINI_API_KEY, LINE_SECRET, ALLOWED_PHONES = '' } = process.env;
// המודל הראשון הוא ברירת המחדל. הבאים בתור משמשים אם הוא עמוס או שהמכסה שלו נגמרה
const MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.8-flash')
    .split(',').map((m) => m.trim()).filter(Boolean);
const PORT = process.env.PORT || 3000;
const ANSWER_TIMEOUT_MS = Number(process.env.ANSWER_TIMEOUT_MS) || 20_000;
const MAX_HISTORY = 20;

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

async function askModel (model, history, timeoutMs) {
    const res = await fetch(`${API}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM }] },
            contents: history.map(({ role, text }) => ({ role, parts: [{ text }] })),
            generationConfig: { maxOutputTokens: 2000 }
        }),
        signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${res.status} ${data.error?.message ?? ''}`);
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const answer = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(' ').trim();
    if (!answer) throw new Error(`תשובה ריקה (${data.candidates?.[0]?.finishReason ?? data.promptFeedback?.blockReason ?? 'ללא סיבה'})`);
    return answer;
}

async function ask (history) {
    for (const model of MODELS) {
        try {
            return await askModel(model, history, ANSWER_TIMEOUT_MS / MODELS.length);
        } catch (error) {
            console.error(`שגיאה מ-${model}:`, error.message);
        }
    }
    return '';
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
    let prompt = toMessages('שלום. שאלו את שאלתכם אחרי הצליל. להתחלת שיחה חדשה הקישו אפס וסולמית');
    let empty = 0;

    while (true) {
        const said = String(await call.read(prompt, 'stt') ?? '').trim();

        if (!said || said === 'None') {
            if (++empty >= 3) return call.hangup();
            prompt = toMessages('לא שמעתי. נסו שוב');
            continue;
        }
        empty = 0;

        if (said === '0') {
            history = [];
            prompt = toMessages('התחלנו שיחה חדשה. מה השאלה');
            continue;
        }

        const next = [...history, { role: 'user', text: said }];
        const answer = await ask(next);
        if (!answer) {
            prompt = toMessages('לא הצלחתי לענות. נסו לשאול שוב');
            continue;
        }
        history = [...next, { role: 'model', text: answer }].slice(-MAX_HISTORY);
        prompt = [...toMessages(answer), ...toMessages('אפשר להמשיך לשאול')];
    }
});

const app = express();
app.use(express.urlencoded({ extended: true }));
app.get('/health', (req, res) => res.send('ok'));
app.use(`/yemot/${encodeURIComponent(LINE_SECRET)}`, router.asExpressRouter);
app.listen(PORT, async () => {
    console.log(`השרת פועל בפורט ${PORT}, מודלים: ${MODELS.join(', ')}`);
    if (!GEMINI_API_KEY) return;
    // בדיקה קצרה בהפעלה, כדי שתקלה במפתח תופיע ביומן עוד לפני השיחה הראשונה
    const start = Date.now();
    const answer = await ask([{ role: 'user', text: 'בדיקת קו. אמור במשפט אחד קצר שהקו פועל' }]);
    console.log(answer ? `בדיקת Gemini הצליחה תוך ${Date.now() - start} אלפיות שנייה: ${answer}` : 'בדיקת Gemini נכשלה');
});
