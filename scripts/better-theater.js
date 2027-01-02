// Better Theater : les portraits des personnages flottent en ronde ovale autour de l'écran (remplace « Add to Stage »).
// Seul le MJ actif écrit, dans le réglage du monde « stage » ; les joueurs lui envoient leurs demandes par socket
// (ajouter leur personnage, émotion, miroir, retirer) et il vérifie qu'ils en ont le droit.
// La ronde est calculée par chaque client d'après son propre écran : même ordre pour tous, pas les mêmes pixels.
// Les portraits laissent passer les clics, sauf pour leur propriétaire (et le MJ) qui ouvre ainsi leur menu.
// Main levée (à la Google Meet) : un joueur demande la parole par Alt+L ou le menu de son portrait ; la file d'attente
// est dans le même réglage, badge sur le portrait et dans la liste des joueurs, le MJ donne la parole ou baisse.

const ID = "better-theater-custom";   // fork de better-theater 1.4.1 : id propre (réglages, flags, socket, raccourcis)
const SOCKET = `module.${ID}`;
const EMOTES = ["😄", "😏", "😮", "🤔", "😢", "😠", "😨", "❤️"];
const GAP = 14;                 // écart minimal entre deux portraits (px)
const MIN_OPEN = 20;            // demi-ouverture minimale en bas de la ronde (degrés)
const MAX_OPEN = 80;            // au-delà, on n'ouvre plus : les portraits se rapprochent
const BUBBLE_MS = 5000;
const FLOOR_MS = 4000;          // « parle » du portrait à qui le MJ donne la parole
const FALLBACK_IMG = "icons/svg/mystery-man.svg";
const SIZE_MIN = 50, SIZE_MAX = 500;   // taille d'un portrait réglée par le MJ (%), voir l'action « resize »
const ORIGINAL = "original";       // taille d'un portrait : l'image à sa taille réelle
const SIZE_PRESETS = "120, 140, 160, 180, 200";   // boutons 1 à 5 du menu, modifiables dans les réglages

// Les 5 tailles des boutons, lues dans le réglage (nombres séparés par des virgules ou des espaces), bornées.
function sizePresets() {
  const parse = str => String(str ?? "").split(/[\s,;]+/).map(Number).filter(n => n > 0)
    .map(n => clamp(Math.round(n), SIZE_MIN, SIZE_MAX));
  const list = parse(setting("sizePresets"));
  const fallback = parse(SIZE_PRESETS);
  return Array.from({ length: 5 }, (_, i) => list[i] ?? fallback[i]);
}

/* ----------------------------------------------------------------- outils */

const setting = key => game.settings.get(ID, key);
const isLeadGM = () => !!game.users.activeGM?.isSelf;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Foundry v12 : interface d'avant la refonte de v13 (outils de scène, chat, liste des joueurs, menus en jQuery).
// Lu à l'appel : game.release n'existe pas encore quand le script est chargé.
const isV12 = () => (game.release?.generation ?? 14) < 13;

// Textes affichés : lang/fr.json et lang/en.json (anglais pour les autres langues de Foundry).
const t = (key, data) => (data ? game.i18n.format(`BTHEATER.${key}`, data) : game.i18n.localize(`BTHEATER.${key}`));

// Pluriels et rangs (« 1ʳᵉ », « 2nd ») : règles de la langue des textes affichés, pas forcément celle de Foundry.
function plural(key, n, data = {}, type = "cardinal") {
  const lang = game.i18n.has("BTHEATER.Theater", false) ? game.i18n.lang : "en";
  return t(`${key}.${new Intl.PluralRules(lang, { type }).select(n)}`, { ...data, n, count: n });
}

// Écritures à la file, pour que deux demandes rapprochées ne s'écrasent pas.
function queue() {
  let chain = Promise.resolve();
  return fn => (chain = chain.then(fn).catch(err => console.error(`${ID} |`, err)));
}
const writeQueue = queue();

function readStage() {
  const s = game.settings.get(ID, "stage") ?? {};
  return {
    entries: Array.isArray(s.entries) ? s.entries : [],
    focus: s.focus ?? null,
    curtain: !!s.curtain,
    novel: !!s.novel,
    mic: !!s.mic,
    hands: Array.isArray(s.hands) ? s.hands : []
  };
}

const actorOf = entry => (entry?.actorId ? game.actors.get(entry.actorId) : null);

// Joueur attitré d'un personnage : celui dont c'est le personnage, sinon le premier joueur propriétaire.
function playerOf(actor) {
  if (!actor) return null;
  return game.users.find(u => !u.isGM && u.character?.id === actor.id)
    ?? game.users.find(u => !u.isGM && actor.testUserPermission(u, "OWNER"))
    ?? null;
}

function canEdit(user, entry) {
  if (!entry || !user) return false;
  if (user.isGM) return true;
  return !!actorOf(entry)?.testUserPermission(user, "OWNER");
}

// Cyberpunk Alt Gallery : le portrait vidéo est dans son flag, actor.img n'en est que l'image fixe.
const galleryVideo = actor => game.modules.get("cyberpunk-alt-gallery")?.active && actor?.flags?.["cyberpunk-alt-gallery"]?.activeVideoPortrait;

// Ce qu'on affiche pour une entrée. L'image et le nom suivent la fiche en direct ; le portrait réglé dans
// Theatre Inserts (flags.theatre.baseinsert) est repris s'il existe. Lecture directe des flags : getFlag
// refuserait la portée « theatre » si le module est désactivé.
function describe(entry) {
  const actor = actorOf(entry);
  if (entry.actorId && !actor) return null;
  const player = playerOf(actor);
  const rig = entry.noRig ? null : cleanRig(actor ? actor.flags?.[ID]?.rig : entry.rig);
  return {
    ...entry,
    rig,
    img: rigMain(rig) || entry.img || actor?.flags?.[ID]?.portrait || actor?.flags?.["better-theater"]?.portrait || actor?.flags?.theatre?.baseinsert || galleryVideo(actor) || actor?.img || FALLBACK_IMG,
    name: entry.name || actor?.flags?.theatre?.name || actor?.name || "?",
    pc: !!actor?.hasPlayerOwner,
    color: player ? String(player.color?.css ?? player.color) : null
  };
}

/* ------------------------------------------------------------ mains levées */

// La main appartient au joueur, pas au personnage : elle se lève même sans portrait sur scène (Alt+L ou
// le menu du portrait, volontairement pas de bouton près du chat). On retient le portrait d'où elle a été levée.
const handOf = (userId, stage = readStage()) => stage.hands.find(h => h.userId === userId) ?? null;

// Portrait qui porte le badge : celui d'où la main a été levée, sinon le personnage attitré du joueur, sinon le
// premier de ses personnages sur scène.
function handEntry(hand, entries) {
  const user = game.users.get(hand.userId);
  if (!user) return null;
  const owned = e => !!actorOf(e)?.testUserPermission(user, "OWNER");
  return entries.find(e => e.id === hand.entryId && owned(e))
    ?? entries.find(e => e.actorId && e.actorId === user.character?.id)
    ?? entries.find(owned)
    ?? null;
}

const ordinal = n => plural("Ordinal", n, {}, "ordinal");

function handKey(action = "hand") {
  const binding = game.keybindings.get(ID, action)?.[0];
  if (!binding) return "";
  const Config = foundry.applications.sidebar?.apps?.ControlsConfig;
  if (Config) return Config.humanizeBinding(binding);
  // v12
  return globalThis.KeybindingsConfig?._humanizeBinding?.(binding)
    ?? [...binding.modifiers, binding.key.replace(/^Key|^Digit/, "")].join(" + ");
}

// Lève ou baisse ma main (raccourci, menu du portrait).
function toggleHand(entryId = null) {
  if (game.user.isGM) return;
  if (handOf(game.user.id)) request("lowerHand", { userId: game.user.id });
  else request("raiseHand", { entryId });
}

// Le MJ donne la parole : la main se baisse, le portrait « parle » chez tout le monde et le joueur est prévenu.
function giveFloor(userId) {
  const stage = readStage();
  const hand = handOf(userId, stage);
  if (!game.user.isGM || !hand) return;
  const msg = { type: "floor", userId, entryId: handEntry(hand, stage.entries)?.id ?? null };
  request("lowerHand", { userId });
  onFloor(msg);
  game.socket.emit(SOCKET, msg);
}

function onFloor({ userId, entryId }) {
  if (entryId) Stage.speak(entryId, FLOOR_MS);
  if (userId === game.user.id) ui.notifications.info(t("Notify.Floor"));
}

// Son chez le MJ quand une main se lève (pas au chargement : on part des mains déjà levées).
let knownHands = new Set();
function onHandsChanged() {
  const now = new Set(readStage().hands.map(h => h.userId));
  const raised = [...now].some(id => !knownHands.has(id));
  knownHands = now;
  if (raised && game.user.isGM && setting("handSound")) {
    foundry.audio.AudioHelper.play({ src: CONFIG.sounds.notification, volume: 0.6 }, false);
  }
  decoratePlayers();
}

// Liste des joueurs (en bas à gauche) : la main s'y voit toujours, même sans portrait, théâtre masqué ou rideau
// baissé. Clic : le joueur baisse sa main, le MJ choisit entre donner la parole et baisser.
function decoratePlayers() {
  const root = document.getElementById("players");
  if (!root) return;
  const hands = readStage().hands;
  for (const li of root.querySelectorAll("li.player[data-user-id]")) {
    const userId = li.dataset.userId;
    const rank = hands.findIndex(h => h.userId === userId) + 1;
    let tag = li.querySelector(".bt-hand-tag");
    if (!rank) {
      tag?.remove();
      continue;
    }
    if (!tag) {
      tag = document.createElement("span");
      tag.className = "bt-hand-tag";
      tag.innerHTML = `<i class="fa-solid fa-hand"></i><b></b>`;
      tag.addEventListener("click", event => {
        event.stopPropagation();
        if (userId === game.user.id) request("lowerHand", { userId });
        else if (game.user.isGM) Panel.toggle(tag, "hand", userId);
      });
      li.append(tag);
    }
    const mine = userId === game.user.id, can = mine || game.user.isGM;
    tag.querySelector("b").textContent = rank;
    tag.classList.toggle("bt-can", can);
    tag.dataset.tooltip = t(mine ? "Hand.ClickLower" : can ? "Hand.ClickChoose" : "Hand.Raised", { rank: ordinal(rank) });
  }
}

/* ------------------------------------------------- demandes et écritures */

// Chaque action reçoit une copie de l'état, la modifie et dit si elle a changé quelque chose.
const ACTIONS = {
  addActor(s, { actorId }, user) {
    const actor = game.actors.get(actorId);
    if (!actor || !(user.isGM || actor.testUserPermission(user, "OWNER"))) return false;
    if (s.entries.some(e => e.actorId === actorId)) return false;
    s.entries.push({ id: foundry.utils.randomID(), actorId, emote: null, mirror: false });
    return true;
  },
  removeActor(s, { actorId }, user) {
    const entry = s.entries.find(e => e.actorId === actorId);
    return entry ? ACTIONS.remove(s, { id: entry.id }, user) : false;
  },
  addImage(s, { img, name }, user) {
    if (!user.isGM || !img) return false;
    s.entries.push({ id: foundry.utils.randomID(), img: String(img), name: String(name ?? "").slice(0, 60) || null, emote: null, mirror: false });
    return true;
  },
  emote(s, { id, emote }, user) {
    const entry = s.entries.find(e => e.id === id);
    if (!canEdit(user, entry)) return false;
    entry.emote = EMOTES.includes(emote) && entry.emote !== emote ? emote : null;
    return true;
  },
  mirror(s, { id }, user) {
    const entry = s.entries.find(e => e.id === id);
    if (!canEdit(user, entry)) return false;
    entry.mirror = !entry.mirror;
    return true;
  },
  remove(s, { id }, user) {
    const entry = s.entries.find(e => e.id === id);
    if (!canEdit(user, entry)) return false;
    s.entries = s.entries.filter(e => e.id !== id);
    if (s.focus === id) s.focus = null;
    return true;
  },
  // Cacher un portrait chez tout le monde (custom, MJ) : les joueurs ne le voient plus, le MJ le voit en transparence.
  veil(s, { id }, user) {
    const entry = s.entries.find(e => e.id === id);
    if (!user.isGM || !entry) return false;
    entry.veiled = !entry.veiled;
    return true;
  },
  focus(s, { id }, user) {
    if (!user.isGM) return false;
    s.focus = s.focus === id ? null : id;
    return true;
  },
  // Taille d'un portrait chez tout le monde (custom), en % ; s'ajoute à la mise en avant. 100 = taille normale.
  // « original » : l'image à sa taille réelle en pixels (réduite seulement si elle dépasse l'écran).
  resize(s, { id, scale }, user) {
    const entry = s.entries.find(e => e.id === id);
    if (!user.isGM || !entry) return false;
    const v = scale === ORIGINAL ? ORIGINAL : clamp(Math.round(Number(scale) || 100), SIZE_MIN, SIZE_MAX);
    if (v === 100) delete entry.scale;
    else entry.scale = v;
    // Nouveau tour de taille : les joueurs qui avaient changé la taille chez eux rejoignent celle du MJ.
    entry.sizeRev = (entry.sizeRev ?? 0) + 1;
    return true;
  },
  rename(s, { id, name }, user) {
    const entry = s.entries.find(e => e.id === id);
    if (!user.isGM || !entry) return false;
    entry.name = String(name ?? "").trim().slice(0, 60) || null;
    return true;
  },
  curtain(s, _data, user) {
    if (!user.isGM) return false;
    s.curtain = !s.curtain;
    return true;
  },
  // Mode light novel (custom, MJ) : portraits alignés en bas de l'écran au lieu de la ronde, chez tout le monde.
  novel(s, _data, user) {
    if (!user.isGM) return false;
    s.novel = !s.novel;
    return true;
  },
  // Mode micro (custom, MJ) : voir Voice.
  mic(s, _data, user) {
    if (!user.isGM) return false;
    s.mic = !s.mic;
    return true;
  },
  // Images multiples d'une image du MJ (celles d'un personnage sont sur sa fiche).
  rig(s, { id, rig }, user) {
    const entry = s.entries.find(e => e.id === id);
    if (!user.isGM || !entry || entry.actorId) return false;
    entry.rig = cleanRig(rig);
    return true;
  },
  clear(s, _data, user) {
    if (!user.isGM) return false;
    s.entries = [];
    s.focus = null;
    return true;
  },
  // Mains levées : chacun lève la sienne (pas le MJ) ; le joueur baisse la sienne, le MJ n'importe laquelle.
  raiseHand(s, { entryId }, user) {
    if (user.isGM || s.hands.some(h => h.userId === user.id)) return false;
    const entry = s.entries.find(e => e.id === entryId);
    s.hands.push({ userId: user.id, entryId: entry && canEdit(user, entry) ? entry.id : null });
    return true;
  },
  lowerHand(s, { userId }, user) {
    if (!user.isGM && userId !== user.id) return false;
    const before = s.hands.length;
    s.hands = s.hands.filter(h => h.userId !== userId);
    return s.hands.length !== before;
  },
  lowerAll(s, _data, user) {
    if (!user.isGM || !s.hands.length) return false;
    s.hands = [];
    return true;
  },
  // Ménage du MJ : entrées dont le personnage a été supprimé, mains des joueurs partis.
  prune(s, _data, user) {
    if (!user.isGM) return false;
    const before = s.entries.length + s.hands.length;
    s.entries = s.entries.filter(e => !e.actorId || game.actors.has(e.actorId));
    if (s.focus && !s.entries.some(e => e.id === s.focus)) s.focus = null;
    s.hands = s.hands.filter(h => game.users.get(h.userId)?.active);
    return s.entries.length + s.hands.length !== before;
  }
};

