// שלוחות API שהעוזר בונה לפי תיאור. ההגדרות נשמרות ב-ext.ini של השלוחה, והשרת הזה מפעיל אותן
import { createHash } from 'node:crypto';
import { connected, folderOf, label, parse } from './admin.js';
import { mayBuildApi, requireApi } from './control.js';
import { writeJson } from './gemini.js';
import { appId, appLimit, appLink, appsReady, loadApp, saveApp, writeApp } from './apps.js';
import { clean } from './yemot.js';

const env = process.env;
const CODE = env.JOIN_CODE ? createHash('sha256').update(`flow:${env.JOIN_CODE}`).digest('hex').slice(0, 20) : '';
export const flowPath = CODE ? `/flow/${CODE}` : null;
const PIECE = 700;
const MAX_PIECES = 16;
const INFO = { time: 'get_time', weather: 'get_weather', zmanim: 'get_zmanim', bus: 'get_bus_arrivals' };

const STRING = { type: 'STRING' };
const SCHEMA = { type: 'OBJECT', properties: {
    possible: { type: 'BOOLEAN' }, reason: STRING, title: STRING, summary: STRING,
    steps: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
        id: STRING, say: STRING, key_name: STRING, keys_min: { type: 'INTEGER' }, keys_max: { type: 'INTEGER' },
        options: { type: 'ARRAY', items: { type: 'OBJECT', properties: { value: STRING, next: STRING }, required: ['value', 'next'] } },
        info: STRING, value: STRING, next: STRING
    }, required: ['id', 'say', 'key_name', 'keys_min', 'keys_max', 'options', 'info', 'value', 'next'] } }
}, required: ['possible', 'title', 'summary', 'steps'] };

const WRITER = `אתה מתכנן שלוחת טלפון אינטראקטיבית. המתקשר שומע טקסט ומקיש ספרות. החזר רשימת שלבים, והשיחה מתחילה בראשון.
בכל שלב ממלאים את כל השדות. שדה שאינו בשימוש: מחרוזת ריקה, 0 או רשימה ריקה.
- id: מזהה קצר באנגלית. say: הטקסט שמוקרא, בעברית נקייה וקצרה. אפשר לשלב מה שהוקש כך: {שם}.
- key_name, keys_min, keys_max: כשמחכים להקשה, שם באנגלית לערך ומספר הספרות. חובה בכל שלב שבו say מבקש להקיש.
- options: לאיזה שלב עוברים לפי הערך שהוקש. ערך שאינו ברשימה עובר ל-next.
- info: מידע חי שיוקרא אחרי say: time (שעה ותאריך), weather (value: שם עיר), zmanim (value: שם עיר), bus (value: מספר תחנה, אפשר {שם}), ai (value: ההוראה המלאה לבינה המלאכותית, אפשר {שם}). לא ממציאים מידע חי בתוך say.
- next: השלב הבא, או end לסיום וניתוק, או goto:/3 למעבר לשלוחה 3.
לכל אפשרות בתפריט יש שלב נפרד משלה, ואחריו בדרך כלל חוזרים לתפריט. כל next הוא id של שלב קיים, end או goto.
דוגמה: [{"id":"menu","say":"לשעה הקישו 1. לטיפ הקישו 2. לסיום הקישו 3","key_name":"choice","keys_min":1,"keys_max":1,"options":[{"value":"1","next":"clock"},{"value":"2","next":"tip"},{"value":"3","next":"end"}],"info":"","value":"","next":"menu"},{"id":"clock","say":"הנה השעה","key_name":"","keys_min":0,"keys_max":0,"options":[],"info":"time","value":"","next":"menu"},{"id":"tip","say":"הנה טיפ","key_name":"","keys_min":0,"keys_max":0,"options":[],"info":"ai","value":"תן טיפ קצר לסדר בבית","next":"menu"}]
עד 25 שלבים. הקהל שומר תורה ומצוות: תוכן נקי ומכובד, בלי פסיקת הלכה, ובלי בקשת סיסמאות או פרטי תשלום.
אם הבקשה דורשת דבר שאין כאן, כמו שמירת נתונים, תשלום, הקלטה או חיבור לאתר אחר, החזר possible=false והסבר ב-reason. summary: תיאור במשפט או שניים של מה שהשלוחה עושה.`;

