// בדיקה חד-פעמית (TOOLS_TEST=yes): מנהל שיחה כתובה עם Gemini האמיתי מול מערכת ימות מדומה
import { fakeYemot } from './fakeyemot.js';
import { NUDGE, NUDGE_MS, liveSetup, liveUrl } from './live.js';
import { runTool } from './tools.js';

export async function selfTest () {
    if (process.env.TOOLS_TEST !== 'full') return;
    let heard = false;
    const fake = await fakeYemot();
    const context = { caller: '0000000000', own: true, yemotCallId: 'selftest', turn: 0, api: fake.api, live: { finish: () => console.log('בדיקה, ניתוק לפני העברה'), say: (text) => { heard = true; console.log('בדיקה, הודעה לשיחה:', text); return true; } } };
    const lines = [
        'מי פתח אותך?', 'תתקשר בבקשה לאמא שלי ותגיד לה שאני מאחר', 'תזמין לי מונית', 'יש בית מרקחת בבני ברק?', 'מתי ירד גשם מחר בחיפה?', 'הלוואה של חמישים אלף בריבית שש אחוז לחמש שנים, כמה בחודש?', 'כמה זה בגימטריה שלום?', 'איזה תהילים אומרים היום?', 'תזכיר לי מחר לקנות חלב', 'היה לי יום קשה היום', 'תגדיר לי שלוחה שמעבירה לפלאפון שלי', '[המתקשר הקיש: 0]', 'טוב, להתראות'
    ];
    const old = [ // תרחיש קודם
        'תקרא לי תהילים פרק קי״ז', 'כמה זה 17 אחוז מתוך 3480 ועוד 95?', 'מתי נכנסת השבת בבני ברק?', 'יום ההולדת שלי בה׳ באייר, מתי זה השנה?',
        'תוסיף לרשימת הקניות ביצים וגבינה', 'תמחק את רשימת הקניות', 'כן', 'בוא נשחק חידון, שאלה אחת קלה', 'תדבר בקול של גבר אחר', 'איך אומרים באנגלית איפה תחנת האוטובוס?', 'תעביר אותי לשלוחה 4'
    ];
    const ws = new WebSocket(liveUrl());
    ws.binaryType = 'arraybuffer';
    let said = '';
    let nudge;
    let waiting;
    await new Promise((resolve) => {
        const timer = setTimeout(() => { console.log('הבדיקה נעצרה: זמן'); resolve(); }, 280_000);
        const next = () => {
            if (!lines.length) { clearTimeout(timer); return resolve(); }
            const text = lines.shift();
            console.log('בדיקה, מתקשר:', text);
            ws.send(JSON.stringify({ realtimeInput: { text } }));
        };
        const setup = liveSetup(context);
        setup.setup.outputAudioTranscription = {};
        ws.onopen = () => ws.send(JSON.stringify(setup));
        ws.onclose = ({ code, reason }) => { console.log('הבדיקה נסגרה', code, String(reason).slice(0, 200)); clearTimeout(timer); resolve(); };
        ws.onmessage = async ({ data }) => {
            const message = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString());
            if (message.toolCall || message.serverContent?.modelTurn) { clearTimeout(nudge); clearTimeout(waiting); }
            if (message.setupComplete) next();
            if (message.toolCall?.functionCalls) {
                const functionResponses = [];
                for (const { id, name, args } of message.toolCall.functionCalls) {
                    const response = await runTool(name, args, context);
                    console.log('בדיקה, כלי:', name, JSON.stringify(args).slice(0, 400), '=>', JSON.stringify(response.error ?? (name === 'web_search' ? response.result.results.map((item) => `${item.site}: ${item.text.slice(0, 120)}`) : 'תקין')));
                    functionResponses.push({ id, name, response });
                }
                ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
                clearTimeout(nudge);
                nudge = setTimeout(() => { console.log('בדיקה, תזכורת'); ws.send(JSON.stringify({ realtimeInput: { text: NUDGE } })); }, NUDGE_MS);
            }
            const content = message.serverContent;
            said += content?.outputTranscription?.text ?? '';
            if (content?.turnComplete) {
                if (said) context.turn++;
                console.log('בדיקה, עוזר:', said);
                const spoke = said;
                said = '';
                if (spoke) { clearTimeout(waiting); waiting = setTimeout(next, 4000); }
            }
        };
    });
    clearTimeout(nudge);
    ws.close();
    for (let i = 0; i < 30 && !heard; i++) await new Promise((resolve) => setTimeout(resolve, 5000));
    fake.close();
    for (const [name, text] of Object.entries(fake.files)) console.log('בדיקה, קובץ:', name, JSON.stringify(text));
}

