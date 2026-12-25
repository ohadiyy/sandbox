# AI Falling Sand Sandbox (Android APK, Kotlin + Sandboxed JS)

אפליקציית Falling Sand לטאבלט אנדרואיד (לרוחב, Landscape / DeX) עם מנוע סימולציה מהיר ב-HTML5 Canvas,
36 חומרי בסיס, ויוצר אלמנטים מבוסס AI שמזריק קוד JavaScript מבודד בזמן אמת — בלי הפעלה מחדש ובלי בנייה חיצונית.

## ארכיטקטורה

| שכבה | תפקיד |
|---|---|
| `MainActivity.kt` | מסך מלא לרוחב, WebView שנטען מ-`assets/engine`, חסימת ניווט ורשת ברמת WebView |
| `web/EngineBridge.kt` | גשר JS בטוח: הגדרות, בקשת AI, שמירת Creations, צילום מסך |
| `ai/AiClient.kt` | OkHttp ל-API תואם OpenAI עם streaming (חושב/כותב בזמן אמת), ללא timeout כולל, watchdog 120s אם אין שום פלט, ברירת מחדל NVIDIA Nemotron 3.5 Super, פרומפט סכימה + דוגמאות מאומתות |
| `security/SecretStore.kt` | מפתח API מוצפן AES/GCM במפתח Android Keystore |
| `data/*.kt` | Room: שמירת כל אלמנטי ה-AI (`sandbox.db`) |
| `assets/engine/elements.js` | 36 חומרי הבסיס + קטגוריות + צבעים |
| `assets/engine/engine.js` | סימולציה על `Uint16Array`, פיזיקה, תגובות, טמפרטורה, API לאלמנטים מותאמים, מפסק זרם |
| `assets/engine/sandbox.js` | קימפול `stepCode`, הגנת לולאות (`__tick`), Dry-Run 40 פריימים, סינון `iconSvg` |
| `assets/engine/app.js` | מנוע רינדור (60FPS, זוהר), סרגל כלים, Creations, זרימת AI + תיקון אוטומטי, גלריה/עריכת קוד |

## בטיחות

- ה-WebView חסום לרשת: `allowFileAccess=false`, `shouldInterceptRequest` מחזיר 403 לכל בקשה שאינה `file:///android_asset/engine/...`, וניווט החוצה נחסם.
- ה-HTML כולל CSP נוקשה: `connect-src 'none'` (אין `fetch`/`XHR`), `frame-src 'none'`, `worker-src 'none'`, `object-src 'none'`.
- מפתח ה-API לא עובר ל-JS. כל קריאות ה-AI נעשות ב-Kotlin.
- כל `stepCode` רץ בעטיפה עם `try/catch`, מכסת 250 פעולות API לפריים ותקציב זמן. חריגה משהה את האלמנט ומאפשרת "תקן עם AI".
- לולאות (`for`/`while`) עוברות אינסטרומנטציה עם `__tick()` שעוצר לולאות אינסופיות.
- לפני הזרקה: Dry-Run על לוח ניסוי (קיר, חול, מים, עץ, אש) ל-40 פריימים + תיקון אוטומטי עד 2 ניסיונות.
- `iconSvg` עובר סינון: הסרת `<script>`, `<foreignObject>`, `on*`, `javascript:` וכל תג לא מותר.

## בנייה עם GitHub Actions

Workflow: `.github/workflows/build.yml` — מריץ קודם בדיקות JS (`node tools/test.mjs`) ואז בונה APK חתום.

Secrets נדרשים לחתימה קבועה (Settings → Secrets and variables → Actions):

| Secret | תוכן |
|---|---|
| `KEYSTORE_BASE64` | `base64 -w0 release.keystore` |
| `KEYSTORE_PASSWORD` | סיסמת ה-keystore |
| `KEY_ALIAS` | שם המפתח (למשל `sandbox`) |
| `KEY_PASSWORD` | סיסמת המפתח |

אם `KEYSTORE_BASE64` לא מוגדר, ה-workflow מייצר keystore זמני ומדפיס אזהרה (החתימה תשתנה בכל בנייה).
התוצר: Artifact בשם `AI-Falling-Sand-Sandbox-<run>`.

בנייה מקומית:

```bash
export ANDROID_HOME=/path/to/android-sdk
export KEYSTORE_FILE=$PWD/signing/release.keystore KEYSTORE_PASSWORD=... KEY_ALIAS=... KEY_PASSWORD=...
./gradlew assembleRelease
```

## בדיקות

```bash
node tools/test.mjs
```

הבדיקות בודקות את המנוע, התגובות, מנגנון הסנדבוקס, ה-Dry-Run, סינון האייקונים, אלמנטים מותאמים חיים (פצצת אטום, חור שחור) וביצועים.

## שימוש באפליקציה

1. Settings → ברירת המחדל היא NVIDIA Nemotron 3.5 Super (`https://integrate.api.nvidia.com/v1`). הזן API Key ולחץ "בדיקת חיים" כדי לוודא שהמודל עונה. אפשר להזין כל ספק שתואם OpenAI.
2. בחר חומר מהסרגל התחתון וצייר על הלוח (מגע או S Pen).
3. ✦ + AI → כתוב תיאור (למשל "פצצת אטום") → רואים בזמן אמת מה המודל חושב וכותב → Dry-Run → תיקון אוטומטי → האלמנט מופיע בטאב Creations. אפשר ללחוץ "המשך לשחק (רקע)" והיצירה ממשיכה בזמן המשחק (כרטיס "יוצר…" בטאב Creations).
4. בחר אלמנט מ-Creations כדי לערוך קוד, לשפר עם AI, לשכפל או למחוק.
5. Save שומר PNG לגלריה (`Pictures/AI Falling Sand`).

## התקנה על טאבלט סמסונג

```bash
adb install -r AI-Falling-Sand-Sandbox.apk
```

האפליקציה נעולה ל-Landscape (`sensorLandscape`), תומכת ב-Samsung DeX, ומגיבה למגע, עט S Pen ועכבר.
