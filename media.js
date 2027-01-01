// הכנת שירים, פודקאסטים וקריינות והעלאתם לשלוחה במערכת של המתקשר
import { STYLES, join, toWav, withMusic } from './audio.js';
import { connected, folderOf, label, list, parse } from './admin.js';
import { readAloud, writeJson } from './gemini.js';
import { clean } from './yemot.js';
import { leaveNote } from './calls.js';
import { isMale, isVoice, VOICES } from './voices.js';

export const KINDS = {
    song: { title: 'שיר', ideas: 'שיר יום הולדת אישי, שיר לחתן או לבר מצווה, שיר תודה להורים או לרב, שיר לשבת ולחג, שיר ערש, שיר עידוד, שיר מצחיק ונקי לילדים, שיר פרסומת לעסק או לקו' },
    podcast: { title: 'פודקאסט', ideas: 'שיחה בין שני מגישים על היסטוריה, טבע ובעלי חיים, המצאות, מקומות בעולם, בריאות וחיסכון בבית, חינוך, עצות לעסק קטן, סיפור בהמשכים, ראיון דמיוני עם בעל מקצוע' },
    narration: { title: 'קריינות', ideas: 'סיפור לילדים, סיפור מתח נקי, הודעת פתיחה לקו, מודעה או פרסומת, ברכה אישית, הדרכה, חידון עם תשובות' }
};
const RULES = `הקהל שומר תורה ומצוות. כתוב בעברית תקנית, נקייה ומכובדת, שנעים לשמוע בטלפון. התוכן מקורי לגמרי, ולא העתקה או חיקוי של שיר, ספר או תוכנית קיימים.
בלי תוכן לא צנוע, רכילות, אלימות קשה, פוליטיקה, בידור חילוני או דתות אחרות, ובלי פגיעה באדם או התחזות לאדם אמיתי.
אל תפסוק הלכה, ואל תמציא מקורות תורניים, ציטוטים או מעשים על אנשים אמיתיים. עובדות: רק מה שאתה בטוח בו.
אם הבקשה אינה מתאימה, החזר refused=true, וב-reason הסבר במשפט אחד מה בדיוק לא מתאים ואיך אפשר לשנות את הבקשה. אל תסרב לבקשה תמימה רק כי היא קצרה או מצחיקה. בלי סימני עיצוב, אימוג'י או קישורים, ומספרים כתובים במילים.`;

const STRING = { type: 'STRING' };
const day = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
let usage = { day: '', total: 0, callers: new Map() };
let running = 0;

async function prepare ({ kind, topic, style, minutes, extension, voice, second_voice: second }, context) {
    const client = connected(context);
    if (!KINDS[kind]) throw new Error('הסוגים האפשריים: song, podcast, narration');
    const subject = clean(String(topic ?? '').trim()).slice(0, 1500);
    if (!subject) throw new Error('חסר נושא');
    const folder = folderOf(extension);
    if (!folder) throw new Error('צריך לבחור שלוחה פנימית, ולא את השלוחה הראשית');
    const settings = parse(await client.read(`ivr2:${folder}/ext.ini`));
    if (settings.type && settings.type !== 'playfile') throw new Error(`${label(folder)} משמשת לדבר אחר. צריך שלוחה פנויה או שלוחה של השמעת קבצים`);
    const first = isVoice(voice) && (kind !== 'song' || isMale(voice)) ? voice : 'Charon';
    const other = isVoice(second) && second !== first ? second : first === 'Achird' ? 'Charon' : 'Achird';
    const length = Math.min(kind === 'song' ? 2 : 6, Math.max(1, Number(minutes) || (kind === 'song' ? 1 : 3)));
    context.media = { client, kind, subject, folder, style: STYLES[style] ? style : 'calm', first, other, length, isNew: !settings.type, turn: context.turn };
    return {
        started: false,
        will_create: `${KINDS[kind].title} בנושא: ${subject.slice(0, 200)}`,
        length: `בערך ${length} דקות`,
        voices: kind === 'podcast' ? [first, other].map((name) => VOICES[name].join(', ')) : VOICES[first].join(', '),
        ...(kind === 'song' ? { music: STYLES[context.media.style].title, must_say: 'השיר הוא מילים מקוריות בדקלום קצבי עם ליווי מוזיקלי, ולא שירה של זמר' } : {}),
        destination: `${label(folder)}, כקובץ חדש. קבצים קיימים לא יימחקו`,
        next: 'עוד לא התחיל. סכם למתקשר במשפט או שניים, כולל must_say אם יש, ושאל אם להתחיל. אחרי שיענה כן הפעל start_audio'
    };
}