function run(action, data, user) {
  const fn = ACTIONS[action];
  if (!fn || !user) return;
  return writeQueue(async () => {
    const s = foundry.utils.deepClone(readStage());
    if (fn(s, data ?? {}, user)) await game.settings.set(ID, "stage", s);
  });
}

function request(action, data = {}) {
  if (isLeadGM()) return run(action, data, game.user);
  if (!game.users.activeGM) {
    ui.notifications.warn(t("Notify.NeedGM"));
    return;
  }
  game.socket.emit(SOCKET, { type: "request", action, data, userId: game.user.id });
}

function onSocket(msg) {
  if (msg?.type === "request" && isLeadGM()) run(msg.action, msg.data, game.users.get(msg.userId));
  else if (msg?.type === "speak") Stage.speak(msg.id, msg.ms);
  else if (msg?.type === "floor") onFloor(msg);
  else if (msg?.type === "voice" && msg.userId !== game.user.id) Voice.receive(msg);
}

const isStaged = actor => !!actor && readStage().entries.some(e => e.actorId === actor.id);
const toggleActor = actor => request(isStaged(actor) ? "removeActor" : "addActor", { actorId: actor.id });

function openPicker(callback, current = "") {
  const FP = foundry.applications.apps?.FilePicker?.implementation ?? FilePicker;   // v12 : FilePicker global (Application V1)
  const picker = new FP({ type: "imagevideo", current, callback });
  if (isV12()) picker.render(true);
  else picker.render({ force: true });
}

function pickImage() {
  openPicker(path => {
    const file = decodeURIComponent(path.split("/").pop() ?? "").replace(/\.[a-z0-9]+$/i, "");
    const name = file.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    request("addImage", { img: path, name: name ? name[0].toUpperCase() + name.slice(1) : "" });
  });
}

async function promptRename(entry) {
  const value = await foundry.applications.api.DialogV2.prompt({
    window: { title: t("Rename.Title") },
    content: `<input type="text" name="name" value="${esc(entry.name)}" placeholder="${esc(t("Rename.Placeholder"))}" autofocus>`,
    ok: { label: t("Rename.Button"), callback: (_event, button) => button.form.elements.name.value },
    rejectClose: false
  });
  if (value !== null && value !== undefined) request("rename", { id: entry.id, name: value });
}

/* ------------------------------------------------------- images et vidéos */

const isVideo = src => /\.(mp4|m4v|webm|ogv|ogg|mov)([?#]|$)/i.test(src);

// Affiche src à la place de el : <img>, ou <video> muette en boucle. Renvoie l'élément en place (remplacé si le type change).
function setMedia(el, src) {
  const tag = isVideo(src) ? "video" : "img";
  if (el.localName !== tag) {
    const next = document.createElement(tag);
    next.className = el.className;
    next.draggable = false;
    if (tag === "video") next.muted = next.loop = next.autoplay = next.playsInline = true;   // muette : sinon le navigateur bloque la lecture
    else next.alt = "";
    el.replaceWith(next);
    el = next;
  }
  el.src = src;
  return el;
}

/* -------------------------------------------------------------- miniatures */

// Les images des fiches font parfois 4000 px : affichées telles quelles, le navigateur garderait toute l'image en
// mémoire (~70 Mo). On en tire une fois une miniature et on ne garde qu'elle. En cas d'échec (image d'un autre site
// sans autorisation, SVG…), on affiche l'image d'origine.
const THUMB_PX = 512;
const thumbs = new Map();

function thumbnail(src) {
  if (!thumbs.has(src)) thumbs.set(src, makeThumbnail(src).catch(() => src));
  return thumbs.get(src);
}

function makeThumbnail(src) {
  if (isVideo(src) || /\.svg(\?|$)/i.test(src) || src.startsWith("data:image/svg")) return Promise.resolve(src);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onerror = reject;
    img.onload = () => {
      const w = img.naturalWidth, h = img.naturalHeight;
      const k = THUMB_PX / Math.max(w, h);
      if (!w || !h || k >= 0.75) return resolve(src);   // déjà petite : rien à gagner
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => (blob ? resolve(URL.createObjectURL(blob)) : reject()), "image/webp", 0.9);
    };
    img.src = src;
  });
}

// Théâtre (custom) : les portraits affichent l'image d'origine, ni recadrée ni recompressée (les miniatures ne
// servent plus qu'à la liste du panneau). On retient la taille réelle de chaque image : le cadre du portrait en
// prend les proportions, et le niveau « taille originale » ses pixels.
const natural = new Map();   // src → { w, h }
const naturalSize = src => natural.get(src) ?? null;

function rememberSize(src, img) {
  const w = img.videoWidth || img.naturalWidth, h = img.videoHeight || img.naturalHeight;
  if (!w || !h) return;
  const known = natural.get(src);
  if (known?.w === w && known?.h === h) return;
  natural.set(src, { w, h });
  Stage.render();
}

/* ------------------------------------------------------- tracé de la ronde */

function visibleRect(el) {
  if (!el || !el.isConnected || el.hidden || el.offsetParent === null) return null;
  const r = el.getBoundingClientRect();
  return r.width && r.height ? r : null;
}

// Zone libre : entre les outils de gauche et la barre latérale. Obstacles du bas : barre d'action, liste des
// joueurs, saisie du chat quand la barre latérale est repliée.
function measure(origin) {
  const W = window.innerWidth, H = window.innerHeight;
  const ctrl = visibleRect(document.getElementById("scene-controls") ?? document.getElementById("controls"));   // v12 : #controls
  const side = visibleRect(document.getElementById("sidebar"));
  const area = {
    x0: (ctrl ? ctrl.right : 0) + 10 - origin.left,
    x1: (side ? side.left : W) - 10 - origin.left,
    y0: 6 - origin.top,
    y1: H - 6 - origin.top
  };
  const obstacles = ["hotbar", "players", "chat-message", "chat-controls"]
    .map(id => visibleRect(document.getElementById(id)))
    .filter(r => r && r.top > H * 0.45)
    .map(r => ({ left: r.left - origin.left, right: r.right - origin.left, top: r.top - origin.top, bottom: r.bottom - origin.top }));
  return { area, obstacles };
}