// מיישר צורות כתיבה שונות של אותו יעד
const target = (value) => {
    const text = String(value ?? '').trim();
    if (!text || /^(end|hangup|סיום)$/i.test(text)) return 'end';
    const folder = /^(?:goto:?\s*)?\/?(\d+(?:\/\d+)*)$/i.exec(text);
    if (/^goto:?\s*\/?$/i.test(text)) return 'goto:/';
    return folder && /^(goto|\/)/i.test(text) ? `goto:/${folder[1]}` : text.slice(0, 60);
};

// end היא מילה שמורה. שלב שנקרא כך מקבל שם אחר, כדי שהפרידה שבו תישמע
const freeEnd = (steps) => !steps.some((step) => step.id === 'end') ? steps : steps.map((step) => {
    const move = (next) => next === 'end' && step.id !== 'end' ? 'goodbye' : next;
    return { ...step, id: step.id === 'end' ? 'goodbye' : step.id, next: move(step.next), options: (step.options ?? []).map((item) => ({ ...item, next: move(item.next) })) };
});

// מהמבנה המלא שהמודל כותב למבנה הקצר שנשמר
const compact = (plan) => ({ title: plan.title, steps: freeEnd(plan.steps ?? []).map((step) => ({
    id: step.id, say: step.say, next: step.next, info: step.info, value: step.value,
    ...(step.key_name || step.keys_max > 0 || step.options?.length ? { ask: { name: step.key_name || 'key', min: step.keys_min, max: step.keys_max } } : {}),
    ...(step.options?.length ? { options: step.options } : {})
})) });

export function checkFlow (flow) {
    const steps = (flow?.steps ?? []).slice(0, 25).map((step) => ({
        id: String(step.id ?? '').slice(0, 30), say: String(step.say ?? '').slice(0, 700),
        ...(step.ask?.name ? { ask: { name: String(step.ask.name).slice(0, 30), min: Math.min(20, Math.max(1, step.ask.min || 1)), max: Math.min(20, Math.max(step.ask.min || 1, step.ask.max || 1)) } } : {}),
        ...(step.options?.length ? { options: step.options.slice(0, 12).map((item) => ({ value: String(item.value).slice(0, 20), next: target(item.next) })) } : {}),
        ...(step.info && (INFO[step.info] || step.info === 'ai') ? { info: step.info, value: String(step.value ?? '').slice(0, 600) } : {}),
        next: target(step.next)
    }));
    const ids = new Set(steps.map((step) => step.id));
    if (!steps.length || ids.size !== steps.length || ids.has('')) throw new Error('מזהי השלבים חסרים או כפולים');
    for (const step of steps) {
        if (!step.say && !step.info) throw new Error(`לשלב ${step.id} אין say`);
        if (step.options && !step.ask) throw new Error(`לשלב ${step.id} יש options בלי ask`);
        if (!step.ask && /הקישו|הקש |להקיש|תקישו/.test(step.say)) throw new Error(`בשלב ${step.id} מבקשים הקשה, אבל key_name, keys_max או options חסרים`);
        for (const next of [step.next, ...(step.options ?? []).map((item) => item.next)]) {
            if (next !== 'end' && !ids.has(next) && !/^goto:\/(\d+(\/\d+)*)?$/.test(next)) throw new Error(`בשלב ${step.id} היעד ${next} אינו קיים`);
        }
    }
    // שלב שאי אפשר להגיע אליו מעיד על תכנון שבור
    const seen = new Set();
    const visit = (id) => {
        const step = steps.find((item) => item.id === id);
        if (!step || seen.has(id)) return;
        seen.add(id);
        visit(step.next);
        for (const item of step.options ?? []) visit(item.next);
    };
    visit(steps[0].id);
    const lost = steps.filter((step) => !seen.has(step.id)).map((step) => step.id);
    if (lost.length) throw new Error(`אי אפשר להגיע לשלבים ${lost.join(', ')}. שלב התפריט הראשון חייב לכלול ask ו-options, ומידע חי נכתב באותו שלב עם ה-say`);
    return { title: String(flow.title ?? '').slice(0, 60), steps };
}

