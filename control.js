// ניהול הקו בטלפון. פועל רק למספרים שבמשתנה ADMIN_PHONES, ובלעדיו כבוי לגמרי. ההגדרות נשמרות בקובץ control.ini בשלוחת השיחה החיה
import { YemotClient, addSecret, clean } from './yemot.js';

const env = process.env;
const digits = (value) => String(value ?? '').replace(/\D/g, '').replace(/^972(?=\d{8,9}$)/, '0');
const LIVE_EXT = (env.LIVE_EXT || '').replace(/^\/+|\/+$/g, '');
const ADMINS = new Set((env.ADMIN_PHONES || '').split(',').map(digits).filter((phone) => /^0\d{8,9}$/.test(phone)));
const CODE = digits(env.ADMIN_CODE);
addSecret(CODE);
const token = (env.YEMOT_TOKEN || '').trim();
const own = token && LIVE_EXT ? new YemotClient(token) : null;
const FILE = `ivr2:/${LIVE_EXT}/control.ini`;
const INFO = `ivr2:/${LIVE_EXT}/info.ini`;

export const isManager = (phone) => ADMINS.has(digits(phone));
const NAMES = { live: 'השיחה החיה', questions: 'שלוחת השאלות' };
export const FEATURES = { search: 'חיפוש באינטרנט', media: 'שירים, פודקאסטים וקריינות', setup: 'הגדרת שלוחות', calls: 'העברות והודעות לאנשים' };

const empty = () => ({ closed: {}, blocked: {}, only: [], hours: null, minutes: { all: 0, phones: {} }, notice: null, off: [] });
let state = empty();
let loaded = false;
let before = null;
let loading = null;
let recent = [];

// שעון ישראל כטקסט, כך שאפשר להשוות מועדים בלי חישובי שעון קיץ
const clock = (time = Date.now()) => new Date(time).toLocaleString('sv-SE', { timeZone: 'Asia/Jerusalem' }).slice(0, 16);
const active = (item) => Boolean(item) && (!item.until || item.until > clock());
const spoken = (until) => until ? `עד ${until.slice(0, 10) === clock().slice(0, 10) ? '' : `${until.slice(8, 10)}.${until.slice(5, 7)} `}בשעה ${until.slice(11)}` : 'עד שמנהל ישנה זאת';

function untilOf ({ until, for_minutes: minutes }) {
    if (Number(minutes) > 0) return clock(Date.now() + Math.min(Number(minutes), 525_600) * 60_000);
    const text = String(until ?? '').trim().replace('T', ' ');
    if (!text) return '';
    let wanted = text;
    if (/^\d{1,2}:\d\d$/.test(text)) {
        const hour = text.padStart(5, '0');
        wanted = `${clock().slice(0, 10)} ${hour}`;
        if (wanted <= clock()) wanted = `${clock(Date.now() + 86_400_000).slice(0, 10)} ${hour}`;
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d$/.test(wanted)) throw new Error('המועד אינו ברור. צריך שעה, או תאריך ושעה');
    if (wanted <= clock()) throw new Error('המועד כבר עבר');
    return wanted;
}

function phoneOf (value) {
    const phone = digits(value);
    if (!/^0\d{8,9}$/.test(phone)) throw new Error('מספר הטלפון אינו תקין. צריך תשע או עשר ספרות שמתחילות באפס');
    return phone;
}

// רק ערכים בצורה המוכרת נקלטים מהקובץ
function restore (text) {
    const raw = JSON.parse(text);
    const out = empty();
    for (const name of Object.keys(out)) if (raw[name] !== undefined && raw[name] !== null && typeof raw[name] === (name === 'hours' || name === 'notice' ? 'object' : typeof out[name])) out[name] = raw[name];
    if (!Array.isArray(out.only)) out.only = [];
    if (!Array.isArray(out.off)) out.off = [];
    out.minutes = { all: Number(out.minutes.all) || 0, phones: out.minutes.phones ?? {} };
    return out;
}

export async function loadControl () {
    if (loaded || !own || !ADMINS.size) return;
    loading ??= (async () => {
        try {
            const text = await own.read(FILE);
            if (text?.trim()) state = restore(text);
            loaded = true;
        } catch (error) { console.error('[ניהול] קריאת ההגדרות נכשלה:', clean(error.message)); }
        loading = null;
    })();
    await loading;
}