// Ovale ouvert en bas : angle t mesuré depuis le haut, sens horaire, de -T à +T.
function buildPath(area, s, openDeg) {
  const cx = (area.x0 + area.x1) / 2;
  const cy = (area.y0 + area.y1) / 2;
  const a = Math.max(40, (area.x1 - area.x0) / 2 - s * 0.5);
  const b = Math.max(40, (area.y1 - area.y0) / 2 - s * 0.6);
  const T = (180 - openDeg) * Math.PI / 180;
  const N = 400, pts = [], len = [0];
  for (let i = 0; i <= N; i++) {
    const t = -T + (2 * T * i) / N;
    pts.push({ x: cx + a * Math.sin(t), y: cy - b * Math.cos(t) });
    if (i) len.push(len[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  return { pts, len, L: len[N], cx, cy };
}

function pointAt(path, d) {
  const { pts, len } = path;
  d = clamp(d, 0, path.L);
  let lo = 0, hi = len.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (len[m] < d) lo = m; else hi = m;
  }
  const f = (d - len[lo]) / ((len[hi] - len[lo]) || 1);
  return { x: pts[lo].x + (pts[hi].x - pts[lo].x) * f, y: pts[lo].y + (pts[hi].y - pts[lo].y) * f };
}

const hits = (box, obstacles) => obstacles.some(o => box.left < o.right && box.right > o.left && box.top < o.bottom && box.bottom > o.top);

// On ouvre le bas de la ronde jusqu'à ce que les portraits des deux extrémités ne touchent plus d'obstacle.
function fitPath(area, obstacles, s) {
  const w = s, h = s * 1.15;
  let path;
  for (let open = MIN_OPEN; open <= MAX_OPEN; open += 3) {
    path = buildPath(area, s, open);
    const ends = [path.pts[0], path.pts[path.pts.length - 1]]
      .map(p => ({ left: p.x - w / 2, right: p.x + w / 2, top: p.y - h / 2, bottom: p.y + h / 2 }));
    if (!ends.some(box => hits(box, obstacles))) break;
  }
  return path;
}

/* ---------------------------------------------------- mode light novel */

const NOVEL_HEIGHT = 0.42;      // hauteur d'un portrait à 100 % (part de la fenêtre) : 200 % remplit presque l'écran

// Centres (x) des portraits alignés en bas, de gauche à droite : côte à côte et centrés s'ils tiennent, sinon ils se
// chevauchent régulièrement, chacun gardant sa taille.
function novelRow(widths, area) {
  const avail = area.x1 - area.x0;
  const sum = widths.reduce((a, w) => a + w, 0);
  const total = sum + GAP * (widths.length - 1);
  if (total <= avail) {
    let x = (area.x0 + area.x1 - total) / 2;
    return widths.map(w => { const c = x + w / 2; x += w + GAP; return c; });
  }
  const last = widths[widths.length - 1] ?? 0;
  const k = Math.max(0, avail - last) / ((sum - last) || 1);
  let x = area.x0;
  return widths.map(w => {
    const c = clamp(x + w / 2, area.x0 + w / 2, Math.max(area.x0 + w / 2, area.x1 - w / 2));
    x += w * k;
    return c;
  });
}

/* ------------------------------------------- portraits déplacés (local) */

// Chacun peut sortir un portrait de la ronde et le poser où il veut sur son écran ; la position reste chez lui
// (réglage client), en fraction de la fenêtre pour suivre les redimensionnements. Clé : le personnage s'il y en a
// un (il retrouve sa place s'il revient sur scène), sinon l'entrée. Double-clic : retour dans la ronde.
const posKey = entry => (entry.actorId ? `a_${entry.actorId}` : `e_${entry.id}`);
// Mode light novel : places à part (le portrait ne s'y déplace que de gauche à droite), celles de la ronde sont gardées.
const placeKey = (entry, novel = readStage().novel) => (novel ? `novel_${posKey(entry)}` : posKey(entry));
const readPositions = () => ({ ...(game.settings.get(ID, "positions") ?? {}) });

function savePosition(entry, pos) {
  const all = readPositions();
  if (pos) all[placeKey(entry)] = pos;
  else delete all[placeKey(entry)];
  // Ménage : images retirées de la scène.
  const ids = new Set(readStage().entries.map(e => e.id));
  for (const k of Object.keys(all)) {
    const own = k.replace(/^novel_/, "");
    if (own.startsWith("e_") && !ids.has(own.slice(2))) delete all[k];
  }
  return game.settings.set(ID, "positions", all);
}

/* --------------------------------------------- taille chez moi (local) */

// Le MJ règle la taille d'un portrait chez tout le monde ; chaque joueur peut ensuite la changer pour lui seul.
// Dès que le MJ choisit à nouveau une taille (même identique), tout le monde la rejoint : une taille locale ne vaut
// que pour le « tour » de taille du MJ pendant lequel elle a été choisie (entry.sizeRev). Le MJ, lui, voit toujours
// la taille partagée.
const readLocalSizes = () => ({ ...(game.settings.get(ID, "localSizes") ?? {}) });
const sharedSize = entry => entry.scale ?? 100;

function localSize(entry, all = readLocalSizes()) {
  if (game.user.isGM) return null;
  const own = all[posKey(entry)];
  return own && own.rev === (entry.sizeRev ?? 0) ? own.scale : null;
}
const shownSize = (entry, all) => localSize(entry, all) ?? sharedSize(entry);

function saveLocalSize(entry, scale) {
  const all = readLocalSizes();
  if (scale === null) delete all[posKey(entry)];
  else {
    // Tour de taille du MJ relu à l'instant : le menu a pu rester ouvert pendant qu'il en changeait.
    const fresh = readStage().entries.find(e => e.id === entry.id) ?? entry;
    all[posKey(entry)] = { scale, rev: fresh.sizeRev ?? 0 };
  }
  const ids = new Set(readStage().entries.map(e => e.id));
  for (const k of Object.keys(all)) if (k.startsWith("e_") && !ids.has(k.slice(2))) delete all[k];
  return game.settings.set(ID, "localSizes", all);
}

/* ------------------------------------------- images multiples et rig */

// Un personnage peut avoir plusieurs images (flag « rig » de la fiche, ou de l'entrée pour une image du MJ) :
//  - « images » : des portraits entiers, un seul visible à la fois (repos, parle, parle fort, yeux fermés…) ;
//  - « layers » : un rig, des calques transparents de même taille empilés (corps, yeux, bouche, premier plan).
// La première case de chaque liste est l'image principale : c'est elle qui donne ses proportions au portrait.
const POSES = {
  images: ["idle", "talk", "loud", "blink", "talkBlink"],
  layers: ["body", "eyes", "eyesClosed", "mouth", "mouthHalf", "mouthOpen", "front"]
};

function cleanRig(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rig = { mode: raw.mode === "layers" ? "layers" : "images" };
  for (const [mode, slots] of Object.entries(POSES)) {
    rig[mode] = Object.fromEntries(slots.map(s => [s, String(raw[mode]?.[s] ?? "").trim()]));
  }
  return rig;
}
const rigMain = rig => (rig ? rig[rig.mode][POSES[rig.mode][0]] : "");

// Cases visibles selon l'état : en train de parler, ouverture de la bouche (0 à 2), yeux fermés.
// Une case vide est remplacée par la plus proche.
function rigVisible(rig, { on, mouth, blink }) {
  const s = rig[rig.mode];
  const first = (...slots) => slots.find(k => s[k]);
  if (rig.mode === "images") {
    let slot = "idle";
    if (on) slot = first(...(mouth > 1 ? ["loud"] : []), "talk", "loud") ?? "idle";
    if (blink) slot = (on ? first("talkBlink") : first("blink")) ?? slot;
    return new Set([slot]);
  }
  const eyes = blink ? first("eyesClosed", "eyes") : "eyes";
  const lips = !on || !mouth ? "mouth" : mouth > 1 ? first("mouthOpen", "mouthHalf", "mouth") : first("mouthHalf", "mouthOpen", "mouth");
  return new Set(["body", eyes, lips, "front"]);
}

// Vue d'un personnage dans une boîte qui contient déjà l'image principale : ajoute les autres images et les commute.
function makeRigView(box) {
  const state = { on: false, mouth: 0, blink: false };
  let rig = null, key = "", timer = 0;
  const show = () => {
    const visible = rig ? rigVisible(rig, state) : null;
    box.querySelector("img, video").classList.toggle("bt-off", !!visible && !visible.has(POSES[rig.mode][0]));
    for (const img of box.querySelectorAll(".bt-layer")) img.classList.toggle("bt-off", !visible?.has(img.dataset.slot));
  };
  // Clignement au hasard, toutes les 2,5 à 6 secondes.
  const blinkLater = () => {
    timer = setTimeout(() => {
      if (!box.isConnected) return;
      state.blink = true;
      show();
      timer = setTimeout(() => { state.blink = false; show(); blinkLater(); }, 140);
    }, 2500 + Math.random() * 3500);
  };
  return {
    set(next) {
      const k = next ? JSON.stringify(next) : "";
      if (k === key) return;
      key = k;
      rig = next;
      clearTimeout(timer);
      state.blink = false;
      box.querySelectorAll(".bt-layer").forEach(img => img.remove());
      if (rig) {
        const slots = rig[rig.mode];
        for (const slot of POSES[rig.mode].slice(1)) {
          if (!slots[slot]) continue;
          const img = document.createElement("img");
          img.alt = "";
          img.draggable = false;
          img.className = "bt-layer bt-off";
          box.append(img);
          setMedia(img, slots[slot]).dataset.slot = slot;
        }
        if (slots.blink || slots.talkBlink || slots.eyesClosed) blinkLater();
      }
      show();
    },
    pose(on, mouth) {
      if (state.on === on && state.mouth === mouth) return;
      state.on = on;
      state.mouth = mouth;
      show();
    }
  };
}

// Fenêtre « Images et rig » : chemins des images, avec un aperçu qui parle et cligne des yeux.
async function editRig(entry) {
  const actor = actorOf(entry);
  const rig = cleanRig(entry.rig) ?? cleanRig({});
  const raw = readStage().entries.find(e => e.id === entry.id) ?? entry;   // image habituelle, sans le rig
  const plain = describe({ ...raw, noRig: true })?.img ?? FALLBACK_IMG;
  const dialog = new foundry.applications.api.DialogV2({
    window: { title: t("Rig.Title", { name: entry.name }), icon: "fa-solid fa-images" },
    position: { width: 640 },
    content: `<div class="bt-rig"></div>`,
    buttons: [
      {
        action: "save", label: t("Rig.Save"), icon: "fa-solid fa-floppy-disk", default: true,
        callback: () => (actor ? actor.update({ [`flags.${ID}.rig`]: rig }) : request("rig", { id: entry.id, rig }))
      },
      { action: "cancel", label: t("Rig.Cancel"), icon: "fa-solid fa-xmark" }
    ]
  });
  await dialog.render({ force: true });
  const root = dialog.element.querySelector(".bt-rig");
  const browse = game.user.can("FILES_BROWSE");
  root.innerHTML = `<div class="bt-rig-side"><div class="bt-rig-view"><img alt="" draggable="false"></div></div>`
    + `<div class="bt-rig-main"><div class="bt-rig-modes">`
    + ["images", "layers"].map(m => `<button type="button" data-mode="${m}">${t(`Rig.Mode.${m}`)}</button>`).join("")
    + `</div><p class="hint"></p><div class="bt-rig-slots"></div></div>`;
  const box = root.querySelector(".bt-rig-view");
  const view = makeRigView(box);
  const preview = () => {
    setMedia(box.querySelector("img, video"), rigMain(rig) || plain);
    view.set(structuredClone(rig));
  };
  const draw = () => {
    root.querySelectorAll("[data-mode]").forEach(b => b.classList.toggle("active", b.dataset.mode === rig.mode));
    root.querySelector(".hint").textContent = t(`Rig.Hint.${rig.mode}`);
    root.querySelector(".bt-rig-slots").innerHTML = POSES[rig.mode].map(slot => `<label>${t(`Rig.Slot.${slot}`)}</label>`
      + `<input type="text" data-slot="${slot}" value="${esc(rig[rig.mode][slot])}" placeholder="${esc(t(slot === "idle" || slot === "body" ? "Rig.Default" : "Rig.Empty"))}">`
      + (browse ? `<button type="button" data-browse="${slot}" aria-label="${t("Rig.Browse")}" data-tooltip="${t("Rig.Browse")}"><i class="fa-solid fa-file-image"></i></button>` : "<span></span>")).join("");
    preview();
  };
  root.addEventListener("click", event => {
    const b = event.target.closest("button");
    if (!b) return;
    if (b.dataset.mode) {
      rig.mode = b.dataset.mode;
      draw();
    } else if (b.dataset.browse) {
      const mode = rig.mode, slot = b.dataset.browse;
      openPicker(path => { rig[mode][slot] = path; draw(); }, rig[mode][slot]);
    }
  });
  root.addEventListener("change", event => {
    const slot = event.target.dataset.slot;
    if (!slot) return;
    rig[rig.mode][slot] = event.target.value.trim();
    preview();
  });
  draw();
  // L'aperçu parle deux secondes sur quatre.
  let i = 0;
  const timer = setInterval(() => {
    if (!root.isConnected) return clearInterval(timer);
    i++;
    const on = i % 28 < 14;
    view.pose(on, on ? [1, 2, 1, 0][i % 4] : 0);
  }, 140);
}

/* ------------------------------------------------------------ mode micro */

// Le MJ allume le mode micro pour tout le monde : les portraits sont gris, et celui dont le joueur parle saute et
// reprend ses couleurs. Chaque navigateur écoute son propre micro (s'il a dit oui) et n'envoie aux autres que « parle /
// ne parle plus » et l'ouverture de la bouche ; le son ne quitte jamais l'ordinateur et n'est pas enregistré.
// Les navigateurs ne donnent le micro qu'en HTTPS ou sur localhost : sinon, touche « je parle » à maintenir.
const MIC_TICK = 50;
const MIC_HOLD = 450;           // silence toléré entre deux mots avant de repasser en gris (ms)
const MIC_LOUD = 12;            // dB au-dessus du seuil : bouche grande ouverte
const MIC_MIN = -70, MIC_MAX = -15;
const VOICE_ALIVE = 1000;       // rappel envoyé tant qu'on parle ; sans nouvelles, les autres coupent
const VOICE_LOST = 3000;

const Voice = {
  speakers: new Map(),          // userId → { id: portrait, mouth, timer }
  stream: null,
  ctx: null,
  analyser: null,
  buffer: null,
  token: 0,                     // démarrage en cours : un arrêt entre-temps l'annule
  starting: false,
  error: null,                  // « Insecure », « Denied » ou « Missing »
  timer: 0,
  db: -100,
  streak: 0,
  lastLoud: -Infinity,
  held: false,                  // touche « je parle »
  sent: { id: null, mouth: 0, at: 0 },
  wasOn: false,
  asking: false,

  available: () => !!navigator.mediaDevices?.getUserMedia,

  // Portrait que je fais parler : celui choisi dans son menu, sinon le personnage du joueur ; pour le MJ, le portrait
  // mis en avant s'il n'est pas à un joueur.
  entry(stage = readStage()) {
    const mine = stage.entries.filter(e => canEdit(game.user, e));
    const chosen = setting("voiceAs");
    const pick = chosen && mine.find(e => posKey(e) === chosen);
    if (pick) return pick;
    if (game.user.isGM) return mine.find(e => e.id === stage.focus && !actorOf(e)?.hasPlayerOwner) ?? null;
    return mine.find(e => e.actorId === game.user.character?.id) ?? mine[0] ?? null;
  },

  // À chaque changement du théâtre.
  onStage() {
    const { mic } = readStage();
    if (mic && !this.wasOn) this.ask();
    if (!mic) {
      for (const s of this.speakers.values()) clearTimeout(s.timer);
      this.speakers.clear();
      this.sent = { id: null, mouth: 0, at: 0 };
      this.held = false;
      this.apply();
    }
    this.wasOn = mic;
    this.sync();
  },

  async ask() {
    if (setting("mic") !== "ask" || this.asking) return;
    if (!this.available()) return void ui.notifications.warn(t("Mic.InsecureShort", { key: talkKey() }));
    this.asking = true;
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: t("Mic.AskTitle"), icon: "fa-solid fa-microphone" },
      content: `<p>${t("Mic.Ask")}</p>`,
      rejectClose: false
    }).catch(() => null);
    this.asking = false;
    if (ok === true || ok === false) await this.enable(ok);
  },

  async enable(on) {
    this.error = null;
    await game.settings.set(ID, "mic", on ? "on" : "off");
    this.sync();
    Panel.refresh();
  },

  // Micro ouvert seulement si j'ai dit oui, et pendant le mode micro (ou pendant que je le règle).
  sync() {
    const wanted = setting("mic") === "on" && (readStage().mic || (!!Panel.el && Panel.view === "mic"));
    if (!wanted) this.stop();
    else if (!this.stream && !this.starting && !this.error) this.start();
    const run = !!this.stream || this.held;
    if (run && !this.timer) this.timer = setInterval(() => this.tick(), MIC_TICK);
    if (!run && this.timer) {
      clearInterval(this.timer);
      this.timer = 0;
      this.lastLoud = -Infinity;
      this.publish(null, 0);
    }
  },

  async start() {
    const token = ++this.token;
    this.starting = true;
    let stream = null;
    try {
      if (!this.available()) throw Object.assign(new Error("insecure context"), { name: "Insecure" });
      const deviceId = setting("micDevice");
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, ...(deviceId ? { deviceId: { ideal: deviceId } } : {}) }
      });
      if (token !== this.token) return stream.getTracks().forEach(track => track.stop());
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.buffer = new Float32Array(this.analyser.fftSize);
      this.ctx.createMediaStreamSource(stream).connect(this.analyser);   // jamais relié aux haut-parleurs
      this.stream = stream;
      // Micro débranché.
      stream.getAudioTracks()[0]?.addEventListener("ended", () => {
        if (this.stream !== stream) return;
        this.stop();
        this.error = "Missing";
        this.sync();
        Panel.refresh();
      });
    } catch (err) {
      stream?.getTracks().forEach(track => track.stop());
      if (token !== this.token) return;
      this.error = err.name === "Insecure" ? "Insecure" : err.name === "NotAllowedError" ? "Denied" : "Missing";
      console.warn(`${ID} | micro`, err);
      ui.notifications.warn(t(this.error === "Insecure" ? "Mic.InsecureShort" : `Mic.${this.error}`, { key: talkKey() }));
    } finally {
      if (token === this.token) {
        this.starting = false;
        this.sync();
        Panel.refresh();
      }
    }
  },

  stop() {
    this.token++;
    this.starting = false;
    this.stream?.getTracks().forEach(track => track.stop());
    this.ctx?.close().catch(() => {});
    this.stream = this.ctx = this.analyser = null;
    this.db = -100;
    this.streak = 0;
  },

  tick() {
    const now = performance.now();
    this.db = -100;
    if (this.analyser && this.ctx.state === "running") {
      this.analyser.getFloatTimeDomainData(this.buffer);
      let sum = 0;
      for (const v of this.buffer) sum += v * v;
      this.db = 10 * Math.log10(sum / this.buffer.length + 1e-10);
    }
    const threshold = setting("micThreshold");
    const loud = this.db > threshold;
    this.streak = loud ? this.streak + 1 : 0;   // un claquement isolé (clavier) ne compte pas
    let mouth = loud ? (this.db > threshold + MIC_LOUD ? 2 : 1) : 0;
    if (this.held) mouth = [1, 2, 1, 0][Math.floor(now / 140) % 4];
    if (this.held || this.streak >= 2) this.lastLoud = now;
    const on = now - this.lastLoud < MIC_HOLD;
    Panel.meter(this.db, on);
    this.publish(on ? this.entry()?.id ?? null : null, mouth);
  },

  publish(id, mouth) {
    if (!readStage().mic) id = null;
    if (!id) mouth = 0;
    const now = performance.now(), last = this.sent, since = now - last.at;
    const changed = id !== last.id || (mouth !== last.mouth && since >= 120);
    if (!changed && !(id && since >= VOICE_ALIVE)) return;
    this.sent = { id, mouth, at: now };
    const msg = { type: "voice", userId: game.user.id, id, mouth };
    this.receive(msg);
    game.socket.emit(SOCKET, msg);
  },

  receive({ userId, id, mouth }) {
    clearTimeout(this.speakers.get(userId)?.timer);
    const stage = readStage();
    const entry = id && stage.mic && stage.entries.find(e => e.id === id);
    if (entry && canEdit(game.users.get(userId), entry)) {
      this.speakers.set(userId, {
        id,
        mouth: clamp(Number(mouth) || 0, 0, 2),
        timer: setTimeout(() => this.receive({ userId, id: null }), VOICE_LOST)
      });
    } else this.speakers.delete(userId);
    this.apply();
  },

  apply() {
    for (const [id, el] of Stage.nodes) {
      let on = false, mouth = 0;
      for (const s of this.speakers.values()) if (s.id === id) { on = true; mouth = Math.max(mouth, s.mouth); }
      el.classList.toggle("bt-talking", on);
      // Une réplique du chat fait aussi bouger les lèvres.
      const chat = !on && el.classList.contains("bt-speak");
      el._btView.pose(on || chat, chat ? 1 : mouth);
    }
  },

  // Touche « je parle » : relâchée dès qu'une touche remonte ou que la fenêtre perd le clavier.
  hold(on) {
    if (this.held === on || (on && !readStage().mic)) return;
    this.held = on;
    if (!on) this.lastLoud = -Infinity;
    this.sync();
  }
};

