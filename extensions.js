// סוגי השלוחות בימות המשיח וההגדרות העיקריות, לפי התיעוד בפורום הרשמי
export const TYPES = Object.fromEntries(`menu=תפריט
playfile=השמעת קבצים
record=הקלטות
confbridge=חדר ועידה או שידור חי
admin_login=כניסה לניהול
routing=ניתוב למספר טלפון
routing_time=ניתוב לטלפון לפי שעות
routing_yemot=מעבר למערכת אחרת של ימות
routing_1800=ניתוב למספרי 1800
routing_ip=ניתוב למחשב חיצוני
sip=חיוג לטלפון משרדי
go_to_folder=מעבר לשלוחה אחרת
go_to_folder_time=מעבר לשלוחות לפי שעות וימים
go_to_folder_date=מעבר לפי תאריך
go_to_folder_count=מעבר לפי כמות מאזינים
go_to_folder_from_list_all_information=מעבר לפי רשימה
template_filter=הפניה לפי רשימת תפוצה
access_filter=פילטר כניסה לפי זמנים
hangup=ניתוק השיחה
last_play=חזרה להשמעה האחרונה
voicemail_email=תא קולי עם העתק למייל
template_add_number=הרשמה לרשימת תפוצה
template_remove_number=הסרה מרשימת תפוצה
menu_star=תפריט כוכבית
menu_voice=תפריט בזיהוי דיבור
message_options_menu=הוראות הפעלה
oref_alerts=התראות צבע אדום
oref_alerts_quiet_wave=הגל השקט לאזעקות
zmanim=זמני היום
exchange_rates=שערי מטבע
play_and_return=השמעת הודעה אחת וחזרה
toplay_time=השמעה לפי תאריך
playfile_time=קובץ בשעה מתוזמנת
playdir_time=שידור חי מדומה
folder_play_random=השמעה אקראית
start_select_file=בחירת קובץ
phone_play_list=רשימות השמעה אישיות
daily_message=הודעה יומית מתחלפת
say_hour_and_minute=השמעת השעה
number_now_is=המספר כעת הוא
chapter_receive=חלוקת פרקי תהילים ודפים
chapter_receive_mishnayot_select=חלוקת משניות
tehillim_select_save_and_listen=בחירת פרק תהילים
study_tracking=מעקב לימודים
trivia_questions=טריוויה
examination=מבחן
examination_american=מבחן אמריקאי
seker=סקר
recording_and_entering_data=קבלת נתונים מהמתקשר
approval_number=חלוקת מספרי אישור
key_play_set_record_go_to_foldar=כניסה לפי מפתח
id_message=השמעת נתונים אישיים
id_list_message=השמעת הודעות ברצף
record_system_messages=הקלטת הודעות מערכת
add_id_to_list=הוספה לקובץ רשימה
remove_id_from_list=הסרה מקובץ רשימה
block_id_type=חסימת משתמש
private_did_customer=קבלת מספר אישי
private_did=שיחות ממספר אישי
points_say_total=השמעת ניקוד
points_save=הוספת ניקוד
points_edit=עריכת ניקוד למנהל
points_to_other_id=ניקוד למשתמש אחר
points_and_rating=ניקוד ודירוג עסק
coupon=חלוקת קופונים
tzintuk=צינתוקים והרשמה
queue=תור למענה אנושי
time_keeper=שעון נוכחות
tasks_report=דיווח משימות
yemot_dialer=ניהול קמפיין
yemot_dialer_campaign_list=רשימות לקמפיין
yemot_dialer_campaign_start=הפעלת קמפיין
sending_sms=שליחת SMS
sending_sms_and_return=שליחת SMS ומעבר
send_fax=שליחת פקס
recv_fax=קבלת פקס
stt_dir_all_file=תמלול קבצי קול
music_on_hold=מוזיקה בהמתנה
members_active=כמות חברים פעילים
say_amount_subscribers=כמות נרשמים
amount_incoming_phone_numbers=ספירת מתקשרים
counter_calculator=מונה ומחשבון
calculator_add_percentage=מחשבון אחוזים
limit_call_seconds=הגבלת אורך שיחה
checking_units=בדיקת יתרת יחידות
create_ivr2=פתיחת מערכת חדשה
open_wap_reseller_customer=פתיחת וואצאפפון
sale_products=הזמנת מוצרים
sale_seats=מכירת מושבים
nedarim_plus=סליקה בנדרים פלוס
pelecard=סליקה בפלאקארד
cardcom=סליקה בקרדקום
credit_card=סליקת אשראי
donation_campaign=קמפיין התרמה
donation_campaign_some_actions=קמפיין התרמה מורחב
fundraising=מעקב גיוס תרומות
nitoviya=ניתוביה
nitoviya_b_say_number=שמיעת מספר ניתוביה
api=חיבור לשרת חיצוני`.split('\n').map((line) => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));