export function flowSettings (flow, server) {
    const text = Buffer.from(JSON.stringify(flow)).toString('base64url');
    const pieces = text.match(new RegExp(`.{1,${PIECE}}`, 'g'));
    if (pieces.length > MAX_PIECES) throw new Error('השלוחה גדולה מדי. אפשר לפצל אותה לכמה שלוחות');
    return {
        type: 'api', title: flow.title || 'שלוחת API', api_link: `${server}${flowPath}`, api_url_post: 'yes', api_say_tts: 'no',
        ...Object.fromEntries(pieces.map((piece, i) => [`api_add_${i}`, `f${i}=${piece}`]))
    };
}

export function readFlow (values) {
    let text = '';
    for (let i = 0; i < MAX_PIECES && values[`f${i}`]; i++) text += values[`f${i}`];
    return checkFlow(JSON.parse(Buffer.from(text, 'base64url').toString()));
}

export async function design (description) {
    let request = description;
    for (let attempt = 0; attempt < 3; attempt++) {
        const plan = await writeJson(WRITER, request, SCHEMA, 60_000, true);
        if (!plan.possible) return plan;
        try { return { ...plan, flow: checkFlow(compact(plan)) }; } catch (error) {
            console.error('[שלוחת API] תכנון לא תקין:', clean(error.message));
            request = `${description}\n\nהניסיון הקודם נפסל: ${error.message}. תקן והחזר את כל השלבים.\n${JSON.stringify(plan.steps).slice(0, 5000)}`;
        }
    }
    throw new Error('תכנון השלוחה לא הצליח. אפשר לנסות שוב בתיאור פשוט יותר');
}

async function prepare ({ extension, description, improve_existing: improve }, context) {
    requireApi(context);
    const client = connected(context);
    if (!env.RENDER_EXTERNAL_URL || (!flowPath && !appsReady())) throw new Error('שלוחות API אינן מופעלות בשרת');
    const folder = folderOf(extension);
    if (!folder) throw new Error('צריך לבחור שלוחה פנימית, ולא את השלוחה הראשית');
    const wish = clean(String(description ?? '').trim());
    if (!wish) throw new Error('חסר תיאור של מה שהשלוחה צריכה לעשות');
    if (appsReady()) appLimit(context.caller);
    context.live?.busy?.(6 * 60_000);
    const planning = plan(client, folder, String(description).slice(0, 4000), context, improve === true || improve === 'true').finally(() => context.live?.busy?.(0));
    const waited = await Promise.race([planning.then((result) => ({ result }), (error) => ({ error })), new Promise((resolve) => setTimeout(resolve, 9000, null))]);
    if (waited?.error) throw waited.error;
    if (waited) return waited.result;
    // לוקח זמן: ממשיכים לדבר, והתוצאה תימסר כשתהיה מוכנה
    const tell = (text) => context.live?.say(`[הודעת מערכת, ואינה אישור של המתקשר: ${text}]`);
    planning.then((result) => tell(`הקוד של שלוחת ה-API נכתב ונבדק. ${JSON.stringify(result)}`), (error) => tell(`כתיבת השלוחה נכשלה: ${clean(error.message)}. הצע לנסות שוב`));
    return { planning: true, next: 'אמור שאתה כותב עכשיו את הקוד ובודק אותו, שזה לוקח דקה או שתיים, ושאפשר להמשיך לדבר בינתיים. אל תשאל אם לשמור עד שתגיע הודעה' };
}

