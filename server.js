import express from 'express';
import Anthropic from '@anthropic-ai/sdk';
import { YemotRouter } from 'yemot-router2';

const { ANTHROPIC_API_KEY, LINE_SECRET, ALLOWED_PHONES = '' } = process.env;
const MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const PORT = process.env.PORT || 3000;
const ANSWER_TIMEOUT_MS = Number(process.env.ANSWER_TIMEOUT_MS) || 20_000;
const MAX_HISTORY = 20;

const digits = (s) => String(s).replace(/\D/g, '');
const allowed = new Set(ALLOWED_PHONES.split(',').map(digits).filter(Boolean));

if (!ANTHROPIC_API_KEY || !LINE_SECRET || !allowed.size) {
    console.error('חסרים משתני סביבה: ANTHROPIC_API_KEY, LINE_SECRET, ALLOWED_PHONES');
    process.exit(1);
}

// אפשר לשנות כאן את אופי התשובות
const SYSTEM = `אתה Claude, עוזר קולי בשיחת טלפון בעברית. השאלות מגיעות מזיהוי דיבור וייתכנו בהן שגיאות.
ענה בקצרה, עד ארבעה משפטים, במשפטים קצרים ופשוטים שנוח לשמוע.
בלי רשימות, סימני עיצוב, קישורים, אימוג'י או ראשי תיבות.
המאזינים שומרי תורה ומצוות. דבר בשפה נקייה ומכובדת, אל תפסוק הלכה והפנה לרב מוסמך.
אין לך גישה לאינטרנט או לשעון. אם אינך יודע, אמור זאת ואל תמציא.`;

const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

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

async function ask (history) {
    const res = await client.messages.create(
        { model: MODEL, max_tokens: 1500, system: SYSTEM, messages: history },
        { signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS), maxRetries: 1 }
    );
    return res.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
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

        const next = [...history, { role: 'user', content: said }];
        let answer = '';
        try {
            answer = await ask(next);
        } catch (error) {
            console.error('שגיאה מ-Claude:', error.status ?? '', error.message);
        }
        if (!answer) {
            prompt = toMessages('לא הצלחתי לענות. נסו לשאול שוב');
            continue;
        }
        history = [...next, { role: 'assistant', content: answer }].slice(-MAX_HISTORY);
        prompt = [...toMessages(answer), ...toMessages('אפשר להמשיך לשאול')];
    }
});

const app = express();
app.use(express.urlencoded({ extended: true }));
app.get('/health', (req, res) => res.send('ok'));
app.use(`/yemot/${encodeURIComponent(LINE_SECRET)}`, router.asExpressRouter);
app.listen(PORT, () => console.log(`השרת פועל בפורט ${PORT}, מודל ${MODEL}`));
