// שלוחות API שהבינה המלאכותית כותבת להן קוד. הקוד נשמר בקובץ בשלוחת השיחה החיה, ורץ בשרת בסביבה סגורה (sandbox.js)
import { createHash, randomBytes } from 'node:crypto';
import { Finish, fetchPublic, run } from './sandbox.js';
import { writeJson } from './gemini.js';
import { YemotClient, clean } from './yemot.js';

const env = process.env;
const LIVE_EXT = (env.LIVE_EXT || '').trim();
const own = env.YEMOT_TOKEN && LIVE_EXT ? new YemotClient(env.YEMOT_TOKEN.trim()) : null;
export const appsReady = () => Boolean(own && env.RENDER_EXTERNAL_URL);
const MAX_CODE = 16_000;
const MAX_DATA = 100_000;
const AI_PER_CALL = 15;
const AI_PER_DAY = Number(env.APP_AI_DAILY) || 150;
const day = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

const DOCS = `הקוד הוא JavaScript רגיל, בלי import, require, fetch, setTimeout או export. חובה להגדיר async function main(call). לכל שיחה main רצה מההתחלה. כשהיא מסתיימת השיחה מתנתקת.
כל הפעולות אסינכרוניות, וחובה await לפני כל אחת:
- await call.say(text): מקריא טקסט.
- await call.ask(text, { min, max, seconds }): מקריא טקסט ומחזיר מחרוזת של הספרות שהוקשו, או '' אם לא הוקש כלום. min ו-max הם מספר הספרות, ברירת מחדל 1. מתקבלות רק ספרות.
- await call.listen(text): מקריא טקסט, מקליט דיבור ומחזיר תמלול בעברית, או ''. המערכת מוסיפה לבד 'דברו אחרי הצליל ובסיום הקישו סולמית'. התמלול עלול לטעות, לכן הקרא אותו ובקש אישור. עובד רק במערכת של בעל הקו, ובמערכת אחרת זורק שגיאה, לכן עטוף ב-try/catch והסבר למתקשר. להשתמש רק אם צריך מלל, כמו שם או הודעה.
- await call.goTo('/3'): עובר לשלוחה אחרת ומסיים. await call.hangup(): מנתק. call.phone: מספר הטלפון של המתקשר, מחרוזת שעשויה להיות ריקה.
- await info.now(): אובייקט { hour, minute, weekday (1 ראשון עד 7 שבת), date: 'YYYY-MM-DD' } לפי שעון ישראל. לא להשתמש ב-Date בשביל השעה.
- await info.time(), info.weather('חיפה'), info.zmanim('חיפה'), info.shabbat('חיפה'), info.bus('20269'), info.currency('USD'), info.source('Psalms 20'): מחזירות משפט מוכן להקראה בעברית.
- await ai(prompt): שואל בינה מלאכותית ומחזיר טקסט קצר בעברית. await search(query): חיפוש באינטרנט, מחזיר טקסט של התוצאות, ואפשר למסור אותו ל-ai לסיכום.
- await http.get(url), await http.post(url, body): פנייה לשרת או ל-API ציבורי ב-https. מחזירות { status, json, text }. json הוא null אם התשובה אינה JSON. להשתמש רק בכתובת שהמבקש מסר, או ב-API ציבורי ידוע שאינו דורש מפתח.
- שמירה קבועה, משותפת לכל המתקשרים: await store.get(key) מחזיר ערך או null. await store.set(key, value) שומר כל ערך JSON. await store.add(key, number) מוסיף למונה ומחזיר את החדש. await store.push(key, item) מוסיף לסוף מערך ומחזיר את האורך. לנתון של אדם מסוים כלול את call.phone במפתח.`;