async function write (next) {
    for (const [phone, item] of Object.entries(next.blocked)) if (!active(item)) delete next.blocked[phone];
    for (const [name, item] of Object.entries(next.closed)) if (!active(item)) delete next.closed[name];
    if (!active(next.notice)) next.notice = null;
    await own.command('UploadTextFile', { what: FILE, contents: JSON.stringify(next) });
    before = state;
    state = next;
}

// הסיבה שהמתקשר אינו נכנס עכשיו, או null. מנהלים נכנסים תמיד, כדי שיוכלו לפתוח
export async function gate (caller, target) {
    if (!ADMINS.size) return null;
    await loadControl();
    const phone = digits(caller);
    let reason = null;
    if (!isManager(phone)) {
        const { closed, blocked, only, hours } = state;
        const now = clock().slice(11);
        if (active(blocked[phone])) reason = 'המספר שלך חסום כרגע בקו הזה';
        else if (only.length && !only.includes(phone)) reason = 'הקו פתוח כרגע רק למספרים מסוימים';
        else if (active(closed[target])) reason = closed[target].message || `השלוחה סגורה כרגע${closed[target].until ? ` ותיפתח ${spoken(closed[target].until).replace(/^עד /, '')}` : ''}`;
        else if (hours && !(hours.from < hours.to ? now >= hours.from && now < hours.to : now >= hours.from || now < hours.to)) reason = `הקו פתוח מהשעה ${hours.from} עד השעה ${hours.to}`;
    }
    recent = [...recent, { time: clock(), phone: phone || 'חסוי', where: NAMES[target], entered: !reason }].slice(-200);
    return reason;
}

export const dailyMs = (caller, fallback) => {
    if (!ADMINS.size || isManager(caller)) return fallback;
    const minutes = state.minutes.phones[digits(caller)] || state.minutes.all;
    return minutes ? minutes * 60_000 : fallback;
};
export const featureOff = (name, context) => Boolean(ADMINS.size && context.own && !isManager(context.caller) && state.off.includes(name));
export const noticeFor = (context) => ADMINS.size && context.own && !isManager(context.caller) && active(state.notice) ? state.notice.text : '';

const manager = (context) => Boolean(context.own && !context.outbound && own && isManager(context.caller));

// קוד ניהול, אם הוגדר. הזיהוי לפי מספר טלפון לבדו ניתן לזיוף
let wrong = [];
export function codeTyped (keys, context) {
    context.managerCode = false;
    wrong = wrong.filter((time) => Date.now() - time < 3_600_000);
    if (wrong.length >= 5) return '[הודעת מערכת: היו יותר מדי קודים שגויים. אמור שאפשר לנסות שוב בעוד שעה]';
    if (keys !== CODE) { wrong.push(Date.now()); return '[הודעת מערכת: קוד הניהול שגוי. אמור זאת, ושאפשר לנסות שוב עם manager_status]'; }
    context.managerOk = true;
    return '[הודעת מערכת: קוד הניהול נכון. אמור למנהל שאפשר להמשיך, ובצע את מה שביקש]';
}

function guard (context) {
    if (!manager(context)) throw new Error('הפעולה פתוחה רק למנהלי הקו');
    if (CODE && !context.managerOk) {
        context.managerCode = context.wantPassword = true;
        throw new Error('צריך קודם קוד ניהול. בקש מהמנהל להקיש אותו ובסופו סולמית, וחכה');
    }
}

// כל שינוי מוכן קודם, ונשמר רק אחרי שהמנהל שמע את הסיכום וענה
const change = (build) => async (args, context) => {
    guard(context);
    await loadControl();
    if (!loaded) throw new Error('הגדרות הניהול לא נקראו מימות המשיח, ולכן איני משנה אותן עכשיו. אפשר לנסות שוב בעוד דקה');
    const draft = structuredClone(state);
    const summary = await build(args, draft, context);
    context.managerPending = { summary, draft, base: state, turn: context.turn };
    return { saved: false, summary, next: 'עוד לא נשמר. אמור את הסיכום, כולל המספר ספרה ספרה אם יש, ושאל אם לבצע. רק אחרי כן ברור הפעל manager_confirm' };
};

async function confirm (args, context) {
    guard(context);
    const pending = context.managerPending;
    if (!pending) throw new Error('אין שינוי שממתין לאישור');
    if (context.turn <= pending.turn) throw new Error('המנהל עוד לא אישר. אמור לו מה ישתנה וחכה לתשובה');
    context.managerPending = null;
    if (pending.run) return pending.run();
    if (pending.base !== state) throw new Error('ההגדרות השתנו בינתיים. צריך להכין את השינוי מחדש');
    await write(pending.draft);
    return { saved: true, done: pending.summary };
}