const talkKey = () => handKey("talk");

/* ------------------------------------------------------------------ scène */

const Stage = {
  root: null,
  nodes: new Map(),
  tucked: new Set(),   // portraits cachés chez moi un à un (œil de la cartouche), jusqu'au rechargement
  layout: new Map(),
  path: null,
  menu: null,
  menuFor: null,
  overflow: null,
  frame: 0,

  build() {
    this.root?.remove();
    this.root = document.createElement("div");
    this.root.id = "bt-stage";
    (document.getElementById("interface") ?? document.body).prepend(this.root);
    this.render();
  },

  // Rendu regroupé à la prochaine image (plusieurs hooks peuvent tomber en même temps).
  render() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  },

  ordered() {
    const stage = readStage();
    const all = stage.entries.map(describe).filter(e => e && (game.user.isGM || !e.veiled));   // caché par le MJ
    const pcs = all.filter(e => e.pc);
    let others = all.filter(e => !e.pc);
    const room = Math.max(0, setting("max") - pcs.length);
    const hidden = others.slice(0, Math.max(0, others.length - room));
    others = others.slice(hidden.length);   // les plus anciennes images se rangent dans « +N »
    const left = pcs.filter((_, i) => i % 2 === 0).reverse();
    const right = pcs.filter((_, i) => i % 2 === 1);
    return { list: [...left, ...others, ...right], hidden, stage };
  },

  draw() {
    if (!this.root) return;
    const { list, hidden, stage } = this.ordered();
    // Masqué chez moi : invisible. Rideau : invisible chez les joueurs, en transparence chez le MJ.
    this.root.classList.toggle("bt-hidden", !!setting("hidden"));
    this.root.classList.toggle("bt-curtain", stage.curtain);
    this.root.classList.toggle("bt-gm", game.user.isGM);
    const novel = stage.novel;
    this.root.classList.toggle("bt-novel", novel);
    // Mode micro : gris et saut choisis par le MJ.
    const gray = clamp(Number(setting("micGray")) || 0, 0, 100) / 100;
    const jump = clamp(Number(setting("micJump")) || 0, 0, 20);
    this.root.classList.toggle("bt-mic", stage.mic);
    this.root.classList.toggle("bt-bounce", !!setting("micBounce"));
    this.root.style.setProperty("--bt-gray", gray);
    this.root.style.setProperty("--bt-dim", 1 - gray * 0.4);
    this.root.style.setProperty("--bt-jump", `${-jump}%`);
    this.root.style.setProperty("--bt-stretch", 1 + jump / 100);
    // Qualité graphique « basse » dans Foundry : pas de flottement.
    this.root.classList.toggle("bt-calm", game.settings.get("core", "performanceMode") === CONST.CANVAS_PERFORMANCE_MODES.LOW);
    // Apparence choisie sur cet ordinateur : flottement, opacité, fondu des bords (0 = image entière, sans fondu).
    const vignette = clamp(Number(setting("vignette")) || 0, 0, 95);
    this.root.classList.toggle("bt-still", !setting("float"));
    this.root.classList.toggle("bt-novignette", vignette === 0);
    this.root.style.setProperty("--bt-opacity", clamp(Number(setting("opacity")) || 94, 10, 100) / 100);
    this.root.style.setProperty("--bt-solid", `${100 - vignette}%`);

    const origin = this.root.getBoundingClientRect();
    const { area, obstacles } = measure(origin);
    const n = list.length;
    const base = clamp(window.innerHeight * 0.15, 90, 170) * setting("scale");
    let s = base * clamp(1 - (n - 4) * 0.045, 0.64, 1);
    let path = fitPath(area, obstacles, s);
    if (n * (s + GAP) > path.L) {
      s = Math.max(base * 0.45, path.L / n - GAP);
      path = fitPath(area, obstacles, s);
    }
    this.path = path;
    // Écart : la ronde s'étale au fil des arrivées, centrée sur le haut de l'écran.
    const step = Math.min(path.L / Math.max(n, 1), Math.max(s + GAP, path.L / (n + 2.5)));
    const mid = path.L / 2;

    // Badge de main levée : un par portrait, numéro = place dans la file.
    const hands = new Map();
    stage.hands.forEach((hand, i) => {
      const entry = handEntry(hand, list);
      if (entry && !hands.has(entry.id)) hands.set(entry.id, { userId: hand.userId, rank: i + 1 });
    });

    const seen = new Set();
    const positions = readPositions();
    const localSizes = readLocalSizes();
    const W = window.innerWidth, H = window.innerHeight;
    this.layout = new Map();
    // Tailles d'abord : en mode light novel, la place de chacun dépend de la largeur de tous.
    const sizes = list.map(entry => {
      // Mise en avant (×1,35) et taille réglée par le MJ ; pendant qu'il tire le curseur, sa valeur en aperçu chez lui.
      // Taille affichée : la mienne si je l'ai changée (joueur), sinon celle du MJ.
      const current = shownSize(entry, localSizes);
      if (this.preview?.id === entry.id && this.preview.scale === current) this.preview = null;   // enregistrée
      const pct = this.preview?.id === entry.id ? this.preview.scale : current;
      const nat = naturalSize(entry.img);
      let w, h;
      if (novel) {
        // Hauteur commune, proportions de l'image. Agrandi, le portrait monte ; il s'arrête au bord de l'écran.
        const ratio = nat ? nat.w / nat.h : 1 / 1.15;
        h = pct === ORIGINAL && nat ? nat.h
          : H * NOVEL_HEIGHT * setting("scale") * (stage.focus === entry.id ? 1.35 : 1) * (pct === ORIGINAL ? 100 : pct) / 100;
        h = Math.min(h, H - 6, (area.x1 - area.x0) / ratio);
        w = h * ratio;
      } else if (pct === ORIGINAL && nat) {
        // Taille réelle de l'image (1 pixel d'image = 1 pixel d'écran), réduite seulement si elle dépasse l'écran.
        const k = Math.min(1, (W - 16) / nat.w, (H - 16) / nat.h);
        w = nat.w * k;
        h = nat.h * k;
      } else {
        // Cadre habituel (largeur × 1,15) ; l'image y tient entière, et le portrait prend ses proportions.
        const size = (stage.focus === entry.id ? s * 1.35 : s) * (pct === ORIGINAL ? 100 : pct) / 100;
        w = size;
        h = size * 1.15;
        if (nat) {
          const k = Math.min(w / nat.w, h / nat.h);
          w = nat.w * k;
          h = nat.h * k;
        }
      }
      return { w, h };
    });
    const row = novel ? novelRow(sizes.map(b => b.w), area) : null;
    list.forEach((entry, i) => {
      seen.add(entry.id);
      const { w, h } = sizes[i];
      // Portrait en cours de glissé : on le laisse sous la souris. Portrait posé à la main : sa place, gardée à l'écran.
      const saved = positions[placeKey(entry, novel)];
      let pos;
      if (novel) {
        // Toujours posé sur le bord bas de l'écran ; seule la place de gauche à droite change.
        const x = this.drag?.id === entry.id ? this.drag.x
          : saved ? clamp(saved.x * W, w / 2, Math.max(w / 2, W - w / 2)) - origin.left : row[i];
        pos = { x, y: H - h / 2 - origin.top };
      }
      else if (this.drag?.id === entry.id) pos = this.drag;
      else if (saved) pos = {
        x: clamp(saved.x * W, w / 2, W - w / 2) - origin.left,
        y: clamp(saved.y * H, h / 2, H - h / 2) - origin.top
      };
      else {
        // Dans la ronde : un portrait agrandi grandit autour de sa place, mais on le repousse vers l'intérieur pour
        // qu'il ne dépasse jamais du haut (ni des côtés, ni du bas) de l'écran.
        const p = pointAt(path, mid + (i - (n - 1) / 2) * step);
        const m = 12;   // marge : le flottement monte le portrait de 9 px
        pos = {
          x: clamp(p.x + origin.left, w / 2 + m, Math.max(w / 2 + m, W - w / 2 - m)) - origin.left,
          y: clamp(p.y + origin.top, h / 2 + m, Math.max(h / 2 + m, H - h / 2 - m)) - origin.top
        };
      }
      const box = { x: pos.x, y: pos.y, w, h };
      this.layout.set(entry.id, box);
      let el = this.nodes.get(entry.id);
      if (!el) {
        el = this.createNode(entry);
        // Entrée : part du centre de l'écran, comme un esprit qui rejoint la ronde.
        // Mode light novel : il monte du bas de l'écran.
        this.place(el, novel ? { ...box, y: box.y + box.h } : { x: path.cx, y: path.cy, w: box.w, h: box.h });
        void el.offsetWidth;
        el.classList.remove("bt-enter");
      }
      this.updateNode(el, entry, stage, hands.get(entry.id));
      el.classList.toggle("bt-moved", !!saved);
      el.classList.toggle("bt-back-row", novel && h > H * NOVEL_HEIGHT * setting("scale") * 1.05);
      if (novel) this.liftName(el, box, obstacles);
      this.place(el, box);
    });

    for (const [id, el] of this.nodes) {
      if (seen.has(id)) continue;
      this.nodes.delete(id);
      el.classList.add("bt-leave");
      setTimeout(() => el.remove(), 450);
    }
    if (this.menuFor && !seen.has(this.menuFor)) this.closeMenu();
    Voice.apply();

    if (hidden.length) {
      if (!this.overflow) {
        this.overflow = document.createElement("div");
        this.overflow.className = "bt-overflow";
        this.root.append(this.overflow);
      }
      const pos = novel
        ? { x: area.x0 + 30, y: Math.min(area.y1, ...obstacles.filter(o => o.left < area.x0 + 60).map(o => o.top)) - 32 }
        : pointAt(path, mid + (-(n - 1) / 2 - 0.8) * step);
      this.overflow.style.left = `${pos.x}px`;
      this.overflow.style.top = `${pos.y}px`;
      this.overflow.textContent = `+${hidden.length}`;
      this.overflow.dataset.tooltip = plural("Overflow", hidden.length, { names: hidden.map(e => esc(e.name)).join(", ") });
    } else {
      this.overflow?.remove();
      this.overflow = null;
    }

    // Mode light novel : la rangée peut glisser pendant qu'on tire le curseur de taille, le menu ne doit pas la suivre.
    if (this.menuFor && !(novel && this.preview)) this.positionMenu();
  },

  // Mode light novel : les portraits passent derrière la barre d'action et la liste des joueurs ; leur nom se place
  // juste au-dessus de ce qui le cacherait.
  liftName(el, box, obstacles) {
    const half = Math.max(60, el.querySelector(".bt-name").offsetWidth / 2);
    const bottom = box.y + box.h / 2;
    const tops = obstacles.filter(o => o.left < box.x + half && o.right > box.x - half).map(o => o.top);
    el.style.setProperty("--bt-lift", `${Math.max(4, bottom - Math.min(bottom, ...tops) + 4)}px`);
  },

  createNode(entry) {
    const el = document.createElement("div");
    el.className = "bt-pt bt-enter";
    el.dataset.id = entry.id;
    el.innerHTML = `<div class="bt-float"><div class="bt-bust"><img alt="" draggable="false"></div><div class="bt-name"><span class="bt-label"></span><button type="button" class="bt-peek"><i class="fa-solid fa-eye"></i></button></div></div>`;
    // Œil sur la cartouche (custom) : cacher ce portrait chez moi, le temps de la session (rechargement = réaffiché).
    // Caché, il ne reste que la cartouche, avec l'œil barré pour le réafficher.
    const peek = el.querySelector(".bt-peek");
    peek.addEventListener("pointerdown", event => event.stopPropagation());
    peek.addEventListener("dblclick", event => event.stopPropagation());
    peek.addEventListener("click", event => {
      event.stopPropagation();
      const id = el.dataset.id;
      if (this.tucked.has(id)) this.tucked.delete(id);
      else this.tucked.add(id);
      if (this.menuFor === id) this.closeMenu();
      this.render();
    });
    const float = el.querySelector(".bt-float");
    float.style.setProperty("--bt-dur", `${(4.2 + Math.random() * 2).toFixed(2)}s`);
    float.style.setProperty("--bt-delay", `${(-Math.random() * 5).toFixed(2)}s`);
    el.addEventListener("click", event => {
      event.stopPropagation();
      if (el._btDragged) return;   // fin d'un glissé : pas de menu
      this.openMenu(el.dataset.id);
    });
    el.addEventListener("pointerdown", event => this.startDrag(event, el));
    el.addEventListener("dblclick", event => {
      event.stopPropagation();
      this.closeMenu();
      const entry = readStage().entries.find(e => e.id === el.dataset.id);
      if (entry && readPositions()[placeKey(entry)]) savePosition(entry, null);
    });
    el._btView = makeRigView(el.querySelector(".bt-bust"));
    this.root.append(el);
    this.nodes.set(entry.id, el);
    return el;
  },

  // Glisser un portrait : chacun peut déplacer tous les portraits sur son écran. Sous 5 px, c'est un simple clic.
  drag: null,
  startDrag(event, el) {
    if (event.button !== 0 || event.target.closest(".bt-hand")) return;
    const id = el.dataset.id;
    const box = this.layout.get(id);
    if (!box) return;
    const sx = event.clientX, sy = event.clientY;
    let moving = false;
    const move = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moving) {
        if (Math.hypot(dx, dy) < 5) return;
        moving = true;
        el.classList.add("bt-drag");
      }
      const o = this.root.getBoundingClientRect();
      const x = clamp(box.x + dx, box.w / 2 - o.left, window.innerWidth - box.w / 2 - o.left);
      const y = readStage().novel ? box.y : clamp(box.y + dy, box.h / 2 - o.top, window.innerHeight - box.h / 2 - o.top);
      this.drag = { id, x, y };
      const b = { ...box, x, y };
      this.layout.set(id, b);
      this.place(el, b);
      if (this.menuFor === id) this.positionMenu();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!moving) return;
      el.classList.remove("bt-drag");
      el._btDragged = true;
      setTimeout(() => { el._btDragged = false; }, 0);
      const d = this.drag;
      this.drag = null;
      const entry = readStage().entries.find(e => e.id === id);
      if (!entry || !d) return;
      const o = this.root.getBoundingClientRect();
      savePosition(entry, { x: (d.x + o.left) / window.innerWidth, y: (d.y + o.top) / window.innerHeight });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  },

  updateNode(el, entry, stage, hand) {
    if (el.dataset.src !== entry.img) {
      el.dataset.src = entry.img;
      // Image d'origine, sans miniature : ni recadrée ni recompressée. Sa taille réelle sert au cadre.
      const src = entry.img;
      const img = setMedia(el.querySelector(".bt-bust").querySelector("img, video"), src);
      img.onload = img.onloadedmetadata = () => { if (el.dataset.src === src) rememberSize(src, img); };
    }
    el._btView.set(entry.rig);
    el.querySelector(".bt-label").textContent = entry.name;
    const tucked = this.tucked.has(entry.id);
    el.classList.toggle("bt-tucked", tucked);
    el.classList.toggle("bt-veiled", !!entry.veiled);
    const peekBtn = el.querySelector(".bt-peek"), peekIcon = peekBtn.firstElementChild;
    const peekTip = t(tucked ? "Menu.Unpeek" : "Menu.Peek");
    peekIcon.classList.toggle("fa-eye", !tucked);
    peekIcon.classList.toggle("fa-eye-slash", tucked);
    peekBtn.dataset.tooltip = peekTip;
    peekBtn.setAttribute("aria-label", peekTip);
    el.classList.toggle("bt-pc", entry.pc);
    el.classList.toggle("bt-mirror", !!entry.mirror);
    el.classList.toggle("bt-focus", stage.focus === entry.id);
    el.classList.toggle("bt-can", canEdit(game.user, entry));
    if (entry.color) el.style.setProperty("--bt-aura", entry.color);
    else el.style.removeProperty("--bt-aura");
    let badge = el.querySelector(".bt-emote");
    if (entry.emote) {
      if (badge?.textContent !== entry.emote) {
        badge?.remove();
        badge = document.createElement("div");
        badge.className = "bt-emote";
        badge.textContent = entry.emote;
        el.querySelector(".bt-float").append(badge);
      }
    } else badge?.remove();
    let raised = el.querySelector(".bt-hand");
    if (hand) {
      if (!raised) {
        raised = document.createElement("div");
        raised.className = "bt-hand";
        raised.innerHTML = `<i class="fa-solid fa-hand"></i><b></b>`;
        // Ma propre main : un clic la baisse sans ouvrir le menu. Sinon (MJ), le clic ouvre le menu du portrait.
        raised.addEventListener("click", event => {
          if (raised.dataset.user !== game.user.id) return;
          event.stopPropagation();
          request("lowerHand", { userId: game.user.id });
        });
        el.querySelector(".bt-float").append(raised);
      }
      raised.dataset.user = hand.userId;
      raised.querySelector("b").textContent = hand.rank;
      raised.dataset.tooltip = hand.userId === game.user.id ? t("Hand.Lower") : t("Hand.Raised", { rank: ordinal(hand.rank) });
    } else raised?.remove();
  },

  place(el, box) {
    el.style.left = `${box.x - box.w / 2}px`;
    el.style.top = `${box.y - box.h / 2}px`;
    el.style.width = `${box.w}px`;
    el.style.height = `${box.h}px`;
  },

  /* ----- menu du portrait ----- */

  openMenu(id) {
    const entry = describe(readStage().entries.find(e => e.id === id) ?? {});
    if (!entry) return;
    if (this.menuFor === id) return this.closeMenu();
    this.closeMenu();
    this.menuFor = id;
    const gm = game.user.isGM;
    // Portrait d'un autre : seulement la taille, chez moi.
    const full = canEdit(game.user, entry);
    const btn = (act, icon, tip, on = false, extra = "") =>
      `<button type="button" data-act="${act}" ${extra} class="${on ? "bt-on" : ""}" data-tooltip="${tip}" aria-label="${tip}">${icon}</button>`;
    const emotes = EMOTES.map(e => btn("emote", e, t("Menu.Emote"), entry.emote === e, `data-emote="${e}"`)).join("");
    const stage = readStage();
    // Main : le joueur lève / baisse la sienne ; le MJ, si une main est levée sur ce portrait, donne la parole ou baisse.
    const key = handKey();
    const mine = handOf(game.user.id, stage);
    const here = stage.hands.find(h => handEntry(h, stage.entries)?.id === id);
    const hand = gm
      ? (here ? btn("floor", `<i class="fa-solid fa-microphone"></i>`, t("Hand.GiveFloorTo", { name: esc(game.users.get(here.userId)?.name) }))
        + btn("lower", `<i class="fa-solid fa-hand-back-fist"></i>`, t("Hand.Lower")) : "")
      : btn("hand", `<i class="fa-solid fa-hand"></i>`, `${t(mine ? "Hand.Lower" : "Hand.Raise")}${key ? ` (${key})` : ""}`, !!mine);
    this.menu = document.createElement("div");
    this.menu.className = "bt-menu";
    // Taille : le MJ la donne à tout le monde ; un joueur la change chez lui seulement (et peut revenir à celle du MJ).
    const current = shownSize(entry);
    const sizeTip = esc(t(gm ? "Menu.Size" : "Menu.SizeLocal"));
    const mainRows = full ? `<div class="bt-row">${emotes}</div><div class="bt-row">`
      + hand
      + btn("mirror", `<i class="fa-solid fa-arrows-left-right"></i>`, t("Menu.Mirror"), entry.mirror)
      + (gm ? btn("focus", `<i class="fa-solid fa-star"></i>`, t("Menu.Focus"), stage.focus === id) : "")
      + (gm ? btn("rename", `<i class="fa-solid fa-signature"></i>`, t("Menu.Rename")) : "")
      + (entry.actorId ? btn("sheet", `<i class="fa-solid fa-id-card"></i>`, t("Menu.Sheet")) : "")
      + (gm ? btn("veil", `<i class="fa-solid fa-${entry.veiled ? "eye-slash" : "eye"}"></i>`, t(entry.veiled ? "Menu.Unveil" : "Menu.Veil"), !!entry.veiled) : "")
      + btn("rig", `<i class="fa-solid fa-images"></i>`, t("Menu.Rig"))
      + (stage.mic ? btn("voice", `<i class="fa-solid fa-microphone-lines"></i>`, t("Menu.Voice"), Voice.entry(stage)?.id === id) : "")
      + btn("remove", `<i class="fa-solid fa-xmark"></i>`, t("Remove"), false, `data-danger`)
      + `</div>` : "";
    this.menu.innerHTML = mainRows
      // Curseur : aperçu en tirant, enregistré au lâcher. Double-clic sur le curseur : 100 %.
      + `<div class="bt-row bt-size" data-tooltip="${sizeTip}">`
      + `<i class="fa-solid fa-up-right-and-down-left-from-center"></i>`
      + `<input type="range" min="${SIZE_MIN}" max="${SIZE_MAX}" step="1" value="${current === ORIGINAL ? 100 : current}" aria-label="${sizeTip}">`
      + `<output></output></div>`
      // Tailles toutes prêtes : 0 = 100 %, 1 à 5 (réglage « sizePresets ») et taille originale de l'image ; un second clic sur
      // le bouton actif revient à 100 %. Joueur : bouton pour revenir à la taille du MJ.
      + `<div class="bt-row bt-presets">`
      + btn("preset", "0", "100 %", false, `data-scale="100"`)
      + sizePresets().map((v, i) => btn("preset", String(i + 1), `${v} %`, false, `data-scale="${v}"`)).join("")
      + btn("preset", `<i class="fa-solid fa-image"></i>`, t("Menu.Original"), false, `data-scale="${ORIGINAL}"`)
      + (gm ? "" : btn("sync", `<i class="fa-solid fa-link"></i>`, t("Menu.SizeSync"), false, localSize(entry) === null ? "disabled" : ""))
      + `</div>`;
    const slider = this.menu.querySelector(".bt-size input");
    const out = this.menu.querySelector(".bt-size output");
    const presets = [...this.menu.querySelectorAll('[data-act="preset"]')];
    const sync = this.menu.querySelector('[data-act="sync"]');
    const show = scale => {
      out.textContent = scale === ORIGINAL ? "1:1" : `${scale} %`;
      presets.forEach(b => b.classList.toggle("bt-on", b.dataset.scale === String(scale)));
    };
    show(current);
    const preview = scale => {
      show(scale);
      this.preview = { id, scale };
      this.render();
    };
    // MJ : chez tout le monde. Joueur : chez moi (et le bouton « revenir à la taille du MJ » s'active).
    const commit = scale => {
      if (gm) return request("resize", { id, scale });
      if (sync) sync.disabled = false;
      saveLocalSize(entry, scale);
    };
    // Choix immédiat (boutons, double-clic) : aperçu tout de suite et enregistrement.
    this.setSize = scale => {
      if (scale !== ORIGINAL) slider.value = scale;
      preview(scale);
      commit(scale);
    };
    this.syncSize = () => {
      const shared = sharedSize(entry);
      if (shared !== ORIGINAL) slider.value = shared;
      preview(shared);
      sync.disabled = true;
      saveLocalSize(entry, null);
    };
    slider.addEventListener("input", () => preview(Number(slider.value)));
    slider.addEventListener("change", () => commit(Number(slider.value)));
    slider.addEventListener("dblclick", () => this.setSize(100));
    this.menu.addEventListener("click", event => {
      event.stopPropagation();
      const b = event.target.closest("button[data-act]");
      if (!b) return;
      const act = b.dataset.act;
      if (act === "emote") request("emote", { id, emote: b.dataset.emote });
      else if (act === "mirror") request("mirror", { id });
      else if (act === "focus") request("focus", { id });
      else if (act === "veil") { this.closeMenu(); request("veil", { id }); return; }
      else if (act === "rename") { this.closeMenu(); promptRename(entry); return; }
      else if (act === "sheet") { this.closeMenu(); actorOf(entry)?.sheet?.render(true); return; }
      else if (act === "rig") { this.closeMenu(); editRig(entry); return; }
      else if (act === "voice") {
        // Second clic : retour au choix automatique.
        const key = posKey(entry);
        game.settings.set(ID, "voiceAs", setting("voiceAs") === key ? "" : key)
          .then(() => b.classList.toggle("bt-on", Voice.entry()?.id === id));
        return;
      }
      else if (act === "remove") { this.closeMenu(); request("remove", { id }); return; }
      else if (act === "hand") { this.closeMenu(); toggleHand(id); return; }
      else if (act === "floor") { this.closeMenu(); giveFloor(here.userId); return; }
      else if (act === "lower") { this.closeMenu(); request("lowerHand", { userId: here.userId }); return; }
      else if (act === "sync") { this.syncSize?.(); return; }
      else if (act === "preset") { this.setSize?.(b.classList.contains("bt-on") ? 100 : b.dataset.scale === ORIGINAL ? ORIGINAL : Number(b.dataset.scale)); return; }
      if (act === "emote" || act === "mirror" || act === "focus") b.classList.toggle("bt-on");
      if (act === "emote") this.menu.querySelectorAll('[data-act="emote"]').forEach(x => x !== b && x.classList.remove("bt-on"));
    });
    this.root.append(this.menu);
    this.positionMenu();
  },

  positionMenu() {
    const box = this.layout.get(this.menuFor);
    if (!box || !this.menu) return;
    const mw = this.menu.offsetWidth, mh = this.menu.offsetHeight;
    const below = box.y < window.innerHeight / 2;
    const x = clamp(box.x - mw / 2, 8, window.innerWidth - mw - 8);
    const y = below ? box.y + box.h / 2 + 8 : box.y - box.h / 2 - mh - 8;
    this.menu.style.left = `${x}px`;
    this.menu.style.top = `${clamp(y, 8, window.innerHeight - mh - 8)}px`;
  },

  closeMenu() {
    if (this.preview) {   // aperçu non enregistré (MJ déconnecté…) : retour à la taille partagée
      this.preview = null;
      this.render();
    }
    this.menu?.remove();
    this.menu = null;
    this.menuFor = null;
  },

  /* ----- parole et bulles ----- */

  // État « parle » (halo + petit sursaut). Point d'entrée de la future voix Discord.
  speak(id, ms = 1500) {
    const el = this.nodes.get(id);
    if (!el) return;
    el.classList.add("bt-speak");
    clearTimeout(el._btSpeak);
    el._btSpeak = setTimeout(() => { el.classList.remove("bt-speak"); Voice.apply(); }, ms);
    Voice.apply();
  },

  say(id, text, { emote = false } = {}) {
    const box = this.layout.get(id);
    const el = this.nodes.get(id);
    if (!box || !el || !this.path) return;
    this.speak(id, Math.min(6000, 1200 + text.length * 45));
    el._btBubble?.remove();
    const bubble = document.createElement("div");
    bubble.className = `bt-bubble${emote ? " bt-bubble-emote" : ""}`;
    bubble.innerHTML = `<b>${esc(el.querySelector(".bt-label").textContent)}</b>${esc(text)}`;
    this.root.append(bubble);
    el._btBubble = bubble;
    // La bulle se place du côté intérieur de l'écran, vers le centre de la ronde.
    const dx = this.path.cx - box.x, dy = this.path.cy - box.y, d = Math.hypot(dx, dy) || 1;
    let bx = box.x + dx / d * box.w * 0.9, by = box.y + dy / d * box.h * 0.65;
    const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
    if (readStage().novel) {
      // Au-dessus de la tête ; sans la place (grand portrait), à côté, vers le milieu de l'écran.
      const top = box.y - box.h / 2;
      const above = top - bh - 8 >= 8;
      const side = box.x < this.path.cx ? 1 : -1;
      bx = above ? box.x : box.x + side * (box.w * 0.35 + bw / 2);
      by = above ? top - 8 - bh / 2 : top + box.h * 0.12 + bh / 2;
    }
    bubble.style.left = `${clamp(bx - bw / 2, 8, window.innerWidth - bw - 8)}px`;
    bubble.style.top = `${clamp(by - bh / 2, 8, window.innerHeight - bh - 8)}px`;
    setTimeout(() => {
      bubble.classList.add("bt-fade");
      setTimeout(() => bubble.remove(), 450);
    }, BUBBLE_MS);
  }
};