const WRITER = `אתה מתכנת מומחה של שלוחות טלפון. כתוב קוד מלא, עובד ונוח לשימוש, לשלוחה שהמבקש מתאר.
${DOCS}
כללים:
- טקסט להקראה: עברית נקייה, קצרה וברורה, בלי אימוג'י, סימני עיצוב או קישורים. בתפריט אומרים קודם מה האפשרות ואז את המקש: "לשעה הקישו 1".
- להקשה לא תקינה: הודעה קצרה וחזרה. תפריט הוא לולאה, עם אפשרות לסיום או לחזרה.
- לפני שמירת נתון שהוקש, הקרא אותו ובקש אישור. עטוף פניות לרשת ב-try/catch עם הודעה למתקשר.
- סיסמה למנהל שמוגדרת בשלוחה: רק מה שהמבקש מסר במפורש. אם ביקש ניהול ולא מסר קוד, בכניסה הראשונה בקש לקבוע קוד ושמור אותו ב-store.
- מידע אמיתי בלבד: אל תכתוב בקוד שעות, מחירים, טלפונים או עובדות שהמבקש לא מסר. ציטוטים ומקורות תורניים רק דרך info.source.
- הקהל שומר תורה ומצוות: תוכן מכובד, בלי פסיקת הלכה, בלי בידור חילוני. אל תבקש סיסמאות של שירותים אחרים, מספר זהות או פרטי תשלום. אל תבנה דבר שמטרתו הטעיה, התחזות, הטרדה או איסוף פרטים בלי ידיעת המתקשר.
- כל מתקשר משנה או מבטל רק מה שהוא עצמו שמר. אם call.phone ריק ונדרש זיהוי, הסבר שצריך להתקשר ממספר גלוי.
- קוד קריא עם שורות חדשות, עד 250 שורות. בלי הערות ארוכות.
החזר possible, reason, title (שם קצר בעברית), summary (שניים או שלושה משפטים פשוטים בעברית: מה המתקשר שומע ומה כל מקש עושה), code.
אם הבקשה דורשת דבר שאי אפשר, כמו תשלום, חיוג לאנשים, שליחת הודעות או השמעת הקלטות, החזר possible=false והסבר קצר ב-reason. אם רק חלק אינו אפשרי, בנה את השאר וציין זאת ב-summary.`;
const STRING = { type: 'STRING' };
const SCHEMA = { type: 'OBJECT', properties: { possible: { type: 'BOOLEAN' }, reason: STRING, title: STRING, summary: STRING, code: STRING }, required: ['possible', 'title', 'summary', 'code'] };

/* ---------- כתיבה ובדיקה ---------- */

const keysFor = (first, seed) => {
    let count = 0;
    let state = seed;
    return (min, max) => {
        const next = () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state >> 8; };
        const size = max > 1 ? Math.min(max, Math.max(min, max > 6 ? 9 : max)) : 1;
        if (count++ === 0 && size === 1) return first;
        return Array.from({ length: size }, (_, i) => i ? next() % 10 : 1 + next() % 5).join('');
    };
};

export function clock (date = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(date).map((part) => [part.type, part.value]));
    return { hour: Number(parts.hour), minute: Number(parts.minute), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday) + 1, date: `${parts.year}-${parts.month}-${parts.day}` };
}

const badText = (text) => /undefined|\[object|\bNaN\b|\bnull\b/.test(text) ? `בטקסט "${text.slice(0, 80)}" מופיע ערך חסר` : !/[א-ת\d]/.test(text) ? `הטקסט להקראה "${text.slice(0, 40)}" ריק או בלי אותיות בעברית. לפני כל הקראה בדוק שיש בו תוכן` : null;

// פעולות על הנתונים, משותפות לבדיקה ולשיחה אמיתית
function dataAction (data, name, [key, value]) {
    const id = String(key).slice(0, 120);
    if (name === 'get') return Object.hasOwn(data, id) ? data[id] : null;
    if (id === '__proto__') throw new Error('שם מפתח לא תקין');
    let next = value;
    if (name === 'add') next = (Number(data[id]) || 0) + (Number(value) || 0);
    if (name === 'push') next = [...(Array.isArray(data[id]) ? data[id] : []), value];
    if (JSON.stringify(next ?? null).length > 40_000) throw new Error('הנתון גדול מדי');
    if (next === null || next === undefined) delete data[id]; else data[id] = next;
    return name === 'push' ? next.length : next;
}

// מריץ את הקוד בשיחות מדומות עם הקשות שונות, כדי למצוא תקלות לפני השמירה
export async function rehearse (code, { get = fetchPublic } = {}) {
    if (code.length > MAX_CODE) throw new Error('הקוד ארוך מדי');
    const cache = new Map();
    const failed = new Set();
    let asked = 0;
    let spoken = 0;
    const data = {};
    for (const [index, first] of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '1', '2', ''].entries()) {
        const keys = keysFor(first, 77 + index * 991);
        const trail = [];
        let turns = 0;
        let streak = 0;
        const check = (text) => { const bad = badText(text); if (bad) throw Object.assign(new Error(bad), { fatal: true }); trail.push(`נאמר: ${text.slice(0, 60)}`); spoken++; };
        const host = async (name, args) => {
            if (name === 'say') { check(args[0]); if (++streak > 25) throw Object.assign(new Error('יותר מ-25 הקראות ברצף בלי לחכות להקשה'), { fatal: true }); return null; }
            if (name === 'ask') {
                check(args[0]);
                streak = 0;
                asked++;
                if (++turns > 14) throw new Finish({ type: 'hangup' });
                const { min, max } = limits(args[1]);
                const value = first === '' ? '' : keys(min, max);
                trail.push(`הוקש: ${value}`);
                return value;
            }
            if (name === 'listen') { check(args[0]); streak = 0; asked++; if (++turns > 14) throw new Finish({ type: 'hangup' }); return first === '' ? '' : 'משה כהן'; }
            if (name === 'goTo') { if (!/^\/?(\d+(\/\d+)*)?$/.test(args[0])) throw Object.assign(new Error(`היעד ${args[0]} אינו שלוחה`), { fatal: true }); throw new Finish({ type: 'goTo' }); }
            if (name === 'hangup') throw new Finish({ type: 'hangup' });
            if (name === 'now') return clock();
            if (['get', 'set', 'add', 'push'].includes(name)) return dataAction(data, name, structuredClone(args));
            if (name === 'ai') return 'תשובה לדוגמה מהבינה המלאכותית';
            if (name === 'search') return 'תוצאה לדוגמה מהחיפוש';
            if (name === 'http') {
                if (args[0] !== 'GET') return { status: 200, json: { ok: true }, text: '' };
                if (!cache.has(args[1])) {
                    if (cache.size >= 6) throw new Error('האתר אינו זמין');
                    cache.set(args[1], get('GET', args[1]).then((reply) => { if (reply.status >= 400) failed.add(`${args[1]} החזיר ${reply.status}`); return reply; }, (error) => { failed.add(`${args[1]}: ${error.message}`); throw error; }));
                }
                return cache.get(args[1]);
            }
            return 'מידע לדוגמה, 21 מעלות, בשעה 16:45';
        };
        try { await run(code, { phone: '0500000000', host, cpuMs: 800 }); } catch (error) { throw new Error(`${error.message}. מה שקרה לפני התקלה: ${trail.slice(-6).join(' | ') || 'כלום'}`); }
    }
    if (!spoken) throw new Error('השלוחה לא אומרת כלום');
    if (cache.size && failed.size === cache.size) throw new Error(`הכתובות לא עבדו: ${[...failed].join('; ').slice(0, 400)}. השתמש ב-API אחר או בפעולות המובנות`);
    return { asked, spoken };
}