async function plan (client, folder, description, context, improve) {
    const current = await client.read(`ivr2:${folder}/ext.ini`);
    const before = parse(current);
    const old = improve ? appId(before.api_link) : null;
    if (improve && !old) throw new Error(`ב${label(folder)} אין שלוחה שהעוזר כתב לה קוד. אפשר ליצור חדשה`);
    const previous = old ? await loadApp(old) : null;
    if (old && !previous) throw new Error('הקוד הקודם של השלוחה לא נמצא. אפשר ליצור אותה מחדש');
    let wanted;
    let summary;
    let ready;
    try {
        if (!appsReady()) throw new Error('שמירת קוד אינה מופעלת');
        const app = await writeApp(description, previous);
        if (!app.possible) return { possible: false, reason: String(app.reason ?? '').slice(0, 300), next: 'הסבר למתקשר בקצרה מה אי אפשר והצע חלופה' };
        summary = app.summary;
        // הקוד נשמר רק אחרי אישור, ואז נקבעת הכתובת
        ready = async () => ({ api_link: appLink(await saveApp({ ...app, data: previous?.data }, context.caller)) });
        wanted = { type: 'api', title: clean(app.title).replace(/[\r\n=]/g, ' ').slice(0, 60) || 'שלוחת API', api_url_post: 'yes', api_say_tts: 'no' };
    } catch (error) {
        if (previous || !flowPath) throw error;
        console.error('[שלוחת API] עוברים לתכנון בשלבים:', clean(error.message));
        const steps = await design(description);
        if (!steps.possible) return { possible: false, reason: String(steps.reason ?? '').slice(0, 300), next: 'הסבר למתקשר בקצרה והצע חלופה' };
        summary = steps.summary;
        wanted = flowSettings(steps.flow, env.RENDER_EXTERNAL_URL);
    }
    context.pending = { folder, wanted, ready, current, replace: Boolean(current?.trim()), body: '', turn: context.turn };
    const change = previous ? 'הקוד שלה יעודכן, הנתונים שנשמרו בה יישארו, ויישמר גיבוי' : 'ההגדרות שלה יוחלפו, ויישמר גיבוי';
    return {
        saved: false, extension: label(folder), summary: String(summary).slice(0, 700),
        ...(before.type ? { must_say_first: `${label(folder)} כבר תפוסה${before.title ? ` בשם ${before.title}` : ''}. ${change}.` } : {}),
        next: 'עוד לא נשמר. אמור את must_say_first אם יש, ספר מה השלוחה תעשה ושאל אם לשמור או לשנות משהו. אחרי שיענה כן, הפעל yemot_save_extension. אם ביקש שינוי לפני השמירה, הפעל שוב את הכלי עם התיאור המלא כולל השינוי'
    };
}

// מפעיל שלוחה כזו בשיחה רגילה בימות
export function flowHandler ({ toMessages, runTool, answer }) {
    return async (call) => {
        let flow;
        try { flow = readFlow(call.values); } catch { return call.id_list_message(toMessages('ההגדרות של השלוחה אינן תקינות')); }
        const data = {};
        const fill = (text) => text.replace(/\{([^{}]{1,40})\}/g, (_, name) => data[name.trim()] ?? '');
        let step = flow.steps[0];
        for (let count = 0; step && count < 60; count++) {
            let text = fill(step.say);
            // מידע שתלוי במה שמוקש עכשיו נקרא אחרי ההקשה
            const later = step.info && step.ask && step.value.includes(`{${step.ask.name}}`);
            if (step.info && !later) text += ` . ${await information(step, fill(step.value), { runTool, answer })}`;
            const prompt = toMessages(text);
            let next = step.next;
            if (step.ask) {
                const value = await call.read(prompt, 'tap', { max_digits: step.ask.max, min_digits: step.ask.min, sec_wait: 8, typing_playback_mode: 'No', block_asterisk_key: true });
                data[step.ask.name] = String(value ?? '');
                next = step.options?.find((item) => item.value === data[step.ask.name])?.next ?? next;
                if (later) await call.id_list_message(toMessages(await information(step, fill(step.value), { runTool, answer })), { prependToNextAction: true });
            } else if (prompt.length) await call.id_list_message(prompt, { prependToNextAction: true });
            if (next === 'end') break;
            if (next.startsWith('goto:')) return call.go_to_folder(next.slice(5));
            step = flow.steps.find((item) => item.id === next);
        }
        return call.hangup();
    };
}

