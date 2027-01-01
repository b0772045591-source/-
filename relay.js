// פקודות טלפוניות לקלוד: המנהל הראשי אומר אותן בשיחה החיה, או כותב אותן בקובצי TTS בשלוחת הפקודות.
// הן נרשמות ביומן הפרטי של Render, ומשימה מתוזמנת קוראת אותן, מבצעת ומשיבה
import { createHash } from 'node:crypto';
import { greetingNotes, mainManager } from './control.js';
import { YemotClient, clean, secrets } from './yemot.js';

const env = process.env;
const FOLDER = (env.COMMANDS_EXT ?? '988').replace(/[^\d/]/g, '');
const FILE = `ivr2:/${env.LIVE_EXT || '998'}/claude.ini`;
const own = env.YEMOT_TOKEN ? new YemotClient(env.YEMOT_TOKEN) : null;
let state = null;
const idOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8);
// מספרי טלפון, סיסמאות וקודים לא נרשמים ביומן
export const safe = (text) => [...secrets].reduce((out, secret) => out.replaceAll(secret, '***'), String(text ?? '').replace(/\s+/g, ' ').trim()).replace(/\d(?:[\d\s-]{4,})\d/g, '[מספר הוסתר]');

async function load () {
    if (state) return state;
    const text = await own.read(FILE);
    try { state = { seen: [], heard: '', ...JSON.parse(text || '{}') }; } catch { state = { seen: [], heard: '' }; }
    return state;
}
const save = () => own.command('UploadTextFile', { what: FILE, contents: JSON.stringify({ ...state, seen: state.seen.slice(-200) }) });

// התשובה האחרונה, שהמשימה המתוזמנת שומרת בצורה: מזהה|תשובה
export function lastReply (raw = env.CLAUDE_REPLY ?? '') {
    const at = raw.indexOf('|');
    return at > 0 && raw.slice(at + 1).trim() ? { id: raw.slice(0, at).trim(), text: raw.slice(at + 1).trim().slice(0, 1500) } : null;
}
greetingNotes.push((context) => context && mainManager(context) && lastReply() && state && state.heard !== lastReply().id ? 'מחכה לך תשובה מקלוד' : '');

function send ({ text }, context) {
    if (!mainManager(context)) throw new Error('רק המנהל הראשי של הקו יכול להעביר פקודות לקלוד');
    const what = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (what.length < 4) throw new Error('חסר מה לבקש מקלוד');
    if (what.length > 280) throw new Error('הבקשה ארוכה מדי. אפשר לחלק אותה לשתי פקודות');
    const shown = safe(what);
    context.managerPending = { summary: `העברת פקודה לקלוד: ${shown}`, turn: context.turn, run: async () => {
        const id = idOf(`${Date.now()}${what}`);
        console.log(`[פקודה לקלוד] ${id} | ${shown}`);
        return { sent: true, next: 'אמור שהפקודה נמסרה, שקלוד בודק פקודות כמה פעמים ביום, ושהתשובה תגיע במייל ואפשר גם לשאול כאן מה קלוד ענה. אל תאמר שהיא כבר בוצעה' };
    } };
    return { saved: false, summary: shown, next: `הקרא את הנוסח ושאל אם לשלוח. רק אחרי כן הפעל manager_confirm${shown === what ? '' : '. אמור שמספרים ארוכים וסיסמאות מוסתרים ולא עוברים, ושאותם צריך לכתוב לקלוד בצאט'}` };
}

async function answers (args, context) {
    if (!mainManager(context)) throw new Error('רק המנהל הראשי של הקו יכול לשמוע תשובות מקלוד');
    const reply = lastReply();
    if (!reply) return { answer: null, next: 'אמור שאין עדיין תשובה מקלוד, ושהוא בודק כמה פעמים ביום' };
    if (own && (await load()).heard !== reply.id) { state.heard = reply.id; await save().catch(() => {}); }
    return { answer: reply.text };
}

// קובצי TTS בשלוחת הפקודות. כל נוסח חדש נרשם פעם אחת
let scanning = false;
export async function scanCommands (client = own) {
    if (!client || !FOLDER || scanning) return 0;
    scanning = true;
    let found = 0;
    try {
        await load();
        const data = await client.command('GetIVR2Dir', { path: `ivr2:/${FOLDER}` });
        const names = (data.files ?? []).map((file) => String(file.name ?? '')).filter((name) => /\.(tts|txt)$/i.test(name) && !/^backup/i.test(name)).slice(0, 30);
        for (const name of names) {
            const text = (await client.read(`ivr2:/${FOLDER}/${name}`))?.replace(/\s+/g, ' ').trim();
            if (!text || text.length < 4) continue;
            const id = idOf(`${name}|${text}`);
            if (state.seen.includes(id)) continue;
            state.seen.push(id);
            found++;
            console.log(`[פקודה לקלוד] ${id} | שלוחה ${FOLDER}, ${name} | ${safe(text.slice(0, 1000))}`);
        }
        if (found) await save();
        return found;
    } catch (error) { console.log(`שלוחת הפקודות ${FOLDER} לא נקראה:`, clean(error.message)); return 0; } finally { scanning = false; }
}
// השלוחה נוצרת רק אם היא פנויה לגמרי. מי שמתקשר אליה מגיע לשיחה החיה, ושם אפשר גם לומר פקודה
export async function prepareFolder (client = own) {
    if (!FOLDER) return false;
    const what = `ivr2:/${FOLDER}/ext.ini`;
    if ((await client.read(what))?.trim()) return false;
    await client.command('UpdateExtension', { path: `ivr2:/${FOLDER}`, type: 'go_to_folder', title: 'פקודות לקלוד', go_to_folder: `/${env.LIVE_EXT || '998'}` });
    console.log(`שלוחת הפקודות ${FOLDER} נוצרה:`, clean((await client.read(what)) ?? 'לא נקראה'));
    return true;
}
export async function startRelay () {
    if (!own) return;
    await prepareFolder().catch((error) => console.log(`שלוחת הפקודות ${FOLDER} לא נוצרה:`, clean(error.message)));
    await scanCommands();
    setInterval(scanCommands, 10 * 60_000).unref();
}

export const relayHandlers = { tell_claude: send, claude_answer: answers };
export const relayDeclarations = (fn, param, context) => !mainManager(context) ? [] : [
    fn('tell_claude', 'מכין פקודה או בקשה לקלוד, שבונה ומתחזק את הקו. לשינויים ותוספות בקו שאין לך כלי בשבילם', { text: param('הבקשה במלואה, במילים של המנהל, עד 280 תווים') }, ['text']),
    fn('claude_answer', 'התשובה האחרונה של קלוד לפקודות שנמסרו')
];
export const relayGuide = (context) => mainManager(context) ? 'המנהל הראשי יכול להעביר מכאן פקודות לקלוד, שבונה את הקו. "תגיד לקלוד", "תעביר לקלוד" או "פקודה לקלוד": tell_claude, ואחרי שאישר את הנוסח manager_confirm. "מה קלוד ענה": claude_answer.' : '';