// עין שנייה: מחפשת טעויות בהיגיון שהרצה מדומה לא תופסת. אם התיקון עצמו לא תקין, נשארים עם הקוד המקורי
const REVIEWER = `אתה בודק קוד קפדן של שלוחות טלפון. קיבלת בקשה וקוד. חפש טעויות אמיתיות בלבד: משהו שהמבקש ביקש ולא נעשה, מתקשר שיכול לשנות או למחוק נתונים של אחרים, מונה שלא מתאים לנתונים, הרשמה כפולה, קוד מנהל שנחשף בהקראה, מספר חסוי (call.phone ריק) שמזוהה כמתקשר אחר, הקראה בעברית שגויה או חסרה, ותפריט שלא אומר מה כל מקש עושה.
${DOCS}
אם הכול תקין החזר ok=true ו-code ריק. אחרת ok=false, ב-problems רשימה קצרה, וב-code הקוד המלא המתוקן, בלי לשנות דבר אחר.`;
async function review (description, app, options) {
    try {
        const reply = await writeJson(REVIEWER, `הבקשה:\n${description}\n\nהקוד:\n${app.code}`, { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' }, problems: STRING, code: STRING }, required: ['ok', 'problems', 'code'] }, 45_000, true);
        const code = String(reply.code ?? '').replace(/^\s*```\w*\n?|```\s*$/g, '').trim();
        if (reply.ok || !code) return;
        await rehearse(code, options);
        app.code = code;
        console.log('[קוד] הסקירה תיקנה:', clean(reply.problems).slice(0, 200));
    } catch (error) { console.log('[קוד] הסקירה דולגה:', clean(error.message).slice(0, 120)); }
}

export async function writeApp (description, previous, options) {
    const base = previous ? `זה הקוד הנוכחי של השלוחה "${previous.title}":\n${previous.code}\n\nשנה אותו לפי הבקשה, ושמור על כל השאר ועל שמות המפתחות ב-store:\n${description}` : description;
    let request = base;
    for (let attempt = 1; attempt <= 4; attempt++) {
        const app = await writeJson(WRITER, request, SCHEMA, 90_000, true);
        if (!app.possible) return app;
        app.code = String(app.code ?? '').replace(/^\s*```\w*\n?|```\s*$/g, '').trim();
        try {
            const { asked, spoken } = await rehearse(app.code, options);
            await review(base, app, options);
            console.log(`[קוד] נכתבה שלוחה: ${app.code.split('\n').length} שורות, ניסיון ${attempt}, בבדיקה ${spoken} הקראות ו-${asked} הקשות`);
            return app;
        } catch (error) {
            console.error(`[קוד] ניסיון ${attempt} נפסל:`, clean(error.message).slice(0, 160));
            request = `${base}\n\nקוד קודם נבדק ונפסל. התקלה: ${error.message.slice(0, 900)}\nתקן את הסיבה והחזר את הקוד המלא. הקוד שנפסל:\n${app.code.slice(0, MAX_CODE)}`;
        }
    }
    throw new Error('כתיבת הקוד לא הצליחה. אפשר לנסות שוב בתיאור פשוט יותר');
}

/* ---------- שמירה ---------- */

const fileOf = (kind, id) => `ivr2:/${LIVE_EXT}/${kind}_${id}.ini`;
const cache = new Map();
let made = { day: '', total: 0, callers: new Map() };

export const appLink = (id) => `${env.RENDER_EXTERNAL_URL}/app/${id}`;
export const appId = (link) => env.RENDER_EXTERNAL_URL && String(link ?? '').startsWith(`${env.RENDER_EXTERNAL_URL}/app/`) ? /\/app\/([0-9a-f]{24})$/.exec(link)?.[1] ?? null : null;

export async function loadApp (id) {
    if (!own || !/^[0-9a-f]{24}$/.test(id)) return null;
    const known = cache.get(id);
    if (known && Date.now() - known.time < 10 * 60_000) return known.app;
    const text = await own.read(fileOf('app', id));
    if (!text?.trim()) return null;
    const at = text.indexOf('\n');
    const app = { ...JSON.parse(text.slice(0, at).replace(/^\s*\/\/\s*/, '')), code: text.slice(at + 1).trim() };
    if (cache.size > 200) cache.clear();
    cache.set(id, { app, time: Date.now() });
    return app;
}

export function appLimit (caller) {
    if (made.day !== day()) made = { day: day(), total: 0, callers: new Map() };
    if (made.total >= 40 || (made.callers.get(caller) ?? 0) >= 12) throw new Error('הגענו למספר השלוחות היומי. אפשר להמשיך מחר');
}

export async function saveApp (app, caller) {
    appLimit(caller);
    const id = randomBytes(12).toString('hex');
    const { title, summary, code } = app;
    const contents = `// ${JSON.stringify({ title: clean(title).slice(0, 60), summary: clean(summary), made: day(), data: app.data ?? id })}\n${code}`;
    await own.command('UploadTextFile', { what: fileOf('app', id), contents });
    // בודק שימות שמרה את הקוד בלי שינוי
    const back = await own.read(fileOf('app', id));
    if (back?.replace(/\r/g, '').trim() !== contents.replace(/\r/g, '').trim()) throw new Error('הקוד לא נשמר כראוי');
    made.total++;
    made.callers.set(caller, (made.callers.get(caller) ?? 0) + 1);
    return id;
}

// הנתונים נשמרים בזיכרון ונכתבים לימות אחרי כל שינוי, כתיבה אחת בכל פעם
const stores = new Map();
async function storeOf (id) {
    let store = stores.get(id);
    if (!store) {
        store = { ready: own.read(fileOf('appdata', id)).then((text) => { try { return JSON.parse(text || '{}'); } catch { return {}; } }), writing: null, dirty: false };
        stores.set(id, store);
        store.ready.catch(() => stores.delete(id));
    }
    store.used = Date.now();
    store.data = await store.ready;
    return store;
}
function persist (id, store) {
    store.dirty = true;
    store.writing ??= (async () => {
        try {
            for (let tries = 0; store.dirty && tries < 4;) {
                await new Promise((resolve) => setTimeout(resolve, tries ? 3000 : 150));
                store.dirty = false;
                try { await own.command('UploadTextFile', { what: fileOf('appdata', id), contents: JSON.stringify(store.data) }); tries = 0; } catch (error) { store.dirty = true; tries++; console.error('[קוד] שמירת הנתונים נכשלה:', clean(error.message)); }
            }
        } finally { store.writing = null; }
    })();
    return store.writing;
}
setInterval(() => { for (const [id, store] of stores) if (!store.writing && !store.dirty && Date.now() - store.used > 20 * 60_000) stores.delete(id); }, 5 * 60_000).unref();

/* ---------- הפעלה בשיחה ---------- */

const limits = (options) => {
    const min = Math.min(20, Math.max(1, Math.trunc(Number(options?.min)) || 1));
    return { min, max: Math.min(20, Math.max(min, Math.trunc(Number(options?.max)) || min)), seconds: Math.min(20, Math.max(3, Math.trunc(Number(options?.seconds)) || 8)) };
};
let running = 0;
let aiUse = { day: '', apps: new Map() };
const aiAllowed = (id) => {
    if (aiUse.day !== day()) aiUse = { day: day(), apps: new Map() };
    const count = aiUse.apps.get(id) ?? 0;
    aiUse.apps.set(id, count + 1);
    return count < AI_PER_DAY;
};

export function appHandler ({ toMessages, runTool, answer, information, listen }) {
    return async (call) => {
        const id = String(call.req?.params?.id ?? '');
        const app = await loadApp(id);
        if (!app) return call.id_list_message(toMessages('השלוחה הזו לא נמצאה בשרת'));
        if (running >= 40) return call.id_list_message(toMessages('יש עומס. נסו שוב בעוד דקה'));
        const dataId = app.data ?? id;
        const count = { ai: 0, search: 0, http: 0, listen: 0 };
        let empty = 0;
        let store;
        const phone = async (action) => { try { return await action(); } catch (error) { error.fatal = true; throw error; } };
        const host = async (name, args) => {
            if (name === 'say') return phone(() => call.id_list_message(toMessages(args[0].slice(0, 3000)), { prependToNextAction: true })).then(() => null);
            if (name === 'ask') {
                const { min, max, seconds } = limits(args[1]);
                const value = await phone(() => call.read(toMessages(args[0].slice(0, 3000)), 'tap', { max_digits: max, min_digits: min, sec_wait: seconds, typing_playback_mode: 'No', block_asterisk_key: true, allow_empty: true, empty_val: 'None' }));
                const keys = String(value ?? '').replace(/\D/g, '');
                empty = keys ? 0 : empty + 1;
                // אף אחד לא מקיש: לא משאירים שיחה פתוחה לנצח
                if (empty >= 4) throw new Finish({ type: 'hangup' });
                return keys;
            }
            if (name === 'listen') {
                if (++count.listen > 10) throw new Error('יותר מדי הקלטות בשיחה אחת');
                if (!aiAllowed(dataId)) throw new Error('הגענו למספר התמלולים היומי');
                try { return await listen(call, args[0].slice(0, 1500)); } catch (error) { if (/^(Exit|Hangup|Timeout)Error$/.test(error.constructor?.name)) error.fatal = true; throw error; }
            }
            if (name === 'goTo') throw new Finish({ type: 'goTo', folder: args[0] });
            if (name === 'hangup') throw new Finish({ type: 'hangup' });
            if (name === 'now') return clock();
            if (['get', 'set', 'add', 'push'].includes(name)) {
                store = await storeOf(dataId);
                const value = dataAction(store.data, name, args);
                if (name !== 'get') {
                    if (JSON.stringify(store.data).length > MAX_DATA) { if (name === 'push') store.data[args[0]].pop(); else delete store.data[args[0]]; throw new Error('אין מקום לנתונים נוספים'); }
                    persist(dataId, store);
                }
                return value;
            }
            if (name === 'ai') { if (++count.ai > AI_PER_CALL || !aiAllowed(dataId)) throw new Error('הגענו למספר התשובות המותר'); return answer(args[0].slice(0, 6000)); }
            if (name === 'search') {
                if (++count.search > 5) throw new Error('הגענו למספר החיפושים המותר');
                const { result, error } = await runTool('web_search', { query: args[0].slice(0, 300) }, { caller: call.phone });
                if (error) throw new Error(error);
                return result.results.map((item) => `${item.site}: ${item.text}`).join('\n').slice(0, 5000);
            }
            if (name === 'http') { if (++count.http > 15) throw new Error('יותר מדי פניות לרשת'); return fetchPublic(...args); }
            return information(name, args[0], { runTool });
        };
        running++;
        const begin = Date.now();
        try {
            const end = await run(app.code, { phone: String(call.phone ?? ''), host });
            console.log(`[קוד] שיחה הסתיימה: ${end.type}, ${Math.round((Date.now() - begin) / 1000)} שניות`);
            if (end.type === 'goTo') return call.go_to_folder(/^\//.test(end.folder) ? end.folder : `/${end.folder}`);
            return call.hangup();
        } catch (error) {
            if (/^(Exit|Hangup|Timeout)Error$/.test(error.constructor?.name)) throw error;
            console.error('[קוד] תקלה בשלוחה:', clean(error.message).slice(0, 200));
            return call.id_list_message(toMessages('אירעה תקלה בשלוחה. אפשר לבקש מהעוזר לתקן אותה'));
        } finally { running--; }
    };
}
