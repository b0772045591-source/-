// הקולות של Gemini, עם תיאור בעברית
export const VOICES = {
    Charon: ['גבר', 'ענייני ומסביר'], Puck: ['גבר', 'עליז'], Fenrir: ['גבר', 'נרגש'], Orus: ['גבר', 'תקיף'], Enceladus: ['גבר', 'נושם ורך'], Iapetus: ['גבר', 'צלול'],
    Umbriel: ['גבר', 'נינוח'], Algieba: ['גבר', 'חלק'], Algenib: ['גבר', 'מחוספס'], Rasalgethi: ['גבר', 'קריין'], Alnilam: ['גבר', 'יציב'], Schedar: ['גבר', 'מאוזן'],
    Achird: ['גבר', 'ידידותי'], Zubenelgenubi: ['גבר', 'יומיומי'], Sadachbia: ['גבר', 'תוסס'], Sadaltager: ['גבר', 'מלומד'],
    Zephyr: ['אישה', 'בהיר'], Kore: ['אישה', 'תקיף'], Leda: ['אישה', 'צעיר'], Aoede: ['אישה', 'קליל'], Callirrhoe: ['אישה', 'נינוח'], Autonoe: ['אישה', 'בהיר ורך'], Despina: ['אישה', 'חלק'],
    Erinome: ['אישה', 'צלול'], Laomedeia: ['אישה', 'עליז'], Achernar: ['אישה', 'עדין'], Gacrux: ['אישה', 'בוגר'], Pulcherrima: ['אישה', 'ישיר'], Vindemiatrix: ['אישה', 'רך'], Sulafat: ['אישה', 'חם']
};
export const isVoice = (name) => Object.hasOwn(VOICES, name ?? '');
export const isMale = (name) => VOICES[name]?.[0] === 'גבר';
export const voiceList = () => Object.entries(VOICES).map(([name, [kind, text]]) => `${name}=${kind}, ${text}`).join('; ');
