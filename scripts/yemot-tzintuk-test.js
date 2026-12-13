// שליחת צינתוק בדיקה לחלון אחד — לפני שבונים על המתזמן שרץ לבד בלילה.
//
// הרצה:
//   YEMOT_API_TOKEN="<...>" YEMOT_TZINTUK_CALLER_ID="04..." YEMOT_TZINTUK_LISTS="1=101" \
//     node scripts/yemot-tzintuk-test.js 1
//
// מה זה עושה: קורא RunTzintuk עם phones="tzl:<list>" — בדיוק אותה קריאה
// שהמתזמן עושה, ולכן מה שנבדק כאן הוא מה שירים בפועל.
//
// אין כאן קריסה אם היחידות אפסיות: ימות מחזיר responseStatus=OK גם כשלא
// בוצעה אף שיחה, ולכן הסקריפט מדפיס את callsCount — אם הוא 0, הרשימה ריקה
// (אין נרשמות) ולא בהכרח שהצינתוק נכשל.

const yemotOutbound = require('../services/yemotOutbound');

async function main() {
  const slot = Number(process.argv[2]);
  if (!Number.isInteger(slot) || slot < 1 || slot > yemotOutbound.SLOT_COUNT) {
    console.error(`יש להעביר מספר חלון בין 1 ל-${yemotOutbound.SLOT_COUNT}.`);
    process.exitCode = 1;
    return;
  }

  if (!yemotOutbound.isEnabled()) {
    console.error('הצינתוק אינו מוגדר: חסרים YEMOT_API_TOKEN או YEMOT_TZINTUK_CALLER_ID (או ש-YEMOT_TZINTUK_ENABLED אינו true).');
    process.exitCode = 1;
    return;
  }

  const listId = yemotOutbound.listIdForSlot(slot);
  if (!listId) {
    console.error(`אין רשימה מוגדרת לחלון ${slot}. מוגדר כרגע: ${yemotOutbound.configuredSlots().join(', ') || 'כלום'}.`);
    process.exitCode = 1;
    return;
  }

  console.log(`שולח צינתוק לרשימה ${listId} (חלון ${slot})...`);
  const result = await yemotOutbound.sendListTzintuk(slot);
  console.log(result.ok ? 'תשובה:' : 'כשל:', result.detail);
  if (!result.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error('שגיאה כללית:', err.message);
  process.exitCode = 1;
});
