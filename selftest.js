// בדיקה חד-פעמית (TOOLS_TEST=yes): מנהל שיחה כתובה עם Gemini האמיתי מול מערכת ימות מדומה
import { fakeYemot } from './fakeyemot.js';
import { NUDGE, NUDGE_MS, liveSetup, liveUrl } from './live.js';
import { runTool } from './tools.js';

export async function selfTest () {
    const { design } = await import('./flow.js');
    for (const text of ['מקישים 1 לשעה, 2 למזג האוויר בירושלים, 3 לטיפ יומי מהבינה המלאכותית לסדר בבית', 'שלוחה שמבקשת להקיש מספר תחנת אוטובוס ואומרת מתי הקווים הקרובים, ואז מאפשרת תחנה נוספת', 'חידון חשבון לילדים: שלוש שאלות, אומר אם צדקו, ובסוף עובר לשלוחה 3', 'שלוחה ששומרת הזמנות ושולחת לי למייל']) {
        const start = Date.now();
        await design(text).then((plan) => console.log('בדיקה, תכנון:', Date.now() - start, JSON.stringify(plan.flow ?? plan.reason)), (error) => console.log('בדיקה, תכנון נכשל:', error.message));
    }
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