/* ----------------------------------------------- fiches devant le théâtre */

// Le théâtre passe devant les fenêtres et widgets des autres modules, mais pas devant les fiches ni les dialogues :
// on le découpe là où ils se trouvent (clip-path troué, qui coupe aussi les clics), comme s'il était dessous.
const SHEETS = ".application.sheet, .application.dialog, .app.sheet, .app.dialog";

function windowRect(el) {
  if (!el.isConnected || el.hidden || !(el.checkVisibility?.() ?? true)) return null;
  const r = el.getBoundingClientRect();
  return r.width && r.height ? r : null;
}

// Trous qui se chevauchent : la règle evenodd les rouvrirait. On découpe donc leur réunion en cases disjointes
// (grille tirée des bords de tous les trous) et on fusionne les cases voisines de chaque rangée.
function holesPath(rects) {
  const xs = [...new Set(rects.flatMap(r => [r.left, r.right]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap(r => [r.top, r.bottom]))].sort((a, b) => a - b);
  let d = "";
  for (let j = 0; j < ys.length - 1; j++) {
    const y = (ys[j] + ys[j + 1]) / 2;
    let start = null;
    for (let i = 0; i < xs.length; i++) {
      const x = (xs[i] + xs[i + 1]) / 2;
      const inside = i < xs.length - 1 && rects.some(r => x > r.left && x < r.right && y > r.top && y < r.bottom);
      if (inside && start === null) start = xs[i];
      if (!inside && start !== null) {
        d += `M${start} ${ys[j]}H${xs[i]}V${ys[j + 1]}H${start}Z`;
        start = null;
      }
    }
  }
  return d;
}

const Holes = {
  frame: 0,
  watched: new WeakSet(),
  observer: null,

  start() {
    // Déplacement, redimensionnement, réduction : Foundry réécrit le style ou les classes de la fenêtre.
    this.observer = new MutationObserver(() => this.update());
    // Les fenêtres s'ajoutent et se retirent directement dans <body>.
    new MutationObserver(() => this.update()).observe(document.body, { childList: true });
    this.update();
  },

  update() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.cut();
    });
  },

  cut() {
    const root = Stage.root;
    if (!root) return;
    const o = root.getBoundingClientRect();
    const rects = [];
    for (const el of document.querySelectorAll(SHEETS)) {
      if (!this.watched.has(el)) {
        this.watched.add(el);
        this.observer.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
      }
      const r = windowRect(el);
      if (r) rects.push({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top });
    }
    root.style.clipPath = rects.length
      ? `path(evenodd, "M0 0H${o.width}V${o.height}H0Z${holesPath(rects)}")`
      : "";
  }
};

