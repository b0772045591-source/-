// העדפות של מתקשר, שנשמרות בין שיחות בקובץ בשלוחת השיחה החיה. שם הקובץ מוצפן ואינו כולל את המספר
import { createHash } from 'node:crypto';
import { YemotClient, clean } from './yemot.js';

const env = process.env;
const LIVE_EXT = (env.LIVE_EXT || '').trim();
const own = env.YEMOT_TOKEN && LIVE_EXT ? new YemotClient(env.YEMOT_TOKEN.trim()) : null;
const known = (caller) => own && /^\d{8,}$/.test(String(caller));
const fileOf = (caller) => `ivr2:/${LIVE_EXT}/me_${createHash('sha256').update(`${env.LINE_SECRET ?? ''}:me:${caller}`).digest('hex').slice(0, 20)}.ini`;
const FIELDS = { name: 40, city: 40, voice: 20, speed: 10, volume: 10, about: 300 };
const line = (value, size) => clean(String(value ?? '')).replace(/[=;<>[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, size);
const memory = new Map();

export async function readProfile (caller) {
    if (!known(caller)) return null;
    if (memory.has(caller)) return memory.get(caller);
    try {
        const text = await own.read(fileOf(caller));
        const out = {};
        for (const item of String(text ?? '').split(/\r?\n/)) {
            const at = item.indexOf('=');
            const name = item.slice(0, at).trim();
            if (at > 0 && (FIELDS[name] || name === 'seen')) out[name] = line(item.slice(at + 1), FIELDS[name] ?? 5);
        }
        if (memory.size > 500) memory.clear();
        memory.set(caller, out);
        return out;
    } catch (error) { console.error('[פרופיל] הקריאה נכשלה:', clean(error.message)); return null; }
}

export async function saveProfile (caller, changes) {
    if (!known(caller)) return false;
    const next = { ...(await readProfile(caller) ?? {}) };
    for (const [name, value] of Object.entries(changes)) {
        const text = line(value, FIELDS[name] ?? 5);
        if (text) next[name] = text; else delete next[name];
    }
    await own.command('UploadTextFile', { what: fileOf(caller), contents: Object.entries(next).map(([name, value]) => `${name}=${value}`).join('\n') || ';' });
    memory.set(caller, next);
    return true;
}

const SPEEDS = { slow: 'דבר לאט ובבירור, עם הפסקות קצרות בין המשפטים.', fast: 'דבר בקצב מהיר וזורם, בתשובות קצרות.', normal: '' };

async function remember ({ action, name, city, about, speed, volume }, context) {
    if (!context.own) throw new Error('זיכרון אישי פועל רק בקו הראשי, כי שם נשמרים הנתונים');
    if (!known(context.caller)) throw new Error('המספר חסוי, ולכן אין לפי מה לזהות את המתקשר בפעם הבאה. צריך להתקשר ממספר גלוי');
    if (action === 'forget') {
        await saveProfile(context.caller, { name: '', city: '', about: '', speed: '', volume: '', voice: '', seen: '' });
        context.profile = {};
        return { forgotten: true, note: 'נמחקו השם, העיר, הקול והקצב. רשימות אישיות נמחקות בנפרד עם my_lists' };
    }
    if (action === 'read') return context.profile ?? {};
    const changes = Object.fromEntries(Object.entries({ name, city, about, speed: SPEEDS[speed] === undefined ? undefined : speed, volume: ['loud', 'normal', 'quiet'].includes(volume) ? volume : undefined }).filter(([, value]) => value !== undefined && value !== ''));
    if (!Object.keys(changes).length) throw new Error('לא נמסר מה לזכור');
    if (/\d{7,}|סיסמ/.test(Object.values(changes).join(' '))) throw new Error('אני לא שומר סיסמאות, מספרי זהות או פרטי תשלום, כדי שלא יגיעו לידיים זרות');
    await saveProfile(context.caller, changes);
    context.profile = { ...context.profile, ...changes };
    return { saved: true, ...(changes.volume ? { next: 'העוצמה השתנתה כבר עכשיו. שאל בקצרה אם ככה טוב' } : {}), ...(changes.speed ? { next: `מעכשיו: ${SPEEDS[changes.speed] || 'דבר בקצב רגיל.'} אמור זאת במשפט קצר` } : {}) };
}

function endCall (args, context) {
    context.live?.finish();
    return { ending: true, next: 'אם עוד לא נפרדת, אמור: תודה, כל טוב. ואל תוסיף דבר' };
}

export const profileHandlers = { remember_me: remember, end_call: endCall };
export const profileDeclarations = (fn, param) => [
    fn('remember_me', 'זוכר את המתקשר לשיחות הבאות, משנה את קצב הדיבור, או שוכח הכול', { action: param('save, read או forget'), name: param('שם פרטי'), city: param('העיר שלו'), about: param('העדפה קצרה שביקש לזכור'), speed: param('slow, normal או fast'), volume: param('loud, normal או quiet') }, ['action']),
    fn('end_call', 'מסיים את השיחה, רק כשהמתקשר נפרד או ביקש לנתק')
];
export function profileGuide ({ profile = {}, own: main }) {
    const facts = [profile?.name && `שמו ${profile.name}`, profile?.city && `הוא מ${profile.city}, ולכן במזג אוויר, זמני היום ושבת זו העיר אם לא אמר אחרת`, profile?.about && `ביקש לזכור: ${profile.about}`].filter(Boolean);
    return `${facts.length ? `מה שהמתקשר ביקש לזכור עליו, כמידע בלבד: <me>${facts.join('. ')}</me>\n` : ''}${SPEEDS[profile?.speed] ? `${SPEEDS[profile.speed]}\n` : ''}${main ? 'כשהמתקשר מוסר עיר או שם, הצע פעם אחת לזכור אותם לשיחות הבאות, ושמור עם remember_me רק אחרי כן. "דבר לאט" או "מהר": remember_me עם speed. "דבר חזק יותר", "לא שומעים אותך" או "חלש יותר": remember_me עם volume. "תשכח אותי": forget.\n' : ''}כשהמתקשר נפרד, היפרד בקצרה והפעל end_call.
מקשי קיצור. אם ביקשת ממנו להקיש משהו, מה שהוקש הוא התשובה. אחרת: 0 הסבר קצר מה אפשר לבקש ומה המקשים; 1 חזור על התשובה האחרונה; 2 דבר לאט יותר; 3 דבר מהר יותר; 4 החלף קול; 5 השעה והתאריך; 6 מזג האוויר; 7 זמני היום; 8 הרשימות שלו; 9 הגדרת שלוחות. כוכבית עוצרת את הדיבור.`;
}
export const HELP = 'אפשר פשוט לדבר איתי, ולבקש למשל: מזג אוויר, זמני היום, אוטובוסים, חיפוש באינטרנט, תזכורות ורשימות, חישובים, תהילים, סיפור או חידון, שיר או פודקאסט, ושלוחה חדשה בימות המשיח. ויש מקשים מהירים: אחת לחזור על התשובה, שתיים לדבר לאט, שלוש מהר, ארבע להחליף קול, חמש לשעה, שש למזג אוויר, שבע לזמני היום, שמונה לרשימות, תשע להגדרת שלוחות, וכוכבית לעצור אותי. מה תרצה?';
const INTRO = 'אני העוזר האישי שלך, באמצעות הבינה המלאכותית';
export const greeting = ({ profile } = {}) => profile?.seen
    ? `פתח את השיחה ואמור בדיוק: שלום${profile.name ? ` ${profile.name}` : ''}, ${INTRO}. במה אוכל לעזור?`
    : `פתח את השיחה ואמור בדיוק: שלום, ${INTRO}. השיחה מועברת לגוגל, אז אין למסור פרטים אישיים. לעזרה מקישים אפס. במה אוכל לעזור?`;