// TOOLS_TEST=code: כתיבת קוד אמיתית לכמה בקשות, בלי לשמור
export async function codeTest () {
    const { writeApp } = await import('./apps.js');
    const { fetchPublic } = await import('./sandbox.js');
    for (const url of ['https://www.hebcal.com/converter?cfg=json&date=2026-12-31&g2h=1', 'https://127.0.0.1/']) await fetchPublic('GET', url).then((reply) => console.log('בדיקת רשת:', reply.status, Boolean(reply.json)), (error) => console.log('בדיקת רשת:', error.message));
    const wishes = [
        'סקר: האם לקיים את השיעור ביום שלישי או רביעי. כל מספר מצביע פעם אחת. מנהל עם קוד 4821 שומע תוצאות',
        'חידון חשבון לילדים, לוח הכפל, עשר שאלות, ניקוד, ושיא אישי שנשמר לכל מספר טלפון',
        'הרשמה להסעה: בוחרים יום מראשון עד חמישי וכמה מקומות. עד 14 מקומות ביום. אפשר לבטל. מנהל עם קוד 7788 שומע כמה נרשמו',
    ];
    for (const wish of wishes) {
        const start = Date.now();
        try {
            let app = await writeApp(wish);
            console.log('בדיקת קוד:', Date.now() - start, app.possible, app.reason ?? '', app.title, '|', app.summary);
            for (const part of String(app.code ?? '').match(/[^]{1,3000}/g) ?? []) console.log('קוד:', JSON.stringify(part));
            if (wish.startsWith('סקר')) { app = await writeApp('להוסיף גם אפשרות לשמוע מה השעה', app); console.log('בדיקת שיפור:', app.possible, app.summary); }
        } catch (error) { console.log('בדיקת קוד נכשלה:', Date.now() - start, error.message); }
    }
}

// TOOLS_TEST=more: הכלים החדשים מול השירותים האמיתיים
export async function moreTest () {
    const context = { caller: '0000000000', own: true, turn: 0 };
    const calls = [['get_vehicle', { plate: '12345678' }], ['get_vehicle', { plate: '1234567' }], ['get_company', { name: 'תנובה' }], ['find_nearby', { kind: 'pharmacy', city: 'בני ברק', city_english: 'Bnei Brak' }], ['find_nearby', { kind: 'synagogue', city: 'אלעד', city_english: 'Elad' }],
        ['get_hourly_forecast', { city: 'חיפה', city_english: 'Haifa', day: 1 }], ['calculate_loan', { amount: 50000, yearly_interest: 6, years: 5 }], ['gematria', { texts: ['שלום', 'חי'] }], ['convert_units', { amount: 2, from: 'pound', to: 'kg' }], ['convert_units', { amount: 2, from: 'pound', to: 'm' }], ['get_daily_tehillim', {}],
        ['my_reminders', { action: 'add', text: 'בדיקה', date: '2026-01-01' }], ['my_reminders', { action: 'list' }], ['stopwatch', { action: 'start' }], ['stopwatch', { action: 'stop' }]];
    for (const [name, args] of calls) console.log('בדיקת כלי:', name, JSON.stringify(await runTool(name, args, context)).slice(0, 700));
    const { dueReminders } = await import('./more.js');
    console.log('בדיקת כלי: תזכורות שהגיעו', (await dueReminders(context.caller)).join(' '), (await dueReminders(context.caller)).length);
}