/* ---------------------------------------------- bouton près du chat */

// Un seul bouton : il ouvre un menu (vers le haut, ou sur le côté quand le chat flotte, barre latérale repliée).
// Pastille sur le bouton quand le théâtre est masqué chez moi ou que le rideau est baissé.
function injectControls() {
  const controls = document.getElementById("chat-controls");
  if (!controls) return;
  let group = controls.querySelector(".bt-controls");
  if (!group) {
    group = document.createElement("div");
    group.className = "bt-controls";
    if (isV12()) group.classList.add("bt-v12");   // pas de style .ui-control avant v13 : le nôtre (CSS)
    group.innerHTML = `<button type="button" class="ui-control icon fa-solid fa-masks-theater" data-bt="menu" aria-expanded="false"></button>`;
    const button = group.firstElementChild;
    button.addEventListener("click", () => Panel.toggle(button));
    // Un acteur glissé depuis l'onglet Acteurs rejoint le théâtre.
    button.addEventListener("dragover", event => event.preventDefault());
    button.addEventListener("drop", event => {
      event.preventDefault();
      const data = (foundry.applications.ux?.TextEditor?.implementation ?? TextEditor).getDragEventData(event);   // v12 : TextEditor global
      if (data?.type !== "Actor") return;
      const actor = fromUuidSync(data.uuid);
      if (!actor?.isOwner) return void ui.notifications.warn(t("Notify.NotOwner"));
      if (!isStaged(actor)) request("addActor", { actorId: actor.id });
    });
    // Bouton œil (custom) : masquer / afficher les portraits chez moi en un clic (comme Alt+H).
    const eye = document.createElement("button");
    eye.type = "button";
    eye.className = "ui-control icon fa-solid fa-eye";
    eye.dataset.bt = "hide";
    eye.addEventListener("click", () => game.settings.set(ID, "hidden", !setting("hidden")));
    group.append(eye);
    const before = controls.querySelector(".control-buttons");
    if (before) controls.insertBefore(group, before);
    else controls.append(group);
  }
  const button = group.querySelector('[data-bt="menu"]');
  const { curtain, hands } = readStage();
  const hidden = !!setting("hidden");
  // Chez le MJ : nombre de mains levées sur le bouton.
  const count = game.user.isGM ? hands.length : 0;
  let badge = button.querySelector(".bt-count");
  if (count) {
    badge ??= button.appendChild(Object.assign(document.createElement("span"), { className: "bt-count" }));
    badge.textContent = count;
  } else badge?.remove();
  const state = [count && plural("Hand.Count", count),
    hidden && t("State.Hidden"), curtain && t("State.Curtain")].filter(Boolean).join(", ");
  const tip = `Better Theater (Custom)${state ? ` (${state})` : ""}`;
  button.classList.toggle("bt-alert", hidden || curtain);
  button.dataset.tooltip = tip;
  button.setAttribute("aria-label", tip);
  const eye = group.querySelector('[data-bt="hide"]');
  if (eye) {
    const eyeTip = t(hidden ? "Panel.Show" : "Panel.Hide");
    eye.classList.toggle("fa-eye", !hidden);
    eye.classList.toggle("fa-eye-slash", hidden);
    eye.classList.toggle("bt-off", hidden);
    eye.dataset.tooltip = eyeTip;
    eye.setAttribute("aria-label", eyeTip);
  }
  Panel.refresh();
}

// Personnages proposés : ceux dont je suis propriétaire (tous pour le MJ), sans les modèles (type « _template »
// de Custom System Builder). Mon personnage attitré d'abord, puis ceux des joueurs, puis l'ordre alphabétique.
function stageableActors() {
  const mine = game.user.character?.id;
  const rank = a => (a.id === mine ? 0 : a.hasPlayerOwner ? 1 : 2);
  return game.actors.filter(a => a.isOwner && !a.type.startsWith("_"))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, game.i18n.lang));
}

const fold = s => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const LIST_MAX = 50;

