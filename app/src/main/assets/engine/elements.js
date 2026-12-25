/* AI Falling Sand — element registry (pure data, no DOM). */
(function (root) {
  'use strict';

  var ID = {
    EMPTY: 0,
    SAND: 1, WATER: 2, FIRE: 3, LAVA: 4, GUNPOWDER: 5, ACID: 6, STONE: 7, WOOD: 8,
    OIL: 9, ICE: 10, LIGHTNING: 11, STEAM: 12, SMOKE: 13, METHANE: 14, TOXIC: 15,
    CLOUD: 16, SPARK: 17, TNT: 18, EMBER: 19, PLANT: 20, SEED: 21, VIRUS: 22,
    CLONE: 23, SALT: 24, ASH: 25, SNOW: 26, SAWDUST: 27, RUST: 28, HONEY: 29,
    MUD: 30, NITROGEN: 31, BRICK: 32, OBSIDIAN: 33, GOLD: 34, GLASS: 35, METAL: 36
  };

  // Categories of the bottom toolbar. "creations" is filled at runtime with AI elements.
  var CATS = [
    { key: 'all', label: 'All' },
    { key: 'powders', label: 'Powders' },
    { key: 'liquids', label: 'Liquids' },
    { key: 'solids', label: 'Solids' },
    { key: 'gases', label: 'Gases' },
    { key: 'energy', label: 'Energy' },
    { key: 'life', label: 'Life' },
    { key: 'creations', label: 'Creations' }
  ];

  // kind: powder | liquid | solid | gas | energy | custom
  // density: used for sinking / floating swaps. disp: liquid horizontal spread.
  var DEFS = [
    { id: 0, key: 'empty', name: 'Erase', nameHe: 'מחק', cat: 'none', kind: 'empty', colors: ['#09090b'], density: 0, icon: '✕' },

    { id: 1, key: 'sand', name: 'Sand', nameHe: 'חול', cat: 'powders', kind: 'powder', colors: ['#d9b26a', '#c9a35c', '#e2c07d', '#b89352'], density: 5, icon: '⏳', desc: 'נשפך ונערם. מתחמם בחום גבוה והופך לזכוכית.' },
    { id: 2, key: 'water', name: 'Water', nameHe: 'מים', cat: 'liquids', kind: 'liquid', colors: ['#3b82f6', '#2563eb', '#60a5fa', '#1d4ed8'], density: 3, disp: 6, icon: '💧', desc: 'זורם ומתפשט. מכבה אש, הופך לאדים בחום ומקפיא עם חנקן.' },
    { id: 3, key: 'fire', name: 'Fire', nameHe: 'אש', cat: 'energy', kind: 'energy', colors: ['#ff7a18', '#f97316', '#fb923c', '#facc15', '#ef4444'], density: 0.1, glow: true, glowColor: [255, 130, 30], icon: '🔥', life: 45, desc: 'בוער, מחמם ומדליק חומרים דליקים. מכבה במים.' },
    { id: 4, key: 'lava', name: 'Lava', nameHe: 'לבה', cat: 'liquids', kind: 'liquid', colors: ['#ff5a1f', '#ffb020', '#f97316', '#dc2626'], density: 4, disp: 1, glow: true, glowColor: [255, 100, 20], icon: '🌋', desc: 'נוזל לוהט. ממיס, מדליק ובונה אובסידיאן עם מים.' },
    { id: 5, key: 'gunpowder', name: 'Gunpwdr', nameHe: 'אבק שריפה', cat: 'powders', kind: 'powder', colors: ['#4b5563', '#374151', '#6b7280', '#1f2937'], density: 4, icon: '🧨', desc: 'אבקה נפיצה. מתפוצצת במגע עם אש או ניצוץ.' },
    { id: 6, key: 'acid', name: 'Acid', nameHe: 'חומצה', cat: 'liquids', kind: 'liquid', colors: ['#84cc16', '#65a30d', '#a3e635', '#4d7c0f'], density: 3.2, disp: 4, icon: '🧪', desc: 'ממיס מוצקים ואבקות, אך לא זכוכית ואובסידיאן.' },
    { id: 7, key: 'stone', name: 'Stone', nameHe: 'אבן', cat: 'solids', kind: 'solid', colors: ['#6b7280', '#4b5563', '#9ca3af', '#78716c'], density: 10, icon: '🪨', desc: 'מוצק קשיח. מוליך חום וניצוץ.' },
    { id: 8, key: 'wood', name: 'Wood', nameHe: 'עץ', cat: 'solids', kind: 'solid', colors: ['#8b5a2b', '#7a4a22', '#a16a38', '#6b3f1d'], density: 10, icon: '🪵', desc: 'מוצק דליק. נשרף לאש ולפעמים משאיר אפר.' },
    { id: 9, key: 'oil', name: 'Oil', nameHe: 'שמן', cat: 'liquids', kind: 'liquid', colors: ['#5b4a1f', '#3f3a1f', '#6b5a2a', '#2f2a14'], density: 2.4, disp: 3, icon: '🛢', desc: 'צף על מים ודליק מאוד.' },
    { id: 10, key: 'ice', name: 'Ice', nameHe: 'קרח', cat: 'solids', kind: 'solid', colors: ['#93c5fd', '#bfdbfe', '#60a5fa', '#dbeafe'], density: 10, icon: '❄', desc: 'מוצק קפוא. נמס למים בחום או ליד אש.' },
    { id: 11, key: 'lightning', name: 'Lightng', nameHe: 'ברק', cat: 'energy', kind: 'energy', colors: ['#e0f2fe', '#fef9c3', '#bae6fd', '#ffffff'], density: 0.1, glow: true, glowColor: [190, 225, 255], icon: '⚡', life: 14, desc: 'זרם חשמלי מהיר. מחמם, מדליק, עובר דרך מתכת ומים.' },
    { id: 12, key: 'steam', name: 'Steam', nameHe: 'אדים', cat: 'gases', kind: 'gas', colors: ['#cbd5e1', '#e2e8f0', '#94a3b8', '#f1f5f9'], density: 0.8, icon: '♨', life: 150, desc: 'גז שעולה ומתעבה למים כשמתקרר.' },
    { id: 13, key: 'smoke', name: 'Smoke', nameHe: 'עשן', cat: 'gases', kind: 'gas', colors: ['#4b5563', '#6b7280', '#374151', '#9ca3af'], density: 0.6, icon: '💨', life: 120, desc: 'עשן שעולה ומתנדף.' },
    { id: 14, key: 'methane', name: 'Methane', nameHe: 'מתאן', cat: 'gases', kind: 'gas', colors: ['#a3e635', '#bef264', '#84cc16', '#65a30d'], density: 0.5, icon: '⛽', desc: 'גז דליק ונפיץ. עולה ומתפוצץ ליד אש.' },
    { id: 15, key: 'toxic', name: 'Toxic Gas', nameHe: 'גז רעיל', cat: 'gases', kind: 'gas', colors: ['#a855f7', '#c084fc', '#9333ea', '#d8b4fe'], density: 0.7, icon: '☣', life: 180, desc: 'גז רעיל שעולה, מתנדף ומשמיד צמחים.' },
    { id: 16, key: 'cloud', name: 'Cloud', nameHe: 'ענן', cat: 'gases', kind: 'gas', colors: ['#e5e7eb', '#f3f4f6', '#d1d5db', '#ffffff'], density: 0.4, icon: '☁', life: 500, desc: 'ענן שמייצר גשם וברקים במגע עם ניצוץ.' },
    { id: 17, key: 'spark', name: 'Spark', nameHe: 'ניצוץ', cat: 'energy', kind: 'energy', colors: ['#fef08a', '#fde047', '#facc15', '#ffffff'], density: 0.1, glow: true, glowColor: [255, 235, 120], icon: '✨', life: 8, desc: 'ניצוץ קצר שזורם דרך מתכת, זהב, אבן ומים.' },
    { id: 18, key: 'tnt', name: 'C4 / TNT', nameHe: 'C4 / TNT', cat: 'energy', kind: 'solid', colors: ['#b91c1c', '#dc2626', '#991b1b', '#f87171'], density: 10, icon: '💣', desc: 'מטען נפץ. מתפוצץ במגע עם אש, ניצוץ או ברק.' },
    { id: 19, key: 'ember', name: 'Ember', nameHe: 'גחלת', cat: 'energy', kind: 'energy', colors: ['#fb923c', '#f97316', '#facc15', '#fdba74'], density: 0.2, glow: true, glowColor: [255, 140, 60], icon: '🔶', life: 70, desc: 'גחלת לוהטת שעולה, מדליקה וחוממת.' },
    { id: 20, key: 'plant', name: 'Plant', nameHe: 'צמח', cat: 'life', kind: 'solid', colors: ['#22c55e', '#16a34a', '#4ade80', '#15803d'], density: 10, icon: '🌱', desc: 'צומח כלפי מעלה כשיש מים בקרבתו. דליק.' },
    { id: 21, key: 'seed', name: 'Seed', nameHe: 'זרע', cat: 'life', kind: 'powder', colors: ['#ca8a04', '#a16207', '#eab308', '#854d0e'], density: 4, icon: '🌰', desc: 'נובט לצמח על חול רטוב או בוץ.' },
    { id: 22, key: 'virus', name: 'Virus', nameHe: 'וירוס', cat: 'life', kind: 'liquid', colors: ['#e11d48', '#be123c', '#fb7185', '#9f1239'], density: 2.8, disp: 2, icon: '🦠', desc: 'מדבק חומר אורגני והופך אותו לווירוס.' },
    { id: 23, key: 'clone', name: 'Clone', nameHe: 'משכפל', cat: 'life', kind: 'solid', colors: ['#14b8a6', '#0d9488', '#2dd4bf', '#0f766e'], density: 10, icon: '🧬', desc: 'משכפל חומר שנמצא לידו לתאים ריקים.' },
    { id: 24, key: 'salt', name: 'Salt', nameHe: 'מלח', cat: 'powders', kind: 'powder', colors: ['#f1f5f9', '#e2e8f0', '#ffffff', '#cbd5e1'], density: 4.5, icon: '🧂', desc: 'אבקה שנמסה במים.' },
    { id: 25, key: 'ash', name: 'Ash', nameHe: 'אפר', cat: 'powders', kind: 'powder', colors: ['#9ca3af', '#6b7280', '#d1d5db', '#4b5563'], density: 2, icon: '🌫', desc: 'שריד שריפה. אבקה קלה.' },
    { id: 26, key: 'snow', name: 'Snow', nameHe: 'שלג', cat: 'powders', kind: 'powder', colors: ['#e0f2fe', '#f0f9ff', '#ffffff', '#bae6fd'], density: 1.2, icon: '🌨', desc: 'אבקה קלה שממיסה למים בחום.' },
    { id: 27, key: 'sawdust', name: 'Sawdust', nameHe: 'נסורת', cat: 'powders', kind: 'powder', colors: ['#d6b370', '#c8a25c', '#e5c98a', '#b89352'], density: 2.2, icon: '🪚', desc: 'אבקה דליקה של עץ.' },
    { id: 28, key: 'rust', name: 'Rust', nameHe: 'חלודה', cat: 'powders', kind: 'powder', colors: ['#b45309', '#92400e', '#d97706', '#78350f'], density: 4.8, icon: '🟤', desc: 'אבקה כבדה ונפוצה. מתכת מחלידה לידה.' },
    { id: 29, key: 'honey', name: 'Honey', nameHe: 'דבש', cat: 'liquids', kind: 'liquid', colors: ['#d97706', '#b45309', '#f59e0b', '#92400e'], density: 3.6, disp: 1, icon: '🍯', desc: 'נוזל סמיך וצמיג. זורם לאט.' },
    { id: 30, key: 'mud', name: 'Mud', nameHe: 'בוץ', cat: 'liquids', kind: 'liquid', colors: ['#6b4423', '#57361c', '#7c4f2a', '#4a2d17'], density: 4.5, disp: 1, icon: '🟫', desc: 'נוזל סמיך.route רטוב שמזרעים נובטים עליו.' },
    { id: 31, key: 'nitrogen', name: 'Nitrogen', nameHe: 'חנקן נוזלי', cat: 'liquids', kind: 'liquid', colors: ['#bfdbfe', '#dbeafe', '#93c5fd', '#e0f2fe'], density: 2.6, disp: 4, icon: '💠', desc: 'נוזל קר מאוד. מקפיא מים לקרח.' },
    { id: 32, key: 'brick', name: 'Brick', nameHe: 'לבנה', cat: 'solids', kind: 'solid', colors: ['#a13b2a', '#8b2f20', '#b8482f', '#7a2618'], density: 10, icon: '🧱', desc: 'מוצק עמיד. לא נשרף ולא נמס בקלות.' },
    { id: 33, key: 'obsidian', name: 'Obsidian', nameHe: 'אובסידיאן', cat: 'solids', kind: 'solid', colors: ['#27272a', '#1e1b4b', '#3f3f46', '#18181b'], density: 10, icon: '⬛', desc: 'זכוכית געשית קשיחה. עמידה בחומצה ובפיצוצים.' },
    { id: 34, key: 'gold', name: 'Gold', nameHe: 'זהב', cat: 'solids', kind: 'solid', colors: ['#facc15', '#eab308', '#fde047', '#ca8a04'], density: 10, icon: '🪙', desc: 'מוצק מתכתי יקר. מוליך חום וחשמל.' },
    { id: 35, key: 'glass', name: 'Glass', nameHe: 'זכוכית', cat: 'solids', kind: 'solid', colors: ['#bfe3f0', '#a5d8ea', '#dbf1f8', '#7cc4dc'], density: 10, icon: '🔲', desc: 'נוצר מחול לוהט. עמיד בחומצה.' },
    { id: 36, key: 'metal', name: 'Metal', nameHe: 'מתכת', cat: 'solids', kind: 'solid', colors: ['#94a3b8', '#64748b', '#cbd5e1', '#475569'], density: 10, icon: '⚙', desc: 'מוצק. מוליך חום וחשמל, מחליד ליד חלודה.' }
  ];

  // Fix a stray word in mud description (kept separate to stay safe for encoding).
  for (var i = 0; i < DEFS.length; i++) {
    if (DEFS[i].key === 'mud') DEFS[i].desc = 'נוזל סמיך ורטוב שמזרעים נובטים עליו.';
  }

  function hexToRgb(hex) {
    if (typeof hex !== 'string') return [128, 128, 128];
    var h = hex.replace('#', '').trim();
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (isNaN(n)) return [128, 128, 128];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // Precompute RGB variants for the renderer.
  for (var d = 0; d < DEFS.length; d++) {
    var def = DEFS[d];
    def.colorsRgb = def.colors.map(hexToRgb);
    def.glowRgb = def.glowColor || def.colorsRgb[0];
  }

  var byKey = {};
  for (var j = 0; j < DEFS.length; j++) byKey[DEFS[j].key] = DEFS[j];

  root.SandCore = {
    ID: ID,
    CATS: CATS,
    DEFS: DEFS,
    BY_KEY: byKey,
    FIRST_CUSTOM_ID: 100,
    hexToRgb: hexToRgb
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