const UNITS = 'סוג זה עשוי לחייב יחידות במערכת';
export const PAID = {
    routing: 'מחייב יחידה לכל דקת שיחה, לפי תיעוד ימות', routing_time: 'מחייב יחידות לפי דקות שיחה', queue: 'מחייב יחידות עבור השיחות לנציגים',
    ...Object.fromEntries(['menu_voice', 'sending_sms', 'sending_sms_and_return', 'send_fax', 'recv_fax', 'stt_dir_all_file', 'yemot_dialer', 'yemot_dialer_campaign_start', 'private_did', 'nitoviya', 'create_ivr2'].map((name) => [name, UNITS]))
};

// הגדרות שאפשר להוסיף לכל סוג
export const COMMON = `title=שם השלוחה כפי שיופיע באתר הניהול
password=1234 סיסמת כניסה לשלוחה. password=password_admin כניסה בסיסמת הניהול
password_error_goto=/5/8 או hangup, לאן לעבור אחרי סיסמה שגויה
white_list=yes רק מספרים שבקובץ WhiteList.ini. white_list_error_goto=/8 או hangup
black_list=yes חסימת מספרים שבקובץ BlackList.ini. black_list_error_goto=/1 או hangup
black_no_phone=yes חסימת שיחות חסויות. black_no_phone_goto=/1 או hangup
enter_id=yes יחד עם enter_id_type=phone זיהוי לפי טלפון`;