const Panel = {
  el: null,
  button: null,
  view: "main",   // « main », « actors », « mic » (mon micro) ou « hand » (main levée d'un joueur, depuis la liste des joueurs)
  userId: null,
  query: "",
  lazy: null,

  toggle(button, view = "main", userId = null) {
    if (this.el) return this.close();
    this.button = button;
    this.view = view;
    this.userId = userId;
    this.query = "";
    this.el = document.createElement("div");
    this.el.id = "bt-panel";
    this.el.addEventListener("click", event => this.onClick(event));
    this.el.addEventListener("input", event => {
      if (event.target.matches(".bt-threshold")) return void game.settings.set(ID, "micThreshold", Number(event.target.value));
      if (event.target.matches(".bt-device")) {
        game.settings.set(ID, "micDevice", event.target.value).then(() => { Voice.stop(); Voice.error = null; Voice.sync(); });
        return;
      }
      if (!event.target.matches(".bt-search")) return;
      this.query = event.target.value;
      this.drawList();
    });
    document.body.append(this.el);
    this.button.setAttribute("aria-expanded", "true");
    this.draw();
  },

  close() {
    this.lazy?.disconnect();
    this.el?.remove();
    this.button?.setAttribute("aria-expanded", "false");
    this.el = this.button = this.lazy = null;
    Voice.sync();   // micro ouvert seulement pour le réglage : on le coupe
  },

  // Vue « mon micro » : oui / non, micro à utiliser, sensibilité avec le niveau en direct.
  micView() {
    const on = setting("mic") === "on";
    const stage = readStage();
    const as = Voice.entry(stage);
    const error = !Voice.available() ? "Insecure" : on ? Voice.error : null;
    return `<div class="bt-head"><button type="button" class="bt-back" data-act="back" aria-label="${t("Panel.Back")}"><i class="fa-solid fa-chevron-left"></i></button>`
      + `<span>${t("Panel.MyMic")}</span></div>`
      + this.item("mic-toggle", "fa-microphone", t("Mic.Use"), { on })
      + (error ? `<p class="bt-note bt-warn">${t(`Mic.${error}`, { origin: esc(location.origin) })}</p>` : "")
      + (on && !error ? `<select class="bt-device" aria-label="${t("Mic.Device")}"><option value="">${t("Mic.DefaultDevice")}</option></select>`
        + `<div class="bt-meter"><b></b></div>`
        + `<input type="range" class="bt-threshold" min="${MIC_MIN}" max="${MIC_MAX}" step="1" value="${setting("micThreshold")}" aria-label="${t("Mic.Threshold")}">`
        + `<p class="bt-note">${t("Mic.Threshold")}</p>` : "")
      + `<p class="bt-note">${as ? t("Mic.As", { name: esc(describe(as)?.name) }) : t(game.user.isGM ? "Mic.AsNobodyGM" : "Mic.AsNobody")}</p>`
      + (talkKey() ? `<p class="bt-note">${t("Mic.Key", { key: talkKey() })}</p>` : "")
      + `<p class="bt-note">${t("Mic.Privacy")}</p>`;
  },

  // Les noms des micros ne sont donnés par le navigateur qu'une fois l'accès accordé.
  async fillDevices() {
    const select = this.el?.querySelector(".bt-device");
    if (!select) return;
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const current = setting("micDevice");
    for (const d of devices) {
      if (d.kind !== "audioinput" || !d.deviceId || d.deviceId === "default" || d.deviceId === "communications") continue;
      select.add(new Option(d.label || d.deviceId.slice(0, 8), d.deviceId, false, d.deviceId === current));
    }
  },

  meter(db, on) {
    const bar = this.el?.querySelector(".bt-meter b");
    if (!bar) return;
    bar.style.width = `${clamp((db - MIC_MIN) / (MIC_MAX - MIC_MIN), 0, 1) * 100}%`;
    bar.classList.toggle("bt-on", on);
  },

  // Le théâtre a changé (ou le masquage) : on redessine, sans perdre la recherche en cours.
  refresh() {
    if (!this.el) return;
    if (!this.button?.isConnected) return this.close();
    if (this.view === "hand" && !handOf(this.userId)) return this.close();
    if (this.view === "actors") this.drawList();
    else this.draw();
  },

  item(act, icon, label, { on = false, danger = false, more = false, disabled = false, tail = null, user = null } = {}) {
    return `<button type="button" class="bt-item${on ? " bt-on" : ""}" data-act="${act}"${user ? ` data-user="${user}"` : ""}`
      + `${danger ? " data-danger" : ""}${disabled ? " disabled" : ""}>`
      + `<i class="fa-solid ${icon}"></i><span>${label}</span>`
      + (on ? `<i class="fa-solid fa-check bt-tail"></i>` : more ? `<i class="fa-solid fa-chevron-right bt-tail"></i>`
        : tail ? `<i class="fa-solid ${tail} bt-tail"></i>` : "")
      + `</button>`;
  },

  // MJ : mains levées dans l'ordre de la file ; un clic donne la parole.
  handItems(stage) {
    if (!stage.hands.length) return "";
    return `<div class="bt-label">${t("Hand.Heading")}</div>`
      + stage.hands.map((h, i) => {
        const user = game.users.get(h.userId);
        const entry = handEntry(h, stage.entries);
        const name = entry ? describe(entry)?.name : user?.character?.name;
        const label = `${i + 1}. ${esc(user?.name ?? "?")}${name ? ` <small>${esc(name)}</small>` : ""}`;
        return this.item("floor", "fa-hand", label, { tail: "fa-microphone", user: h.userId });
      }).join("")
      + this.item("lower-all", "fa-hand-back-fist", t(stage.hands.length > 1 ? "Hand.LowerAll" : "Hand.Lower"))
      + `<div class="bt-sep"></div>`;
  },

  draw() {
    this.lazy?.disconnect();
    const stage = readStage();
    const hidden = !!setting("hidden");
    let html;
    if (this.view === "hand") {
      const user = game.users.get(this.userId);
      html = `<div class="bt-head"><i class="fa-solid fa-hand"></i><span>${esc(user?.name ?? "?")}</span></div>`
        + this.item("floor", "fa-microphone", t("Hand.GiveFloor"), { user: this.userId })
        + this.item("lower", "fa-hand-back-fist", t("Hand.Lower"), { user: this.userId });
    } else if (this.view === "mic") {
      html = this.micView();
    } else if (this.view === "actors") {
      const search = game.user.isGM || stageableActors().length > 8;
      html = `<div class="bt-head"><button type="button" class="bt-back" data-act="back" aria-label="${t("Panel.Back")}"><i class="fa-solid fa-chevron-left"></i></button>`
        + `<span>${t(game.user.isGM ? "Panel.AddCharacter" : "Panel.MyCharacters")}</span></div>`
        + (search ? `<input type="search" class="bt-search" placeholder="${t("Panel.Search")}" value="${esc(this.query)}">` : "")
        + `<div class="bt-list"></div>`;
    } else if (game.user.isGM) {
      html = this.handItems(stage)
        + this.item("image", "fa-image", t("Panel.AddImage"))
        + this.item("actors", "fa-user-plus", t("Panel.AddCharacter"), { more: true })
        + this.item("novel", "fa-people-line", t("Panel.Novel"), { on: stage.novel })
        + this.item("mic-mode", "fa-microphone-lines", t("Panel.Mic"), { on: stage.mic })
        + this.item("mic", "fa-microphone", t("Panel.MyMic"), { more: true })
        + this.item("curtain", "fa-person-booth", t("Panel.Curtain"), { on: stage.curtain })
        + this.item("hide", "fa-eye-slash", t("Panel.Hide"), { on: hidden })
        + this.item("clear", "fa-trash", t("Panel.Clear"), { danger: true, disabled: !stage.entries.length });
    } else {
      const mine = stageableActors();
      const staged = mine.filter(isStaged);
      html = "";
      if (mine.length === 1 && !staged.length) html += this.item("add", "fa-user-plus", t("Panel.AddName", { name: esc(mine[0].name) }));
      if (mine.length > 1) html += this.item("actors", "fa-user-plus",
        t(staged.length < mine.length ? "Panel.AddMyCharacter" : "Panel.MyCharacters"), { more: true });
      html += this.item("mic", "fa-microphone", t("Panel.MyMic"), { more: true });
      html += this.item("hide", "fa-eye-slash", t("Panel.Hide"), { on: hidden });
      if (staged.length) html += this.item("remove-mine", "fa-user-minus",
        staged.length > 1 ? t("Panel.RemoveMine", { count: staged.length }) : t("Panel.RemoveName", { name: esc(staged[0].name) }), { danger: true });
    }
    this.el.innerHTML = html;
    this.el.classList.toggle("bt-wide", this.view === "actors" || this.view === "mic");
    if (this.view === "actors") this.drawList();
    if (this.view === "mic") this.fillDevices();
    this.position();
    this.el.querySelector(".bt-search")?.focus();
  },

  drawList() {
    const list = this.el?.querySelector(".bt-list");
    if (!list) return;
    this.lazy?.disconnect();
    const top = list.scrollTop;   // cocher une ligne redessine la liste : on garde la position
    const q = fold(this.query.trim());
    const found = stageableActors().filter(a => !q || fold(a.name).includes(q));
    const shown = found.slice(0, LIST_MAX);
    list.innerHTML = shown.map(a => {
      const on = isStaged(a);
      return `<button type="button" class="bt-item bt-actor${on ? " bt-on" : ""}" data-act="actor" data-actor="${a.id}">`
        + `<img alt="" draggable="false"><span>${esc(a.name)}</span>`
        + `<i class="fa-solid ${on ? "fa-check" : "fa-plus"} bt-tail"></i></button>`;
    }).join("")
      + (!found.length ? `<p class="bt-note">${t("Panel.NoCharacter")}</p>` : "")
      + (found.length > LIST_MAX ? `<p class="bt-note">${t("Panel.More", { count: found.length - LIST_MAX })}</p>` : "");
    // Vignettes tirées seulement quand la ligne apparaît : certaines images de fiche sont énormes.
    this.lazy = new IntersectionObserver(seen => {
      for (const { isIntersecting, target } of seen) {
        if (!isIntersecting) continue;
        this.lazy.unobserve(target);
        const img = target.querySelector("img");
        thumbnail(describe({ actorId: target.dataset.actor })?.img ?? FALLBACK_IMG).then(src => setMedia(img, src));
      }
    }, { root: list });
    list.querySelectorAll(".bt-actor").forEach(row => this.lazy.observe(row));
    list.scrollTop = top;
    this.position();
  },

  position() {
    if (!this.el || !this.button) return;
    const r = this.button.getBoundingClientRect();
    const w = this.el.offsetWidth, h = this.el.offsetHeight;
    // Liste des joueurs (en bas à gauche) : à droite de la ligne. Chat flottant : à gauche du bouton. Sinon au-dessus.
    const players = !!this.button.closest("#players");
    const side = !!this.button.closest("#chat-notifications");
    const x = players ? r.right + 6 : side ? r.left - w - 6 : r.right - w;
    const y = players || side ? r.bottom - h : r.top - h - 6;
    this.el.style.left = `${clamp(x, 8, window.innerWidth - w - 8)}px`;
    this.el.style.top = `${clamp(y, 8, window.innerHeight - h - 8)}px`;
  },

  async onClick(event) {
    const b = event.target.closest("button[data-act]");
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (act === "actors" || act === "mic" || act === "back") {
      this.view = act === "back" ? "main" : act;
      this.query = "";
      this.draw();
      return Voice.sync();
    }
    if (act === "mic-toggle") return Voice.enable(setting("mic") !== "on");
    if (act === "mic-mode") return request("mic");
    if (act === "actor") return toggleActor(game.actors.get(b.dataset.actor));
    if (act === "hide") return game.settings.set(ID, "hidden", !setting("hidden"));
    if (act === "curtain") return request("curtain");
    if (act === "novel") return request("novel");
    const mine = stageableActors();
    this.close();
    if (act === "floor") return giveFloor(b.dataset.user);
    if (act === "lower") return request("lowerHand", { userId: b.dataset.user });
    if (act === "lower-all") return request("lowerAll");
    if (act === "image") pickImage();
    else if (act === "add") request("addActor", { actorId: mine[0]?.id });
    else if (act === "remove-mine") mine.filter(isStaged).forEach(a => request("removeActor", { actorId: a.id }));
    else if (act === "clear") {
      const ok = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Clear.Title") },
        content: `<p>${t("Clear.Content")}</p>`,
        rejectClose: false
      });
      if (ok) request("clear");
    }
  }
};

/* ------------------------------------------------------------- bulles */

// Foundry v14 envoie par défaut en mode « Public », classé hors personnage et sans orateur : c'est pourtant ce que
// les joueurs tapent pour faire parler leur personnage (choix de l'auteur : ces lignes font des bulles). Chez l'auteur,
// avant l'envoi, on retient donc le personnage qui parle (jeton sélectionné, sinon personnage attitré). /ooc n'en
// fait pas : c'est le seul vrai hors-personnage.
function onChatInput(chat, text, chatData) {
  const [command] = chat.constructor.parse(text);
  if (command === "none" && chatData.speaker?.actor) foundry.utils.setProperty(chatData, `flags.${ID}.speaker`, chatData.speaker.actor);
}

// Réplique dite par un personnage du théâtre : texte simple, ni jet ni carte de fiche, ni message privé, hors /ooc.
function onChatMessage(message) {
  if (!setting("bubbles") || !message.visible || message.isRoll || message.whisper?.length) return;
  const styles = CONST.CHAT_MESSAGE_STYLES;
  const actorId = message.style === styles.OOC ? message.flags?.[ID]?.speaker : message.speaker?.actor;
  const entry = actorId && readStage().entries.find(e => e.actorId === actorId);
  if (!entry) return;
  const html = String(message.content ?? "");
  if (/<(div|table|section|img|video|form|ol|ul)\b/i.test(html)) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = html.replace(/<br\s*\/?>/gi, " ");
  let text = tmp.textContent.replace(/\s+/g, " ").trim();
  if (!text) return;
  if (text.length > 220) text = `${text.slice(0, 217)}…`;
  Stage.say(entry.id, text, { emote: message.style === styles.EMOTE });
}

