// פעולות ניהול נוחות במערכת של המתקשר: ביטול שינוי, העתקת שלוחה ואיתור עלויות. השמירה תמיד דרך yemot_save_extension, אחרי אישור
import { connected, folderOf, label, list, parse } from './admin.js';
import { requireApi } from './control.js';
import { scanCosts } from './costs.js';
import { PAID, TYPES } from './extensions.js';

const free = (settings) => { if (process.env.PAID_CALLS !== 'yes' && PAID[settings.type]) throw new Error('ההגדרות האלה הן של שלוחה שעולה יחידות, ולכן איני מגדיר אותה'); };
const describe = (settings) => `${TYPES[settings.type] ?? settings.type ?? 'סוג לא ידוע'}${settings.title ? ` בשם ${settings.title}` : ''}`;

function hold (context, folder, wanted, current) {
    if (!wanted.type) throw new Error('אין שם הגדרות של שלוחה');
    free(wanted);
    context.pending = { folder, wanted, current, replace: Boolean(current?.trim()), body: '', turn: context.turn };
}

async function undo ({ extension }, context) {
    const client = connected(context);
    const folder = folderOf(extension);
    const inside = await list(client, folder);
    const names = [...inside.files, ...inside.ini].map((file) => String(file.name ?? file)).filter((name) => /^backup-\d{14}\.ini$/.test(name)).sort();
    if (!names.length) throw new Error(`ב${label(folder)} אין גיבוי. גיבוי נשמר רק כשהעוזר משנה שלוחה שכבר היו בה הגדרות`);
    const name = names.at(-1);
    const [old, current] = await Promise.all([client.read(`ivr2:${folder}/${name}`), client.read(`ivr2:${folder}/ext.ini`)]);
    const wanted = parse(old);
    if (wanted.type === 'api' || parse(current).type === 'api') requireApi(context);
    hold(context, folder, wanted, current);
    const at = /(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)/.exec(name);
    return { saved: false, extension: label(folder), now: describe(parse(current)), will_return_to: describe(wanted), backup_from: `${at[3]}.${at[2]}.${at[1]} ${at[4]}:${at[5]}`, next: 'ספר למה חוזרים ומאיזה מועד, ושאל אם לשחזר. גם המצב הנוכחי יישמר בגיבוי. אחרי כן הפעל yemot_save_extension' };
}

async function copy ({ from, to }, context) {
    const client = connected(context);
    const [source, target] = [folderOf(from), folderOf(to)];
    if (source === target || !target) throw new Error('צריך שלוחת יעד אחרת, שאינה השלוחה הראשית');
    const [text, current] = await Promise.all([client.read(`ivr2:${source}/ext.ini`), client.read(`ivr2:${target}/ext.ini`)]);
    if (!text?.trim()) throw new Error(`ב${label(source)} אין הגדרות להעתיק`);
    const wanted = parse(text);
    if (wanted.type === 'api') requireApi(context);
    hold(context, target, wanted, current);
    return { saved: false, copy: describe(wanted), from: label(source), to: label(target), ...(current?.trim() ? { must_say_first: `${label(target)} כבר תפוסה: ${describe(parse(current))}. ההגדרות שלה יוחלפו, ויישמר גיבוי.` } : {}), next: 'ציין שמועתקות ההגדרות בלבד, בלי ההקלטות ובלי השלוחות הפנימיות. שאל אם להעתיק, ואחרי כן הפעל yemot_save_extension' };
}

async function costs (args, context) {
    const client = connected(context);
    context.live?.busy?.(90_000);
    try {
        const { seen, found } = await scanCosts(client, 120);
        const paid = found.filter((item) => item.kind === 'paid');
        const servers = found.filter((item) => item.kind === 'api');
        return { checked: seen, may_cost_units: paid.map(({ folder, type, title }) => `${label(folder)}: ${type}${title ? `, ${title}` : ''}`).slice(0, 30), outside_servers: servers.length, note: 'שלוחות שמחוברות לשרת חיצוני עלולות להשתמש בזיהוי הדיבור של ימות, שעולה יחידות, ואי אפשר לדעת זאת מההגדרות. זה רק דוח, ודבר לא השתנה. אמור כמה נמצאו והקרא עד חמש' };
    } finally { context.live?.busy?.(0); }
}

export const manageHandlers = { yemot_undo_change: undo, yemot_copy_extension: copy, yemot_find_costs: costs };
export const manageDeclarations = (fn, param) => process.env.YEMOT_SETUP === 'no' ? [] : [
    fn('yemot_undo_change', 'מחזיר שלוחה להגדרות שלפני השינוי האחרון של העוזר, מתוך הגיבוי. אינו שומר', { extension: param('מספר השלוחה') }, ['extension']),
    fn('yemot_copy_extension', 'מעתיק הגדרות משלוחה לשלוחה אחרת באותה מערכת. אינו שומר', { from: param('שלוחת המקור'), to: param('שלוחת היעד') }, ['from', 'to']),
    fn('yemot_find_costs', 'בודק אילו שלוחות במערכת עלולות לעלות יחידות. קריאה בלבד, אחרי כניסה')
];