async function start (args, context) {
    const job = context.media;
    if (!job) throw new Error('אין הזמנה שממתינה. הפעל קודם prepare_audio');
    if (context.turn <= job.turn) throw new Error('המתקשר עוד לא אישר. סכם לו וחכה לתשובה');
    if (usage.day !== day()) usage = { day: day(), total: 0, callers: new Map() };
    const mine = usage.callers.get(context.caller) ?? 0;
    if (mine >= 6 || usage.total >= 20) throw new Error('הגענו למספר היצירות היומי. אפשר להמשיך מחר');
    if (running >= 2) throw new Error('כרגע מכינים יצירות אחרות. אפשר לנסות שוב בעוד כמה דקות');
    context.media = null;
    usage.callers.set(context.caller, mine + 1);
    usage.total++;
    running++;
    const live = context.live;
    live?.busy?.(8 * 60_000);
    // מי שניתק בינתיים ישמע על כך בשיחה הבאה שלו
    const tell = (message, note) => { if (!live?.say(message) && context.own) leaveNote(context.caller, note); };
    create(job).then(
        (name) => tell(`[הודעת מערכת: היצירה מוכנה ונשמרה ב${label(job.folder)}, קובץ ${name}. ספר למתקשר בקצרה]`, `${KINDS[job.kind].title} שהזמנת מוכן, ומחכה ב${label(job.folder)}, קובץ ${name}`),
        (error) => {
            console.error('[יצירה] נכשלה:', clean(error.message));
            usage.total--;
            usage.callers.set(context.caller, Math.max(0, (usage.callers.get(context.caller) ?? 1) - 1));
            tell(`[הודעת מערכת: הכנת היצירה נכשלה: ${error.public ?? 'תקלה בשירות'}. הסבר למתקשר את הסיבה והצע ניסוח או נושא אחר]`, `הכנת ${KINDS[job.kind].title} שהזמנת לא הצליחה: ${error.public ?? 'תקלה בשירות'}. אפשר לבקש שוב`);
        }
    ).finally(() => { running--; live?.busy?.(0); });
    return { started: true, next: `אמור שההכנה התחילה ותימשך כמה דקות, ושאפשר להמשיך לדבר או לנתק. בסיום הקובץ יחכה ב${label(job.folder)}` };
}

export async function compose (job) {
    const words = Math.round(job.length * 125);
    if (job.kind === 'song') {
        const text = await writeJson(`אתה כותב מילים לשירים. ${RULES}\nכתוב שיר בחרוזים ובמשקל קצבי אחיד: בתים קצרים של ארבע שורות ופזמון שחוזר. כל בית הוא מחרוזת אחת, והשורות מופרדות בפסיקים.`,
            `נושא: ${job.subject}\nסגנון: ${STYLES[job.style].title}\nמספר בתים כולל הפזמונים: ${job.length > 1 ? 7 : 5}`,
            { type: 'OBJECT', properties: { refused: { type: 'BOOLEAN' }, reason: STRING, title: STRING, stanzas: { type: 'ARRAY', items: STRING } }, required: ['refused', 'title', 'stanzas'] });
        check(text, text.stanzas);
        const audio = await readAloud(text.stanzas.slice(0, 9).map((stanza) => ({ voice: job.first, text: stanza })), `דקלם את הבית כמו שיר, במקצב ברור וקבוע, ברגש, בסגנון ${STYLES[job.style].title}.`);
        return { title: text.title, samples: await withMusic(audio, job.style) };
    }
    if (job.kind === 'podcast') {
        const text = await writeJson(`אתה עורך פודקאסטים. ${RULES}\nכתוב שיחה טבעית ומעניינת בין שני מגישים, 1 ו-2, שמתחלפים. בתחילה אמרו שזו תוכנית שהוכנה בבינה מלאכותית. פתיחה מסקרנת, דוגמאות, שאלות ותשובות וסיכום. כל קטע עד ארבעה משפטים.`,
            `נושא: ${job.subject}\nאורך: בערך ${words} מילים בסך הכול`,
            { type: 'OBJECT', properties: { refused: { type: 'BOOLEAN' }, reason: STRING, title: STRING, turns: { type: 'ARRAY', items: { type: 'OBJECT', properties: { speaker: { type: 'INTEGER' }, text: STRING }, required: ['speaker', 'text'] } } }, required: ['refused', 'title', 'turns'] });
        check(text, text.turns);
        const audio = await readAloud(text.turns.slice(0, 60).map((turn) => ({ voice: turn.speaker === 2 ? job.other : job.first, text: turn.text })), 'דבר כמו מגיש בפודקאסט, בטבעיות ובעניין.');
        return { title: text.title, samples: await opening(join(audio, 280), job.style) };
    }
    const text = await writeJson(`אתה כותב לקריינות. ${RULES}\nכתוב טקסט לקריינות בקול אחד, מחולק לקטעים של עד חמישה משפטים. אם המתקשר מסר נוסח מדויק, השתמש בו.`,
        `בקשה: ${job.subject}\nאורך: בערך ${words} מילים, או פחות אם הבקשה קצרה כמו הודעה או ברכה`,
        { type: 'OBJECT', properties: { refused: { type: 'BOOLEAN' }, reason: STRING, title: STRING, parts: { type: 'ARRAY', items: STRING } }, required: ['refused', 'title', 'parts'] });
    check(text, text.parts);
    const audio = await readAloud(text.parts.slice(0, 40).map((part) => ({ voice: job.first, text: part })), 'הקרא בקריינות נעימה, ברורה ומלאת הבעה.');
    return { title: text.title, samples: join(audio, 450) };
}