/* ------------------------------------------------------------------ hooks */

Hooks.once("init", () => {
  const reg = (key, data) => game.settings.register(ID, key, { config: false, ...data });
  reg("stage", {
    scope: "world", type: Object, default: { entries: [], focus: null, curtain: false, hands: [] },
    onChange: () => { Stage.render(); Voice.onStage(); injectControls(); onHandsChanged(); }
  });
  reg("max", {
    scope: "world", config: true, type: Number, default: 12,
    choices: { 8: "8", 10: "10", 12: "12", 16: "16" },
    name: "BTHEATER.Settings.Max.Name",
    hint: "BTHEATER.Settings.Max.Hint",
    onChange: () => Stage.render()
  });
  reg("bubbles", {
    scope: "world", config: true, type: Boolean, default: true,
    name: "BTHEATER.Settings.Bubbles.Name",
    hint: "BTHEATER.Settings.Bubbles.Hint",
  });
  reg("scale", {
    scope: "client", config: true, type: Number, default: 1,
    choices: { 0.75: "BTHEATER.Settings.Scale.Small", 1: "BTHEATER.Settings.Scale.Normal", 1.25: "BTHEATER.Settings.Scale.Large" },
    name: "BTHEATER.Settings.Scale.Name",
    hint: "BTHEATER.Settings.Scale.Hint",
    onChange: () => Stage.render()
  });
  reg("sizePresets", {
    scope: "world", config: true, type: String, default: SIZE_PRESETS,
    name: "BTHEATER.Settings.SizePresets.Name",
    hint: "BTHEATER.Settings.SizePresets.Hint"
  });
  // Apparence (custom) : flottement, opacité et fondu des bords des portraits, sur cet ordinateur seulement.
  reg("float", {
    scope: "client", config: true, type: Boolean, default: true,
    name: "BTHEATER.Settings.Float.Name",
    hint: "BTHEATER.Settings.Float.Hint",
    onChange: () => Stage.render()
  });
  reg("opacity", {
    scope: "client", config: true, type: Number, default: 94,
    range: { min: 10, max: 100, step: 1 },
    name: "BTHEATER.Settings.Opacity.Name",
    hint: "BTHEATER.Settings.Opacity.Hint",
    onChange: () => Stage.render()
  });
  reg("vignette", {
    scope: "client", config: true, type: Number, default: 38,
    range: { min: 0, max: 95, step: 1 },
    name: "BTHEATER.Settings.Vignette.Name",
    hint: "BTHEATER.Settings.Vignette.Hint",
    onChange: () => Stage.render()
  });
  // Mode micro (custom) : effets communs à toute la table, micro propre à chaque ordinateur (menu « Mon micro »).
  reg("micGray", {
    scope: "world", config: true, type: Number, default: 85,
    range: { min: 0, max: 100, step: 5 },
    name: "BTHEATER.Settings.MicGray.Name",
    hint: "BTHEATER.Settings.MicGray.Hint",
    onChange: () => Stage.render()
  });
  reg("micJump", {
    scope: "world", config: true, type: Number, default: 5,
    range: { min: 0, max: 20, step: 1 },
    name: "BTHEATER.Settings.MicJump.Name",
    hint: "BTHEATER.Settings.MicJump.Hint",
    onChange: () => Stage.render()
  });
  reg("micBounce", {
    scope: "world", config: true, type: Boolean, default: false,
    name: "BTHEATER.Settings.MicBounce.Name",
    hint: "BTHEATER.Settings.MicBounce.Hint",
    onChange: () => Stage.render()
  });
  reg("mic", { scope: "client", type: String, default: "ask" });   // « ask », « on » ou « off »
  reg("micDevice", { scope: "client", type: String, default: "" });
  reg("micThreshold", { scope: "client", type: Number, default: -48 });   // dB
  reg("voiceAs", { scope: "client", type: String, default: "" });   // portrait que je fais parler (posKey)
  reg("handSound", {
    scope: "client", config: true, type: Boolean, default: true,
    name: "BTHEATER.Settings.HandSound.Name",
    hint: "BTHEATER.Settings.HandSound.Hint"
  });
  reg("hidden", {
    scope: "client", type: Boolean, default: false,
    onChange: () => { Stage.render(); injectControls(); }
  });
  // Tailles choisies chez moi par un joueur (voir saveLocalSize).
  reg("localSizes", {
    scope: "client", type: Object, default: {},
    onChange: () => Stage.render()
  });
  // Portraits posés à la main sur mon écran (voir savePosition).
  reg("positions", {
    scope: "client", type: Object, default: {},
    onChange: () => Stage.render()
  });

  // Réglages et raccourcis : Foundry traduit lui-même ces clés à l'affichage (les textes ne sont pas encore chargés à l'init).
  game.keybindings.register(ID, "toggle", {
    name: "BTHEATER.Keys.Toggle.Name",
    hint: "BTHEATER.Keys.Toggle.Hint",
    editable: [{ key: "KeyH", modifiers: ["Alt"] }],
    onDown: () => { game.settings.set(ID, "hidden", !setting("hidden")); return true; }
  });
  game.keybindings.register(ID, "talk", {
    name: "BTHEATER.Keys.Talk.Name",
    hint: "BTHEATER.Keys.Talk.Hint",
    editable: [{ key: "KeyK", modifiers: ["Alt"] }],
    onDown: () => {
      if (!readStage().mic) return false;
      Voice.hold(true);
      return true;
    }
  });
  game.keybindings.register(ID, "hand", {
    name: "BTHEATER.Keys.Hand.Name",
    hint: "BTHEATER.Keys.Hand.Hint",
    // Touche à la même place en AZERTY et QWERTY : Foundry lit la position physique (event.code), Alt+M
    // tombait sur la virgule des claviers français.
    editable: [{ key: "KeyL", modifiers: ["Alt"] }],
    onDown: () => {
      if (game.user.isGM) return false;
      toggleHand();
      return true;
    }
  });
});

Hooks.once("ready", () => {
  Stage.build();
  Holes.start();
  injectControls();
  knownHands = new Set(readStage().hands.map(h => h.userId));
  decoratePlayers();
  game.socket.on(SOCKET, onSocket);
  Voice.onStage();
  window.addEventListener("keyup", () => Voice.hold(false), true);
  window.addEventListener("blur", () => Voice.hold(false));
  // Le navigateur garde l'écoute en pause jusqu'au premier geste sur la page.
  for (const type of ["pointerdown", "keydown"]) {
    window.addEventListener(type, () => { if (Voice.ctx?.state === "suspended") Voice.ctx.resume(); }, true);
  }

  window.addEventListener("resize", () => {
    Stage.render();
    Holes.update();
    Panel.close();
  });
  const sidebar = document.getElementById("sidebar");
  if (sidebar) new ResizeObserver(() => Stage.render()).observe(sidebar);
  document.addEventListener("pointerdown", event => {
    if (Stage.menu && !Stage.menu.contains(event.target) && !event.target.closest?.(".bt-pt")) Stage.closeMenu();
    if (Panel.el && !Panel.el.contains(event.target) && !Panel.button?.contains(event.target)) Panel.close();
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    Stage.closeMenu();
    Panel.close();
  });

  if (isLeadGM()) run("prune", {}, game.user);

  game.modules.get(ID).api = {
    add: actor => request("addActor", { actorId: actor?.id ?? actor }),
    remove: actor => request("removeActor", { actorId: actor?.id ?? actor }),
    addImage: (img, name) => request("addImage", { img, name }),
    clear: () => request("clear"),
    lowerHands: () => request("lowerAll"),
    // Fait « parler » un portrait chez tout le monde (entrée du théâtre ou id de personnage).
    speak: (idOrActor, ms = 1500) => {
      const key = idOrActor?.id ?? idOrActor;
      const entry = readStage().entries.find(e => e.id === key || e.actorId === key);
      if (!entry) return;
      Stage.speak(entry.id, ms);
      game.socket.emit(SOCKET, { type: "speak", id: entry.id, ms });
    }
  };
});

Hooks.on("renderChatInput", () => injectControls());
// v12 : pas de hook renderChatInput, la saisie fait partie de l'onglet du chat.
Hooks.on("renderChatLog", () => { if (isV12()) injectControls(); });
Hooks.on("collapseSidebar", () => {
  Panel.close();
  setTimeout(() => Stage.render(), 260);
});
Hooks.on("canvasReady", () => Stage.render());
Hooks.on("clientSettingChanged", key => { if (key === "core.performanceMode") Stage.render(); });
Hooks.on("chatMessage", onChatInput);
Hooks.on("createChatMessage", onChatMessage);
Hooks.on("renderPlayers", () => decoratePlayers());
Hooks.on("renderPlayerList", () => decoratePlayers());   // v12
// Un joueur qui part baisse sa main.
Hooks.on("userConnected", (user, active) => {
  if (!active) Voice.receive({ userId: user.id, id: null });
  if (!active && isLeadGM() && handOf(user.id)) run("lowerHand", { userId: user.id }, game.user);
});

const watched = actor => readStage().entries.some(e => e.actorId === actor?.id);
Hooks.on("updateActor", actor => { if (watched(actor)) Stage.render(); });
Hooks.on("updateUser", () => Stage.render());
Hooks.on("deleteActor", actor => { if (isLeadGM() && watched(actor)) run("prune", {}, game.user); });

// Fiches (ApplicationV2, dont celles de CSB) : bouton dans le menu de l'en-tête.
Hooks.on("getHeaderControlsDocumentSheetV2", (app, controls) => {
  const actor = app.document;
  if (actor?.documentName !== "Actor" || !actor.isOwner) return;
  const staged = isStaged(actor);
  // v12 : un bouton d'en-tête n'a pas de onClick, il appelle l'action du même nom de la fenêtre.
  if (isV12()) try { app.options.actions.betterTheater ??= () => toggleActor(actor); } catch {}
  controls.unshift({
    action: "betterTheater",
    icon: staged ? "fa-solid fa-mask" : "fa-solid fa-masks-theater",
    label: t(staged ? "Remove" : "Add"),
    onClick: () => toggleActor(actor)
  });
});

// Anciennes fiches (Application V1).
Hooks.on("getActorSheetHeaderButtons", (app, buttons) => {
  const actor = app.document ?? app.actor;
  if (!actor?.isOwner) return;
  buttons.unshift({
    label: t("Theater"),
    class: "bt-header",
    icon: "fa-solid fa-masks-theater",
    onclick: () => toggleActor(actor)
  });
});

// Clic droit sur un personnage dans l'onglet Acteurs.
Hooks.on("getActorContextOptions", (app, options) => {
  const actorOfLi = li => game.actors.get((li?.[0] ?? li)?.closest?.("[data-entry-id]")?.dataset.entryId);
  options.push({
    label: t("Add"),
    icon: "fa-solid fa-masks-theater",
    visible: li => { const a = actorOfLi(li); return !!a?.isOwner && !isStaged(a); },
    onClick: (_event, li) => request("addActor", { actorId: actorOfLi(li)?.id })
  }, {
    label: t("Remove"),
    icon: "fa-solid fa-mask",
    visible: li => { const a = actorOfLi(li); return !!a?.isOwner && isStaged(a); },
    onClick: (_event, li) => request("removeActor", { actorId: actorOfLi(li)?.id })
  });
});

// v12 : même menu, ancien format (name / condition / callback, icône en HTML, ligne en jQuery, data-document-id).
Hooks.on("getActorDirectoryEntryContext", (_html, options) => {
  if (!isV12()) return;
  const actorOfLi = li => {
    const el = li?.[0] ?? li;
    return game.actors.get(el?.dataset?.documentId ?? el?.dataset?.entryId);
  };
  options.push({
    name: t("Add"),
    icon: `<i class="fa-solid fa-masks-theater"></i>`,
    condition: li => { const a = actorOfLi(li); return !!a?.isOwner && !isStaged(a); },
    callback: li => request("addActor", { actorId: actorOfLi(li)?.id })
  }, {
    name: t("Remove"),
    icon: `<i class="fa-solid fa-mask"></i>`,
    condition: li => { const a = actorOfLi(li); return !!a?.isOwner && isStaged(a); },
    callback: li => request("removeActor", { actorId: actorOfLi(li)?.id })
  });
});

// HUD du jeton : bouton dans la colonne de droite.
Hooks.on("renderTokenHUD", (hud, html) => {
  const actor = hud.object?.actor;
  if (!actor?.isOwner) return;
  const root = html instanceof HTMLElement ? html : html[0];
  const column = root?.querySelector(".col.right");
  if (!column) return;
  const staged = isStaged(actor);
  // v12 : les icônes du HUD sont des <div> (un <button> y prendrait le style des boutons de Foundry).
  const v12 = isV12();
  const button = document.createElement(v12 ? "div" : "button");
  if (!v12) button.type = "button";
  button.classList.add("control-icon", "bt-hud-button");
  if (staged) button.classList.add("active");
  button.dataset.tooltip = t(staged ? "Remove" : "Add");
  button.innerHTML = `<i class="fa-solid fa-masks-theater"></i>`;
  button.addEventListener("click", event => {
    event.preventDefault();
    toggleActor(actor);
    if (v12 && hud.clear) hud.clear();   // v12 : le HUD se masque par clear()
    else hud.close();
  });
  column.append(button);
});
