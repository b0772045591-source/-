// בדיקה חד-פעמית (TOOLS_TEST=yes): מנהל שיחה כתובה עם Gemini האמיתי מול מערכת ימות מדומה
import { fakeYemot } from './fakeyemot.js';
import { NUDGE, NUDGE_MS, liveSetup, liveUrl } from './live.js';
import { runTool } from './tools.js';

export async function selfTest () {
    for (const [name, args] of [['convert_currency', { amount: 100, from: 'USD' }], ['get_shabbat_times', { city: 'ירושלים' }], ['get_jewish_calendar', { days: 5 }], ['convert_date', { date: '2027-01-01' }], ['convert_date', { hebrew_day: 15, hebrew_month: 'Nisan' }],
        ['read_source', { reference: 'Psalms 20' }], ['read_source', { reference: 'Berakhot 2a' }], ['read_source', { reference: 'Jerusalem Talmud Berakhot 1:1' }], ['read_source', { reference: 'Mishneh Torah, Torah Study 1:1' }], ['read_source', { reference: 'Shulchan Arukh, Orach Chayim 1:1' }], ['read_source', { reference: 'Rashi on Genesis 1:1' }],
        ['get_route', { from: 'ירושלים', to: 'חיפה' }], ['get_world_time', { city: 'ניו יורק', city_english: 'New York', country: 'US' }], ['get_flight', { number: 'LY1' }], ['get_flight', { number: 'LY315' }]]) {
        console.log('בדיקה, כלי:', name, JSON.stringify(args), '=>', JSON.stringify(await runTool(name, args, {})).slice(0, 650));
    }
    const real = { own: true, caller: '0000000000' };
    for (const args of [{ action: 'add', list: 'קניות', items: ['חלב', 'לחם'] }, { action: 'read', list: 'קניות' }, { action: 'remove', list: 'קניות', items: ['חלב'] }, { action: 'clear', list: 'קניות' }, { action: 'names' }]) console.log('בדיקה, רשימה:', JSON.stringify(await runTool('my_lists', args, real)));
    if (process.env.TOOLS_TEST !== 'full') return;
    let heard = false;
    const fake = await fakeYemot();
    const context = { caller: process.env.CALL_PHONES?.split(',')[0] ?? 'בדיקה', own: true, turn: 0, api: fake.api, live: { say: (text) => { heard = true; console.log('בדיקה, הודעה לשיחה:', text); return true; } } };
    const lines = [
        'מספר המערכת 0771234567 והסיסמה 482915', 'תיצור בשלוחה 8 שלוחת API שמקישים בה 1 לשעה, 2 למזג האוויר בירושלים, ו-3 לשאול את הבינה המלאכותית טיפ יומי לסדר בבית', 'כן, תשמור',
        'תכין לי בשלוחה 5 ברכת יום הולדת קצרה לסבא אברהם, קריינות בקול של גבר, חצי דקה', 'כן, תתחיל', 'תודה, אני ממתין', 'מה מזג האוויר בחיפה?', 'תודה'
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