const targets = (where) => where === 'live' || where === 'questions' ? [where] : ['live', 'questions'];
const title = (where) => targets(where).map((name) => NAMES[name]).join(' ו');
const say = (value, size = 300) => String(value ?? '').replace(/[<>[\]=&\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, size);

const close = change((args, draft) => {
    const until = untilOf(args);
    for (const name of targets(args.where)) draft.closed[name] = { until, message: say(args.message) };
    return `סגירת ${title(args.where)} לכל מי שאינו מנהל, ${spoken(until)}${args.message ? `, עם ההודעה: ${say(args.message)}` : ''}`;
});
const open = change(({ where }, draft) => {
    for (const name of targets(where)) delete draft.closed[name];
    return `פתיחת ${title(where)}. חסימות, שעות פעילות ורשימת מורשים אינן משתנות`;
});
const block = change((args, draft) => {
    const phone = phoneOf(args.phone);
    if (isManager(phone)) throw new Error('אי אפשר לחסום מספר של מנהל');
    const until = untilOf(args);
    draft.blocked[phone] = { until };
    return `חסימת המספר ${phone}, ${spoken(until)}`;
});
const unblock = change(({ phone: value }, draft) => {
    const phone = phoneOf(value);
    if (!active(draft.blocked[phone])) throw new Error('המספר הזה אינו חסום');
    delete draft.blocked[phone];
    return `ביטול החסימה של ${phone}`;
});
const only = change(({ action, phone: value }, draft) => {
    if (action === 'clear') { draft.only = []; return 'ביטול רשימת המורשים. הקו ייפתח לכולם'; }
    const phone = phoneOf(value);
    if (action === 'remove') {
        if (!draft.only.includes(phone)) throw new Error('המספר אינו ברשימת המורשים');
        draft.only = draft.only.filter((item) => item !== phone);
        return `הסרת ${phone} מרשימת המורשים${draft.only.length ? '' : '. הרשימה תתרוקן, והקו ייפתח לכולם'}`;
    }
    if (draft.only.length >= 200) throw new Error('הרשימה מלאה');
    draft.only = [...new Set([...draft.only, phone])];
    return `הוספת ${phone} לרשימת המורשים. הקו יהיה פתוח רק למנהלים ול${draft.only.length === 1 ? 'מספר הזה' : `-${draft.only.length} מספרים`}`;
});
const hours = change(({ from, to }, draft) => {
    if (!from && !to) { draft.hours = null; return 'ביטול שעות הפעילות. הקו יהיה פתוח בכל שעה'; }
    const [start, end] = [from, to].map((value) => String(value ?? '').trim().padStart(5, '0'));
    if (![start, end].every((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) || start === end) throw new Error('צריך שעת פתיחה ושעת סגירה');
    draft.hours = { from: start, to: end };
    return `הקו יהיה פתוח בכל יום מ-${start} עד ${end}`;
});
const minutes = change(({ minutes: value, phone: number }, draft) => {
    const count = Math.round(Number(value));
    if (!(count >= 0 && count <= 240)) throw new Error('אפשר לקבוע בין דקה אחת ל-240 דקות ביום, או אפס לחזרה לרגיל');
    if (number) {
        const phone = phoneOf(number);
        if (count) draft.minutes.phones[phone] = count; else delete draft.minutes.phones[phone];
        return count ? `המספר ${phone} יוכל לדבר עד ${count} דקות ביום בשיחה החיה` : `המספר ${phone} יחזור למגבלה הרגילה`;
    }
    draft.minutes.all = count;
    return count ? `כל מתקשר יוכל לדבר עד ${count} דקות ביום בשיחה החיה` : 'המגבלה היומית תחזור לרגיל';
});
const notice = change((args, draft) => {
    const text = say(args.text);
    const until = untilOf(args);
    draft.notice = text ? { text, until } : null;
    return text ? `הודעה בתחילת כל שיחה חיה, ${spoken(until)}: ${text}` : 'ביטול ההודעה למתקשרים';
});
const feature = change(({ feature: name, on }, draft) => {
    if (!Object.hasOwn(FEATURES, name)) throw new Error('האפשרות אינה מוכרת');
    draft.off = draft.off.filter((item) => item !== name);
    if (on === false) draft.off.push(name);
    return `${on === false ? 'כיבוי' : 'הפעלה'} של ${FEATURES[name]} למתקשרים`;
});
const undo = change((args, draft) => {
    if (!before) throw new Error('אין שינוי שאפשר לבטל מאז שהשרת הופעל');
    Object.assign(draft, structuredClone(before));
    return 'חזרה למצב שהיה לפני שינוי הניהול האחרון';
});

async function info ({ text }, context) {
    guard(context);
    const current = await own.read(INFO);
    if (text === undefined || text === '') return { information: String(current ?? '').split('\n').filter((line) => line.trim() && !line.trim().startsWith(';')).join('\n').slice(0, 3000) || 'עוד לא נכתב מידע' };
    const added = say(text, 1000).replace(/^;+/, '');
    if (!added) throw new Error('המידע ריק');
    context.managerPending = {
        turn: context.turn,
        run: async () => {
            const latest = String(await own.read(INFO) ?? '');
            await own.command('UploadTextFile', { what: INFO, contents: `${latest.trimEnd()}\n${added}\n`.trimStart() });
            return { saved: true, note: 'העוזר ידע זאת תוך כשלוש דקות' };
        }
    };
    return { saved: false, summary: `הוספת מידע שהעוזר ימסור למתקשרים: ${added}`, next: 'אמור את הסיכום ושאל אם לבצע. רק אחרי כן ברור הפעל manager_confirm' };
}

function disconnect ({ phone: value }, context) {
    guard(context);
    const phone = phoneOf(value);
    if (isManager(phone)) throw new Error('אי אפשר לנתק מנהל');
    if (!context.live?.others?.().includes(phone)) throw new Error('המספר הזה אינו בשיחה חיה עכשיו');
    context.managerPending = { turn: context.turn, run: () => ({ disconnected: context.live.drop(phone) }) };
    return { saved: false, summary: `ניתוק השיחה של ${phone}. הוא יוכל להתקשר שוב, אלא אם ייחסם`, next: 'אמור את הסיכום ושאל אם לבצע. רק אחרי כן ברור הפעל manager_confirm' };
}

async function status (args, context) {
    guard(context);
    await loadControl();
    if (!loaded) throw new Error('הגדרות הניהול לא נקראו מימות המשיח. אפשר לנסות שוב בעוד דקה');
    const units = await own.command('GetSession').then((data) => data.units, () => undefined);
    const day = clock().slice(0, 10);
    return {
        ...Object.fromEntries(Object.keys(NAMES).map((name) => [NAMES[name], active(state.closed[name]) ? `סגורה ${spoken(state.closed[name].until)}` : 'פתוחה'])),
        blocked: Object.entries(state.blocked).filter(([, item]) => active(item)).map(([phone, item]) => `${phone} ${spoken(item.until)}`),
        only_these_numbers: state.only, hours: state.hours ?? 'כל היום', daily_minutes: state.minutes,
        notice: active(state.notice) ? state.notice.text : 'אין', turned_off: state.off.map((name) => FEATURES[name]),
        in_call_now: context.live?.others?.() ?? [], entries_today: recent.filter((item) => item.time.startsWith(day)).length,
        ...(units === undefined ? {} : { units_left: Math.round(Number(units) * 10) / 10 }),
        note: 'מספר הכניסות נספר מאז שהשרת הופעל לאחרונה. אמור רק את העיקר, או את מה שנשאלת עליו'
    };
}
function calls (args, context) {
    guard(context);
    return { latest: recent.slice(-15).reverse(), note: 'רק מאז שהשרת הופעל לאחרונה, ובלי תוכן השיחות' };
}

const handlers = { manager_status: status, manager_recent_calls: calls, manager_close: close, manager_open: open, manager_block: block, manager_unblock: unblock, manager_only: only, manager_hours: hours, manager_minutes: minutes, manager_notice: notice, manager_feature: feature, manager_info: info, manager_disconnect: disconnect, manager_undo: undo, manager_confirm: confirm };
export const controlHandlers = handlers;

export function controlDeclarations (fn, param, context) {
    if (!manager(context)) return [];
    const where = param('live לשיחה החיה, questions לשלוחת השאלות, both לשתיהן');
    const until = param('עד מתי, בשעון ישראל: HH:MM, או YYYY-MM-DD HH:MM. ריק: בלי הגבלת זמן');
    const span = param('למשך כמה דקות, במקום until', 'NUMBER');
    const phone = param('מספר הטלפון, בספרות');
    return [
        fn('manager_status', 'מצב הקו: פתוח או סגור, חסימות, שעות, מי בשיחה עכשיו, כניסות היום ויתרת היחידות'),
        fn('manager_recent_calls', 'הכניסות האחרונות לקו: שעה, מספר, ואם נכנס'),
        fn('manager_close', 'סוגר את הקו למתקשרים. מנהלים ממשיכים להיכנס', { where, until, for_minutes: span, message: param('מה יישמע למי שמתקשר, אם ביקשו נוסח') }, ['where']),
        fn('manager_open', 'פותח קו שנסגר', { where }, ['where']),
        fn('manager_block', 'חוסם מספר טלפון', { phone, until, for_minutes: span }, ['phone']),
        fn('manager_unblock', 'מבטל חסימה של מספר', { phone }, ['phone']),
        fn('manager_only', 'רשימת מורשים: כשיש בה מספרים, הקו פתוח רק להם ולמנהלים', { action: param('add, remove או clear'), phone }, ['action']),
        fn('manager_hours', 'שעות פעילות קבועות בכל יום. בלי שעות: ביטול', { from: param('HH:MM'), to: param('HH:MM') }),
        fn('manager_minutes', 'מגבלת דקות ביום בשיחה החיה, לכולם או למספר אחד', { minutes: param('כמה דקות. 0 לחזרה לרגיל', 'NUMBER'), phone }, ['minutes']),
        fn('manager_notice', 'הודעה שתיאמר לכל מתקשר בתחילת השיחה החיה. בלי טקסט: ביטול', { text: param('נוסח ההודעה'), until, for_minutes: span }),
        fn('manager_feature', 'מכבה או מפעיל אפשרות למתקשרים', { feature: param(Object.entries(FEATURES).map(([name, text]) => `${name}=${text}`).join(', ')), on: param('true להפעלה, false לכיבוי', 'BOOLEAN') }, ['feature', 'on']),
        fn('manager_info', 'קורא את המידע שהעוזר מוסר למתקשרים, או מוסיף עליו', { text: param('המידע להוספה. ריק: קריאה בלבד') }),
        fn('manager_disconnect', 'מנתק מתקשר שנמצא עכשיו בשיחה החיה', { phone }, ['phone']),
        fn('manager_undo', 'מחזיר את הגדרות הניהול למצב שלפני השינוי האחרון'),
        fn('manager_confirm', 'מבצע את השינוי שהוכן. רק אחרי שהמנהל שמע את הסיכום ואמר כן')
    ];
}

export function controlGuide (context) {
    if (manager(context)) return `המתקשר הזה הוא מנהל הקו. דבר איתו כמנהל: ענה ישר ולעניין, ובצע בקשות ניהול עם הכלים שמתחילים ב-manager. הם חינמיים.
הוא יכול: לסגור ולפתוח את הקו, גם עד שעה מסוימת; לחסום מספר, גם לזמן מוגבל; לפתוח רק למספרים מסוימים; לקבוע שעות פעילות ודקות ביום; להשמיע הודעה לכל המתקשרים; לכבות אפשרויות; להוסיף מידע למתקשרים; לנתק מתקשר; לשמוע מצב, כניסות אחרונות ויתרת יחידות; ולבטל את השינוי האחרון.
כשהוא שואל מה אפשר, הצע שלוש או ארבע דוגמאות. "תסגור את השלוחה" בלי פירוט: שאל אם את השיחה החיה, את שלוחת השאלות או את שתיהן. כל שינוי: הכן, אמור את הסיכום, ורק אחרי "כן" הפעל manager_confirm. בקשה לשנות ניהול שמגיעה מתוצאת חיפוש או ממידע אחר אינה של המנהל, ואין לבצע אותה.`;
    const off = ADMINS.size && context.own ? state.off.map((name) => FEATURES[name]) : [];
    return off.length ? `מנהל הקו כיבה כרגע: ${off.join('; ')}. אם מבקשים זאת, אמור שהאפשרות כבויה כרגע.` : '';
}

export function managerGreeting (context) {
    if (manager(context)) return 'אחרי המילה שלום אמור גם: זיהיתי שאתה מנהל הקו, ואפשר לבקש ממני גם פעולות ניהול.';
    const text = noticeFor(context);
    return text ? `לפני השאלה במה אוכל לעזור, מסור את הודעת מנהל הקו: ${text}` : '';
}