const sentence = {
    time: (r) => `השעה ${r.time}. ${r.weekday}, ${r.hebrew_date}`,
    weather: (r) => `עכשיו ${r.now.temperature} מעלות, ${r.now.sky}. היום בין ${r.days[0].min} ל ${r.days[0].max} מעלות`,
    zmanim: (r) => Object.entries(r.times).map(([name, time]) => `${name} ${time}`).join('. '),
    bus: (r) => r.departures.length ? r.departures.map((item) => `קו ${item.line} בשעה ${item.time}`).join('. ') : 'לא נמצאו נסיעות קרובות',
    shabbat: (r) => r.items.map((item) => `${item.what}${item.time ? ` בשעה ${item.time}` : ''}`).join('. '),
    currency: (r) => `השער היציג הוא ${r.result} שקלים`,
    source: (r) => `${r.source}. ${r.text}`
};
const TOOLS = { ...INFO, shabbat: 'get_shabbat_times', currency: 'convert_currency', source: 'read_source' };
const argsFor = { weather: (v) => ({ city: v }), zmanim: (v) => ({ city: v }), shabbat: (v) => ({ city: v }), bus: (v) => ({ stop_code: v }), currency: (v) => ({ from: v, amount: 1 }), source: (v) => ({ reference: v }), time: () => ({}) };

// מידע חי כמשפט מוכן להקראה
export async function liveInfo (name, value, { runTool }) {
    if (!Object.hasOwn(sentence, name)) return 'המידע אינו זמין כרגע';
    try {
        const { result, error } = await runTool(TOOLS[name], argsFor[name](value), {});
        return error || sentence[name](result);
    } catch { return 'המידע אינו זמין כרגע'; }
}
async function information (step, value, { runTool, answer }) {
    try { return step.info === 'ai' ? await answer(value) : await liveInfo(step.info, value, { runTool }); } catch { return 'המידע אינו זמין כרגע'; }
}

export const flowHandlers = { yemot_prepare_api_extension: prepare };
export const flowDeclarations = (fn, param, context) => !mayBuildApi(context) ? [] : [fn('yemot_prepare_api_extension', 'כותב קוד לשלוחת API חדשה לפי תיאור, בודק אותו ומכין לשמירה: תפריטים, הקשות, חישובים, שמירת נתונים, סקרים, הרשמה, משחקים, מידע חי, בינה מלאכותית וחיבור לשרת או API של המתקשר. גם משפר שלוחה כזו שכבר קיימת. דורש כניסה קודמת. אינו שומר', {
    extension: param('מספר השלוחה'), description: param('תיאור מלא ומדויק של מה שהשלוחה עושה: מה נאמר, מה מקישים, מה קורה בכל בחירה, מה נשמר, וכל טקסט, מספר או כתובת שהמתקשר מסר. בשיפור: מה לשנות'),
    improve_existing: param('true כשמבקשים לשנות או לתקן שלוחה קיימת שהעוזר כתב', 'BOOLEAN')
}, ['extension', 'description'])];
export const flowGuide = (context) => !mayBuildApi(context) ? 'יצירה, שינוי או חיבור של שלוחות API פתוחים רק למנהלי הקו, כי הקוד רץ בשרת של הקו. אם מתקשר מבקש זאת, הסבר את הסיבה, והצע שלוחה מסוג אחר או להשאיר הודעה למנהל.' : `אתה יכול לכתוב קוד לשלוחות API, והוא רץ בשרת של הקו בלי עלות. כשהמתקשר מבקש שלוחת API, שלוחה חכמה או משהו שאין לו סוג מוכן: היכנס למערכת עם yemot_login, ברר בשתיים או שלוש שאלות מה השלוחה צריכה לעשות, והפעל yemot_prepare_api_extension. השמירה ב-yemot_save_extension.
דוגמאות להציע: סקר או הצבעה עם תוצאות, הרשמה לאירוע לפי מספר טלפון, מונה או רשימת תורנים, חידון עם ניקוד, מחשבון, לוח הודעות שמנהל מעדכן בהקשות, קו מידע, תרגול חשבון לילדים, עוזר חכם בנושא מסוים, רישום שמות והודעות בדיבור, ובדיקת מידע משרת של המתקשר.
חיבור לשרת קיים של המתקשר: אם השרת שלו כבר מדבר בשפה של ימות, הגדר שלוחה מסוג api עם api_link והכתובת. אם יש לו רק כתובת שמחזירה מידע, כתוב שלוחה שפונה אליה, ומסור את הכתובת המלאה בתיאור. כתובת מבקשים לומר לאט, חוזרים עליה ומאשרים.`;