function check (text, parts) {
    if (text.refused) throw Object.assign(new Error('הבקשה לא מתאימה'), { public: `הבקשה לא התאימה. הסיבה: ${clean(text.reason || 'התוכן אינו מתאים לקו').slice(0, 200)}` });
    if (!parts?.length) throw new Error('לא נכתב תוכן');
}

// מוזיקת פתיחה וסיום קצרה סביב הדיבור
async function opening (voice, style) {
    const before = await withMusic([], style, { intro: 2, gap: 0, outro: 1 });
    const out = new Float32Array(before.length * 2 + voice.length + 1600);
    out.set(before, 0);
    out.set(voice, before.length + 800);
    out.set(before, before.length + voice.length + 1600);
    return out;
}

async function create (job) {
    const begin = Date.now();
    const { title, samples } = await compose(job);
    const wav = toWav(samples);
    // מחפשים מספר פנוי רק עכשיו, כי ייתכן שנוספו קבצים בינתיים
    const taken = (await list(job.client, job.folder)).files.map((file) => Number(/^(\d+)\./.exec(file.name)?.[1])).filter(Number.isFinite);
    const name = String(taken.length ? Math.max(...taken) + 1 : 0).padStart(3, '0');
    if (job.isNew) await job.client.command('UpdateExtension', { path: `ivr2:${job.folder}`, type: 'playfile', title: clean(title).slice(0, 60) });
    await job.client.upload(`${job.folder}/${name}.wav`, wav);
    console.log(`[יצירה] ${job.kind} מוכן: ${Math.round(samples.length / 8000)} שניות קול, ${Math.round((Date.now() - begin) / 1000)} שניות הכנה`);
    return name;
}

export const mediaHandlers = { prepare_audio: prepare, start_audio: start };
export const mediaDeclarations = (fn, param) => [
    fn('prepare_audio', 'מכין הזמנה של שיר, פודקאסט או קריינות לשלוחה במערכת של המתקשר. דורש כניסה קודמת ב-yemot_login. אינו מתחיל', {
        kind: param('song, podcast או narration'), topic: param('הנושא וכל הפרטים שהמתקשר ביקש: שמות, אירוע, קהל, נוסח מדויק'),
        extension: param('מספר השלוחה, לדוגמה 5 או 5/2'), style: param(`סגנון הליווי: ${Object.entries(STYLES).map(([name, item]) => `${name}=${item.title}`).join(', ')}`),
        minutes: param('אורך בדקות, שיר עד 2 ואחרים עד 6', 'NUMBER'), voice: param('שם הקול באנגלית מרשימת הקולות'), second_voice: param('הקול של המגיש השני בפודקאסט')
    }, ['kind', 'topic', 'extension']),
    fn('start_audio', 'מתחיל להכין את היצירה, רק אחרי שהמתקשר שמע את הסיכום ואמר כן')
];
export const mediaGuide = () => `אתה יכול להכין למתקשר שיר, פודקאסט או קריינות ולהעלות לשלוחה במערכת שלו. אם לא ביקש משהו מסוים, הצע לו שלוש או ארבע אפשרויות: ${Object.values(KINDS).map((item) => `${item.title}: ${item.ideas}`).join('. ')}.
לפני הכנה צריך כניסה למערכת עם yemot_login ומספר שלוחה. שאל על הנושא, הסגנון והקול, שאלה אחת בכל פעם, והפעל prepare_audio. בשירים הקול הוא של גבר.`;