const TIMES = 'שעות.ימים.ימים בחודש.חודשים, מופרדים בנקודות, וכוכבית לכל זמן. ימים sun עד sat, חודשים jan עד dec';
export const DETAILS = {
    menu: `המתקשר מקיש מספר ועובר לשלוחה שבתוך התפריט. חובה הודעת תפריט: שלח text עם text_file=M1000. הודעת ברוכים הבאים: M0000
digits=2 מספר ספרות בשלוחות הפנימיות (אז השמות 01, 02)
timeout=7 שניות המתנה. attempts=5 כמה פעמים להשמיע. timeout_goto=/2 לאן לעבור כשלא הקישו
M1001_say=yes הודעה בהקשה שגויה
up=* מקש לעלייה שלב. root=8 מקש לתפריט הראשי. again=4 מקש לשמיעה חוזרת
hash_extension=yes / star_extension=yes סולמית או כוכבית כשלוחה בשם Hash או Star
menu_sequence=M0001,M0000,M1000 סדר ההשמעה`,
    playfile: `משמיע את הקבצים שבשלוחה. אפשר לשלוח text עם text_file=000 כדי שיוקרא טקסט. המספר הבא הוא 001
start=max מהחדש לישן (ברירת מחדל). start=min מהישן לחדש. start=select בחירת קובץ בהקשה
folder_to_play=1/2 השמעת קבצים משלוחה אחרת, בלי לוכסן בהתחלה
playfile_end_goto=/8 לאן לעבור בסיום
play_beep=no בלי צליל בין הקבצים. say_files_amount=yes הודעה על כמות הקבצים. say_length=yes אורך הקובץ
say_details_message=date,time,phone פרטי ההקלטה. say_details_message_first=yes לפני כל קובץ
last_play_tfr=yes שואל אם להמשיך מהמקום האחרון. last_play_auto=yes ממשיך לבד
random=1 סדר אקראי. after_play_010_go_to_folder=/5 מעבר אחרי קובץ מסוים`,
    record: `המתקשר משאיר הקלטה
folder_move=/7 השלוחה שבה יישמרו ההקלטות (ברירת מחדל: this_folder). כדי לשמוע אותן צריך שם שלוחת playfile, רצוי עם password
record_ok=# אישור מיידי בסולמית. say_record_number=no בלי הקראת מספר ההקלטה. say_record_menu=no בלי תפריט להקלטה נוספת
record_end_goto=/2 לאן לעבור בסיום. record_cancel_goto=/ לאן לעבור בביטול
hangup_insert_file=yes שומר גם אם המתקשר ניתק
option_record=3-5-60 שקט שמסיים, מינימום ומקסימום, בשניות
email_send=yes שליחה למייל. email_address=כתובת. email_title=נושא
record_end_run_tzintuk=yes יחד עם list_tzintuk=123 שולח צינתוק אחרי הקלטה`,
    confbridge: `חדר ועידה או שידור חי
conf_bridge_type=listen_all רק המנהל מדבר (ברירת מחדל). listen המאזינים מושתקים והמנהל שולט. broadcaster נפתח כשהמנהל נכנס, וכוכבית לדיבור. speech נפתח כשהמנהל נכנס וכולם מדברים. user האזנה בלי תפריט. admin כניסת המנהל, חובה עם password
conf_bridge_folder_to_play=8/8 החדר של שלוחה אחרת, בלי לוכסן בהתחלה. לשלוחת מנהל צריך לציין את שלוחת המאזינים
confbridge_live_no_goto=/1/2 לאן לעבור כשאין שידור. confbridge_end_goto=/8 או hangup בסיום
conf_bridge_record=no בלי הקלטה. folder_move=/2 היכן לשמור את ההקלטה`,
    routing: `routing_to_phone=0501234567 מספר היעד. או כמה מספרים לפי הסדר: routing1= , routing2=
routing_end_time=20 שניות צלצול. routing_end_goto=/8 לאן לעבור בסיום או באין מענה`,
    routing_time: `routing_time_1=0501234567.09:00-17:00.sun-thu.*.* הסדר: מספר.${TIMES}
routing_time_2= וכן הלאה. close_time_goto=/2 לאן לעבור מחוץ לשעות. routing_end_goto=/8 באין מענה`,
    routing_yemot: 'routing_yemot_number=0771234567 מספר מערכת היעד. בלי חיוב יחידות, לפי התיעוד',
    routing_1800: 'routing_1800=1800123456 מספר היעד. routing_1800_end_goto=/8 לאן לעבור בסיום',
    go_to_folder: 'go_to_folder=/1 השלוחה שאליה עוברים. / לשלוחה הראשית, .. לשלב אחד למעלה',
    go_to_folder_time: `go_to_folder_time_1=/1/1.09:00-17:00.*.*.* הסדר: שלוחת היעד.${TIMES}
go_to_folder_time_2= וכן הלאה, לכל טווח זמן`,
    access_filter: 'access_filter_yes_goto=/1 לאן לעבור כשהזמן מתאים. access_filter_no_goto=/2 כשאינו מתאים. access_filter_1=h.08:00-23:59.*.*.*.*. טווח הזמן',
    tzintuk: `רישום לרשימת צינתוקים או הפעלתה
list_tzintuk=123 מספר הרשימה, חובה
tzintuk_admin=yes שלוחת מנהל להפעלת הצינתוק, חובה עם password. run_tzintuk_automat=yes מפעיל מיד בכניסה, ולכן מסוכן בלי סיסמה
tzintuk_end=/2 או hangup לאן לעבור בסיום`,
    template_add_number: 'template_to_add=2 מספר רשימת התפוצה. end_goto=/ לאן לעבור. template_add_ok_no_say_number=yes בלי הקראת המספר',
    template_remove_number: 'template_to_remove=2 מספר רשימת התפוצה. end_goto=/ לאן לעבור. template_remove_no_ask=yes בלי שאלת אישור',
    chapter_receive: `חלוקת פרקים למתקשרים
receive_type=perek פרקי תהילים (ברירת מחדל). אפשר גם parash, sefer, gemara, mishnah, mishnah_perek, page
chapter_plus=2 כמה פרקים בכל שיחה. chapter=1 הפרק הבא לחלוקה. say_thilim=no בלי השמעת הפרק. say_chapter_complete=no בלי הודעה על מספר הסבבים
chapter_receive_end_goto=/8 לאן לעבור בסיום
ב-page חובה page_chapter_1_end=10 הדף האחרון בפרק הראשון, וכן page_chapter_2_end וכו'`,
    voicemail_email: `תא קולי ששולח עותק למייל
email_address=כתובת המייל. email_title=נושא. email_address2=כתובת נוספת
folder_move=5/7 שלוחה קיימת לשמירה, בלי לוכסן בהתחלה. record_ok=# אישור מיידי בסולמית
voicemail_email_end_goto=/6 לאן לעבור בסיום`,
    hangup: 'אין צורך בהגדרות נוספות',
    zmanim: 'אין צורך בהגדרות נוספות. המתקשר בוחר עיר, והמערכת זוכרת אותה לפעם הבאה',
    say_hour_and_minute: 'end_goto=/ לאן לעבור בסיום',
    admin_login: 'אין צורך בהגדרות נוספות. מבקש מהמתקשר את סיסמת הניהול',
    queue: 'מספרי הנציגים נכתבים בקובץ queue.ini בתוך השלוחה, באתר הניהול. מכאן אפשר להגדיר רק את הסוג',
    sip: 'account_dial_number=2 מספר חשבון ה-SIP. sip_timeout=20 שניות צלצול',
    api: 'api_link=כתובת השרת. api_url_post=yes. פרמטרים קבועים: api_add_0=שם=ערך'
};
