// =====================================================================
//  Haushalt-App – Einkaufsliste + Aufgaben mit Ampel + Ordnungs-Score
//  Aufbau (objektorientiert):
//    Session          – Haushaltscode auf dem Gerät speichern
//    Repository       – alle Datenbankzugriffe (Firebase Firestore)
//    ScoreCalculator  – Ampel- und Score-Berechnung
//    Modal            – Dialog von unten
//    Toast            – kurze Hinweismeldung
//    Week             – Kalenderwoche und Wochentage fürs Menü
//    DishCatalog      – Standardgerichte mit Zutaten
//    ItemListField    – Eingabefeld mit entfernbaren Einträgen (Gruppen, Zutaten)
//    MenuSync         – gleicht die Einkaufsliste mit dem Wochenmenü ab
//    ShoppingView     – Einkaufsliste inkl. Vorschläge und Gruppen
//    DishesView       – Gerichte, Wochenmenü, Tagesplan
//    TasksView        – Aufgaben, Ampel, Score
//    App              – setzt alles zusammen
// =====================================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc, deleteField, increment, writeBatch
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const DAY = 86400000; // Millisekunden pro Tag

// ---------- kleine Hilfsfunktion zum Bauen von HTML-Elementen ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(kid));
  }
  return el;
}

// =====================================================================
//  Icons: schlichte Linien-Symbole als SVG (statt Emojis)
// =====================================================================
class Icons {
  static PATHS = {
    home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M10 19.5v-5h4v5"/>',
    tasks: '<path d="M9.5 6H20M9.5 12H20M9.5 18H20"/><path d="m3.5 6 1.3 1.3L7 4.8M3.5 12l1.3 1.3L7 10.8M3.5 18l1.3 1.3L7 16.8"/>',
    cart: '<circle cx="9" cy="20" r="1.3"/><circle cx="18" cy="20" r="1.3"/><path d="M2.5 3.5h3l2.4 11.2a1 1 0 0 0 1 .8h8.8a1 1 0 0 0 1-.8L20.5 8H6"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    edit: '<path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="m13.5 8.5 3 3"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    dish: '<path d="M7 3v7M4.5 3v4.5a2.5 2.5 0 0 0 5 0V3M7 10v11"/><path d="M17.5 21V3c-2.4 1.3-3.5 4-3.5 7 0 2 1.2 3 3.5 3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.2"/>'
  };
  // Liefert ein fertiges Element, Farbe folgt der Textfarbe (currentColor)
  static get(name, size = 22) {
    const el = document.createElement("span");
    el.className = "icon";
    el.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${Icons.PATHS[name]}</svg>`;
    return el;
  }
}

// =====================================================================
//  Session: Haushaltscode (wer denselben Code hat, teilt dieselben Daten)
// =====================================================================
class Session {
  static KEY = "haushalt-code";
  static get() { return localStorage.getItem(Session.KEY); }
  static set(code) { localStorage.setItem(Session.KEY, code); }
  static clear() { localStorage.removeItem(Session.KEY); }

  // Neuer zufälliger Code, 12 Zeichen (ohne verwechselbare Zeichen wie 0/O, 1/I)
  static generate() {
    const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return Array.from(bytes, (b) => abc[b % abc.length]).join("");
  }
  // Eingabe säubern: Großbuchstaben, ohne Leerzeichen/Bindestriche
  static normalize(text) { return text.toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  // Anzeige: XXXX-XXXX-XXXX
  static format(code) { return code.match(/.{1,4}/g).join("-"); }
}

// =====================================================================
//  Repository: Datenbankzugriff. Pfad: households/{code}/{items|suggestions|groups|dishes|menu|meta|tasks}
//  Schreibvorgänge werden nicht abgewartet, damit die App auch offline flüssig bleibt –
//  Firestore sendet sie automatisch, sobald wieder Netz da ist.
// =====================================================================
class Repository {
  constructor(db, code) {
    this.db = db;
    this.code = code;
    this.unsubscribers = [];
  }
  col(name) { return collection(this.db, "households", this.code, name); }
  ref(name, id) { return doc(this.db, "households", this.code, name, id); }
  // Fehler sichtbar machen: App setzt hier eine Funktion, die ein rotes Banner zeigt
  static onError = null;
  static report(text, err) {
    console.error(text, err);
    Repository.onError?.(`${text} ${err?.code || ""} ${err?.message || ""}`.trim());
  }

  fire(promise) { promise.catch((e) => Repository.report("Speichern fehlgeschlagen:", e)); }

  // Live-Abo: callback(liste, ausCache) wird bei jeder Änderung (auch von anderen iPhones) aufgerufen.
  // ausCache = true: noch nicht vom Server bestätigt (frisch geöffnet oder offline)
  listen(name, callback) {
    const stop = onSnapshot(this.col(name), { includeMetadataChanges: true }, (snap) => {
      callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })), snap.metadata.fromCache);
    }, (err) => Repository.report("Lesefehler:", err));
    this.unsubscribers.push(stop);
    return stop;
  }

  // Einzelnes Dokument beobachten: callback bekommt die Daten oder null
  listenDoc(name, id, callback) {
    const stop = onSnapshot(this.ref(name, id), (snap) => callback(snap.exists() ? snap.data() : null),
      (err) => Repository.report("Lesefehler:", err));
    this.unsubscribers.push(stop);
    return stop;
  }
  stop() { this.unsubscribers.forEach((s) => s()); this.unsubscribers = []; }

  // --- Einkaufsliste ---
  static suggestionKey(name) { return name.trim().toLowerCase().replace(/[\/\s]+/g, "_").slice(0, 100); }
  addItem(name) {
    this.fire(addDoc(this.col("items"), { name, done: false, createdAt: Date.now() }));
    // Vorschlagsliste lernen: Zähler +1, damit häufige Artikel oben stehen
    this.fire(setDoc(this.ref("suggestions", Repository.suggestionKey(name)),
      { name, count: increment(1) }, { merge: true }));
  }
  setItemDone(id, done) { this.fire(updateDoc(this.ref("items", id), { done })); }
  deleteItem(id) { this.fire(deleteDoc(this.ref("items", id))); }
  deleteSuggestion(id) { this.fire(deleteDoc(this.ref("suggestions", id))); }
  renameItem(id, name) { this.fire(updateDoc(this.ref("items", id), { name })); }
  clearDone(ids) {
    const batch = writeBatch(this.db);
    ids.forEach((id) => batch.delete(this.ref("items", id)));
    this.fire(batch.commit());
  }

  // --- Aufgaben ---
  addTask(data) { this.fire(addDoc(this.col("tasks"), { ...data, createdAt: Date.now() })); }
  updateTask(id, data) { this.fire(updateDoc(this.ref("tasks", id), data)); }
  completeTask(id) { this.fire(updateDoc(this.ref("tasks", id), { lastDone: Date.now() })); }
  deleteTask(id) { this.fire(deleteDoc(this.ref("tasks", id))); }

  // --- Gerichte: { name, ingredients: [Zutaten] } ---
  addDish(data) { this.fire(addDoc(this.col("dishes"), { ...data, createdAt: Date.now() })); }
  updateDish(id, data) { this.fire(updateDoc(this.ref("dishes", id), data)); }
  deleteDish(id) { this.fire(deleteDoc(this.ref("dishes", id))); }
  // Standardgerichte einmalig anlegen. Feste IDs: legen zwei iPhones gleichzeitig an, entstehen keine Doppelten.
  seedDishes(list) {
    const batch = writeBatch(this.db);
    list.forEach((d) => batch.set(this.ref("dishes", d.id), { name: d.name, ingredients: d.ingredients, createdAt: Date.now() }));
    batch.set(this.ref("meta", "seed"), { dishes: true, at: Date.now() }); // Merker: nicht erneut anlegen
    this.fire(batch.commit());
  }

  // --- Wochenmenü: menu/{Wochenschlüssel} = { plan: { gerichtId: Wochentag 0-6 } } ---
  setMenuDay(week, dishId, day) { this.fire(setDoc(this.ref("menu", week), { plan: { [dishId]: day } }, { merge: true })); }
  removeFromMenu(week, dishId) { this.fire(setDoc(this.ref("menu", week), { plan: { [dishId]: deleteField() } }, { merge: true })); }

  // --- Automatisch hinzugefügte Einkaufspositionen (feste ID, dadurch doppelt-sicher) ---
  setAutoItem(id, data) { this.fire(setDoc(this.ref("items", id), data)); }
  setItemManual(id) { this.fire(updateDoc(this.ref("items", id), { auto: false })); }

  // --- Gruppen (z. B. "Essentials"): { name, items: [Produktnamen] } ---
  addGroup(data) { this.fire(addDoc(this.col("groups"), { ...data, createdAt: Date.now() })); }
  updateGroup(id, data) { this.fire(updateDoc(this.ref("groups", id), data)); }
  deleteGroup(id) { this.fire(deleteDoc(this.ref("groups", id))); }
}

// =====================================================================
//  ScoreCalculator: Ampel & Score
//  Verhältnis = vergangene Zeit / Intervall
//    < 75 %   -> grün  (Aufgabenscore 100)
//    75–100 % -> gelb  (Aufgabenscore 100 -> 50)
//    > 100 %  -> rot   (Aufgabenscore 50 -> 0, bei doppelter Intervallzeit = 0)
//  Gesamtscore = Durchschnitt aller Aufgaben
// =====================================================================
class ScoreCalculator {
  static UNITS = {
    tage: { days: 1, one: "Tag", many: "Tage" },
    wochen: { days: 7, one: "Woche", many: "Wochen" },
    monate: { days: 30, one: "Monat", many: "Monate" }
  };

  static intervalDays(task) { return task.intervalValue * ScoreCalculator.UNITS[task.intervalUnit].days; }
  // Verbleibende Zeit bis zur Fälligkeit in Millisekunden (negativ = überfällig)
  static remaining(task, now) { return ScoreCalculator.intervalDays(task) * DAY - (now - task.lastDone); }
  static ratio(task, now) { return (now - task.lastDone) / (ScoreCalculator.intervalDays(task) * DAY); }

  static state(ratio) { return ratio < 0.75 ? "green" : ratio < 1 ? "yellow" : "red"; }

  static taskScore(ratio) {
    if (ratio < 0.75) return 100;
    if (ratio < 1) return 100 - ((ratio - 0.75) / 0.25) * 50;
    if (ratio < 2) return 50 - (ratio - 1) * 50;
    return 0;
  }

  static overall(tasks, now) {
    if (!tasks.length) return null;
    const sum = tasks.reduce((s, t) => s + ScoreCalculator.taskScore(ScoreCalculator.ratio(t, now)), 0);
    return Math.round(sum / tasks.length);
  }

  static label(score) {
    if (score >= 85) return "Top gepflegt";
    if (score >= 60) return "Ordentlich";
    if (score >= 35) return "Es wird Zeit";
    return "Chaos-Alarm";
  }
  static scoreColor(score) { return score >= 75 ? "var(--green)" : score >= 45 ? "var(--yellow)" : "var(--red)"; }

  // Textbeschreibung, z. B. "in 12 Tagen fällig" / "seit 3 Tagen überfällig"
  static describe(task, now) {
    const total = ScoreCalculator.intervalDays(task) * DAY;
    const left = total - (now - task.lastDone);
    if (left > 0) {
      const d = Math.ceil(left / DAY);
      return d === 1 ? "morgen fällig" : `in ${d} Tagen fällig`;
    }
    const over = Math.floor(-left / DAY);
    return over === 0 ? "heute fällig" : over === 1 ? "seit 1 Tag überfällig" : `seit ${over} Tagen überfällig`;
  }
  static intervalText(task) {
    const u = ScoreCalculator.UNITS[task.intervalUnit];
    return `alle ${task.intervalValue} ${task.intervalValue === 1 ? u.one : u.many}`;
  }
}

// =====================================================================
//  Modal: Dialog, der von unten hochfährt
// =====================================================================
class Modal {
  static open(...content) {
    Modal.close();
    Toast.hide(true); // Hinweis nicht über dem Dialog stehen lassen
    const sheet = h("div", { class: "sheet" });
    const overlay = h("div", { class: "overlay", id: "modal", onclick: (e) => { if (e.target === overlay) Modal.close(); } }, sheet);
    sheet.append(h("div", { class: "grabber", role: "button", "aria-label": "Schließen" }), ...content);
    Modal.enableDrag(sheet, overlay);
    document.body.append(overlay);
  }
  static close() { document.getElementById("modal")?.remove(); }

  // Das Fenster lässt sich an beliebiger Stelle nach unten ziehen und schließen.
  // Ein kurzes Antippen von Knöpfen und Feldern funktioniert weiter normal: gezogen wird erst
  // nach ca. 8 px Bewegung, und nur bei überwiegend senkrechter Bewegung nach unten.
  static enableDrag(sheet, overlay) {
    let tracking = false, mode = null;       // mode: null = noch offen, "drag" = wird gezogen, "none" = andere Geste
    let startX = 0, startY = 0, lastY = 0, lastT = 0, velocity = 0, fromGrabber = false;

    const close = () => {
      sheet.style.transition = "transform .2s ease";
      sheet.style.transform = "translateY(110%)";
      setTimeout(() => overlay.remove(), 180);
    };

    sheet.addEventListener("pointerdown", (e) => {
      tracking = true; mode = null; velocity = 0;
      startX = e.clientX; startY = lastY = e.clientY; lastT = e.timeStamp;
      fromGrabber = !!e.target.closest(".grabber");
    });
    sheet.addEventListener("pointermove", (e) => {
      if (!tracking) return;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (mode === null) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; // noch ein Tippen
        mode = dy > 0 && Math.abs(dy) > Math.abs(dx) ? "drag" : "none";
        if (mode === "drag") { sheet.setPointerCapture(e.pointerId); sheet.style.transition = "none"; }
      }
      if (mode !== "drag") return;
      const dt = e.timeStamp - lastT;
      if (dt > 0) velocity = (e.clientY - lastY) / dt; // px pro ms, für schnelles Wegwischen
      lastY = e.clientY; lastT = e.timeStamp;
      sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
    });
    const finish = (e, cancelled) => {
      if (!tracking) return;
      tracking = false;
      if (mode === "drag") {
        const dy = e.clientY - startY;
        if (!cancelled && (dy > 80 || velocity > 0.6)) return close(); // weit oder schnell genug gezogen
        sheet.style.transition = "transform .2s ease";
        sheet.style.transform = ""; // zurückfedern
      } else if (mode === null && !cancelled && fromGrabber) {
        close(); // nur den Griff angetippt
      }
    };
    sheet.addEventListener("pointerup", (e) => finish(e, false));
    sheet.addEventListener("pointercancel", (e) => finish(e, true));
  }
}

// =====================================================================
//  Toast: kurze Hinweismeldung über der Tab-Leiste
// =====================================================================
class Toast {
  static timer = null;
  // kind: "info" (Hinweis) oder "success" (Bestätigung). Verschwindet nach 5 Sekunden oder per Tipp.
  static show(text, kind = "info") {
    Toast.hide(true);
    const el = h("div", { class: `toast ${kind}`, id: "toast", role: "status", onclick: () => Toast.hide() },
      h("span", { class: "toast-icon" }, Icons.get(kind === "success" ? "check" : "info", 18)),
      h("span", {}, text));
    document.body.append(el);
    requestAnimationFrame(() => el.classList.add("show"));
    Toast.timer = setTimeout(() => Toast.hide(), 5000);
  }
  static hide(immediately = false) {
    clearTimeout(Toast.timer);
    const el = document.getElementById("toast");
    if (!el) return;
    el.removeAttribute("id"); // ein neuer Toast darf nicht mit dem ausblendenden kollidieren
    el.classList.remove("show");
    immediately ? el.remove() : setTimeout(() => el.remove(), 300);
  }
}

// =====================================================================
//  Week: Kalenderwoche (Montag bis Sonntag, ISO-Zählung) fürs Wochenmenü
// =====================================================================
class Week {
  static DAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

  // key: z. B. "2026-W49" (Name des Menü-Dokuments), days: die 7 Datumswerte, today: Index von heute (0 = Montag)
  static current(now = new Date()) {
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const thursday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 3); // Donnerstag bestimmt das Jahr
    const number = Math.floor(Math.round((thursday - new Date(thursday.getFullYear(), 0, 1)) / DAY) / 7) + 1;
    const days = Array.from({ length: 7 }, (_, i) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
    const fmt = (d) => `${d.getDate()}.${d.getMonth() + 1}.`;
    return {
      key: `${thursday.getFullYear()}-W${String(number).padStart(2, "0")}`,
      number, days, today: (now.getDay() + 6) % 7,
      label: `KW ${number} · ${fmt(days[0])} – ${fmt(days[6])}`
    };
  }
}

// =====================================================================
//  DishCatalog: Standardgerichte mit Zutaten (nur Namen, keine Mengen)
//  Werden beim ersten Öffnen des Reiters einmalig in die Datenbank geschrieben
//  und lassen sich danach wie eigene Gerichte bearbeiten oder löschen.
// =====================================================================
class DishCatalog {
  // Format: [Name, "Zutat, Zutat, …"]
  static DEFAULTS = [
    ["Spaghetti Bolognese", "Spaghetti, Hackfleisch, Zwiebeln, Knoblauch, Passierte Tomaten, Tomatenmark, Karotten, Parmesan"],
    ["Spaghetti Carbonara", "Spaghetti, Speckwürfel, Eier, Parmesan, Sahne"],
    ["Spaghetti mit Tomatensauce", "Spaghetti, Passierte Tomaten, Zwiebeln, Knoblauch, Basilikum, Parmesan"],
    ["Lasagne", "Lasagneplatten, Hackfleisch, Passierte Tomaten, Zwiebeln, Knoblauch, Milch, Butter, Mehl, Geriebener Käse"],
    ["Nudelauflauf mit Schinken", "Nudeln, Kochschinken, Brokkoli, Sahne, Geriebener Käse"],
    ["Tortellini in Sahnesauce", "Tortellini, Sahne, Kochschinken, Parmesan"],
    ["Gnocchi mit Tomatensauce", "Gnocchi, Passierte Tomaten, Zwiebeln, Mozzarella, Basilikum"],
    ["Käsespätzle", "Spätzle, Geriebener Käse, Zwiebeln, Butter, Röstzwiebeln"],
    ["Chili con Carne", "Hackfleisch, Kidneybohnen, Mais, Zwiebeln, Paprika, Passierte Tomaten, Tomatenmark, Knoblauch, Reis"],
    ["Tacos", "Taco-Schalen, Hackfleisch, Mais, Kidneybohnen, Tomaten, Salat, Geriebener Käse, Saure Sahne, Taco-Gewürz"],
    ["Wraps mit Hähnchen", "Tortillas, Hähnchenbrust, Salat, Tomaten, Paprika, Gurke, Frischkäse"],
    ["Burger", "Burgerbrötchen, Hackfleisch, Cheddar, Salat, Tomaten, Gewürzgurken, Zwiebeln, Ketchup"],
    ["Pizza selbstgemacht", "Pizzateig, Passierte Tomaten, Mozzarella, Salami, Champignons, Paprika"],
    ["Flammkuchen", "Flammkuchenteig, Crème fraîche, Speckwürfel, Zwiebeln, Lauchzwiebeln"],
    ["Quiche Lorraine", "Mürbeteig, Speckwürfel, Eier, Sahne, Geriebener Käse, Lauch"],
    ["Schnitzel mit Pommes", "Schnitzel, Eier, Paniermehl, Mehl, Pommes, Zitrone"],
    ["Currywurst mit Pommes", "Bratwurst, Ketchup, Currypulver, Pommes"],
    ["Bratwurst mit Kartoffelpüree", "Bratwurst, Kartoffeln, Milch, Butter, Sauerkraut"],
    ["Frikadellen mit Kartoffeln", "Hackfleisch, Brötchen, Eier, Zwiebeln, Kartoffeln, Karotten"],
    ["Königsberger Klopse", "Hackfleisch, Brötchen, Eier, Zwiebeln, Kapern, Kartoffeln, Sahne, Mehl"],
    ["Rinderrouladen mit Rotkohl", "Rinderrouladen, Senf, Speckwürfel, Gewürzgurken, Zwiebeln, Rotkohl, Kartoffelklöße, Rinderbrühe"],
    ["Gulasch mit Nudeln", "Rindergulasch, Zwiebeln, Paprika, Tomatenmark, Rinderbrühe, Nudeln"],
    ["Schweinebraten mit Knödeln", "Schweinebraten, Zwiebeln, Karotten, Kartoffelklöße, Sauerkraut"],
    ["Hähnchenschenkel aus dem Ofen", "Hähnchenschenkel, Kartoffeln, Zwiebeln, Knoblauch, Paprika"],
    ["Putengeschnetzeltes mit Reis", "Putengeschnetzeltes, Reis, Champignons, Sahne, Zwiebeln, Paprika"],
    ["Hähnchen-Curry mit Reis", "Hähnchenbrust, Reis, Kokosmilch, Currypaste, Paprika, Zwiebeln, Knoblauch"],
    ["Gemüse-Curry mit Reis", "Reis, Kokosmilch, Currypaste, Kichererbsen, Paprika, Zucchini, Zwiebeln, Spinat"],
    ["Hackfleischpfanne mit Reis", "Hackfleisch, Reis, Paprika, Zucchini, Zwiebeln, Tomatenmark"],
    ["Gebratene Nudeln mit Gemüse", "Nudeln, Eier, Karotten, Paprika, Lauchzwiebeln, Sojasoße"],
    ["Risotto mit Champignons", "Risottoreis, Champignons, Zwiebeln, Gemüsebrühe, Parmesan, Butter"],
    ["Lachs mit Reis und Brokkoli", "Lachsfilet, Reis, Brokkoli, Zitrone, Butter"],
    ["Backfisch mit Kartoffelsalat", "Seelachsfilet, Mehl, Eier, Paniermehl, Kartoffeln, Gewürzgurken, Zwiebeln, Gemüsebrühe"],
    ["Fischstäbchen mit Kartoffelpüree", "Fischstäbchen, Kartoffeln, Milch, Butter, Spinat"],
    ["Kartoffelauflauf", "Kartoffeln, Sahne, Milch, Knoblauch, Geriebener Käse, Butter"],
    ["Ofengemüse mit Feta", "Kartoffeln, Karotten, Zucchini, Paprika, Feta, Knoblauch"],
    ["Bratkartoffeln mit Spiegelei", "Kartoffeln, Eier, Speckwürfel, Zwiebeln"],
    ["Reibekuchen mit Apfelmus", "Kartoffeln, Eier, Zwiebeln, Mehl, Apfelmus"],
    ["Pellkartoffeln mit Quark", "Kartoffeln, Quark, Schnittlauch, Zwiebeln"],
    ["Kartoffelsalat mit Würstchen", "Kartoffeln, Würstchen, Gewürzgurken, Zwiebeln, Gemüsebrühe, Essig, Senf"],
    ["Kartoffelsuppe", "Kartoffeln, Karotten, Suppengrün, Zwiebeln, Würstchen, Gemüsebrühe"],
    ["Gemüsesuppe", "Suppengrün, Kartoffeln, Zucchini, Zwiebeln, Gemüsebrühe, Tomaten"],
    ["Linseneintopf", "Linsen, Suppengrün, Kartoffeln, Zwiebeln, Würstchen, Essig"],
    ["Erbsensuppe", "Erbsen, Kartoffeln, Karotten, Zwiebeln, Würstchen, Gemüsebrühe"],
    ["Hühnersuppe", "Suppenhuhn, Suppengrün, Nudeln, Zwiebeln"],
    ["Tomatensuppe", "Passierte Tomaten, Zwiebeln, Knoblauch, Sahne, Gemüsebrühe, Brot"],
    ["Kürbissuppe", "Hokkaido-Kürbis, Zwiebeln, Kartoffeln, Kokosmilch, Gemüsebrühe, Ingwer"],
    ["Pfannkuchen", "Mehl, Eier, Milch, Zucker, Butter"],
    ["Kaiserschmarrn", "Mehl, Eier, Milch, Zucker, Rosinen, Butter, Puderzucker"],
    ["Milchreis mit Zimt und Zucker", "Milchreis, Milch, Zucker, Zimt, Butter"],
    ["Griechischer Salat mit Fladenbrot", "Gurke, Tomaten, Paprika, Feta, Oliven, Zwiebeln, Fladenbrot"],
    ["Rührei mit Brot", "Eier, Brot, Butter, Schnittlauch, Tomaten"],
    ["Abendbrot", "Brot, Aufschnitt, Käse, Frischkäse, Gurke, Tomaten, Butter"]
  ];

  // Name -> einfache ID ohne Sonderzeichen ("Käsespätzle" -> "kaesespaetzle")
  static slug(name) {
    return name.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  // Alle Standardgerichte als { id, name, ingredients }
  static all() {
    return DishCatalog.DEFAULTS.map(([name, ingredients]) => ({
      id: "std-" + DishCatalog.slug(name),
      name,
      ingredients: ingredients.split(",").map((z) => z.trim())
    }));
  }
}

// =====================================================================
//  ItemListField: Eingabefeld mit entfernbaren Einträgen (Chips).
//  Wird für die Produkte einer Gruppe und die Zutaten eines Gerichts genutzt.
// =====================================================================
class ItemListField {
  // normalize(text) liefert den schön geschriebenen Namen (oder "" bei leerer Eingabe)
  constructor(items, placeholder, normalize) {
    this.items = [...items]; // Arbeitskopie, wird erst beim Speichern übernommen
    this.normalize = normalize;
    this.chips = h("div", { class: "chips" });
    this.input = h("input", { type: "text", placeholder, autocomplete: "off", autocapitalize: "sentences", enterkeyhint: "done" });
    this.el = h("div", { class: "item-list-field" }, this.chips,
      h("form", { class: "inline-add", onsubmit: (e) => { e.preventDefault(); this.add(); } },
        this.input, h("button", { class: "btn soft", type: "submit", "aria-label": "Hinzufügen" }, Icons.get("plus", 20))));
    this.render();
  }

  // Einträge anzeigen; Tippen entfernt den Eintrag
  render() {
    this.chips.replaceChildren(...this.items.map((n, i) =>
      h("button", { class: "chip removable", onclick: () => { this.items.splice(i, 1); this.render(); } }, n, Icons.get("close", 14))));
  }

  // Eingabe übernehmen (ohne Doppelte). refocus = false beim Speichern, damit die Tastatur nicht aufgeht.
  add(refocus = true) {
    const name = this.normalize(this.input.value);
    if (!name) return;
    const key = Repository.suggestionKey(name);
    if (!this.items.some((n) => Repository.suggestionKey(n) === key)) this.items.push(name);
    this.input.value = "";
    this.render();
    if (refocus) this.input.focus();
  }
}

// =====================================================================
//  MenuSync: gleicht die Einkaufsliste mit dem Wochenmenü ab
//  - Fehlende Zutaten werden als "automatische" Einträge ergänzt (auto = true).
//  - Steht eine Zutat schon unabhängig auf der Liste, wird nichts doppelt angelegt.
//  - Nicht mehr benötigte automatische Einträge werden entfernt. Selbst hinzugefügte,
//    bearbeitete oder schon abgehakte Einträge bleiben immer stehen.
//  Automatische Einträge haben eine feste ID (auto-{Woche}-{Zutat}), dadurch entstehen auch
//  dann keine Doppelten, wenn zwei iPhones gleichzeitig abgleichen.
// =====================================================================
class MenuSync {
  constructor(repo) { this.repo = repo; }

  static autoPrefix(week) { return `auto-${week}-`; }

  // Zutaten aller Gerichte im Menü: Schlüssel -> Anzeigename
  static needed(plan, dishes) {
    const needed = new Map();
    dishes.filter((d) => d.id in plan).forEach((d) =>
      (d.ingredients || []).forEach((name) => {
        const key = Repository.suggestionKey(name);
        if (key && !needed.has(key)) needed.set(key, name);
      }));
    return needed;
  }

  reconcile(week, plan, dishes, items) {
    const needed = MenuSync.needed(plan, dishes);
    const prefix = MenuSync.autoPrefix(week);

    // 1) Fehlende Zutaten ergänzen
    needed.forEach((name, key) => {
      if (items.some((i) => i.id === prefix + key)) return;                                       // schon da (offen oder abgehakt)
      if (items.some((i) => !i.done && Repository.suggestionKey(i.name) === key)) return;         // steht unabhängig auf der Liste
      this.repo.setAutoItem(prefix + key, { name, done: false, auto: true, week, createdAt: Date.now() });
    });

    // 2) Nicht mehr benötigte, noch offene automatische Einträge entfernen
    items.filter((i) => i.auto === true && !i.done && i.id.startsWith(prefix) && !needed.has(i.id.slice(prefix.length)))
      .forEach((i) => this.repo.deleteItem(i.id));
  }
}

// =====================================================================
//  ShoppingView: Einkaufsliste mit lernenden Vorschlägen und Gruppen
// =====================================================================
class ShoppingView {
  constructor(repo) {
    this.repo = repo;
    this.items = [];
    this.suggestions = [];
    this.groups = [];
    this.groupKeys = new Set();   // Schlüssel aller Produkte, die in irgendeiner Gruppe stehen
    this.editingChips = false;    // "Häufig gekauft" im Löschmodus?
    this.loaded = { items: false, suggestions: false }; // Daten schon eingetroffen?
    this.queue = [];                                    // wartende Aktionen (z. B. Schnell-Hinzufügen)

    this.input = h("input", { type: "text", placeholder: "Was wird gebraucht?", autocomplete: "off", autocapitalize: "sentences", enterkeyhint: "done" });
    this.input.addEventListener("input", () => this.renderChips());
    this.chipBox = h("div", { class: "chips" });
    this.chipTitle = h("span", { class: "section-title" });
    this.editBtn = h("button", { class: "link-btn", onclick: () => { this.editingChips = !this.editingChips; this.renderChips(); } }, "Bearbeiten");
    this.chipHead = h("div", { class: "section-head" }, this.chipTitle, this.editBtn);
    this.listBox = h("div", { class: "card" });
    this.groupBox = h("div", { class: "chips" });
    this.groupHead = h("div", { class: "section-head" },
      h("span", { class: "section-title" }, "Gruppen"),
      this.manageBtn = h("button", { class: "link-btn hidden", onclick: () => this.openGroupManager() }, "Verwalten"));

    this.el = h("section", { class: "content shopping" },
      h("form", { class: "add-row", onsubmit: (e) => { e.preventDefault(); this.add(this.input.value, true); } },
        this.input, h("button", { class: "btn primary add-btn", type: "submit", "aria-label": "Hinzufügen" }, Icons.get("plus", 22))),
      this.groupHead, this.groupBox, this.chipHead, this.chipBox, this.listBox);

    this.render(); // sofort leeren Zustand zeigen, bis Daten eintreffen
    repo.listen("items", (list, fromCache) => {
      this.items = list;
      if (!fromCache) this.loaded.items = true; // erst jetzt ist die Liste vollständig
      this.render();
      if (this.loaded.items && this.loaded.suggestions) this.flush();
    });
    repo.listen("groups", (list) => {
      this.groups = list.sort((a, b) => a.createdAt - b.createdAt);
      this.groupKeys = new Set(this.groups.flatMap((g) => g.items.map((n) => Repository.suggestionKey(n))));
      this.renderGroups();
      this.render(); // Gruppen-Symbole in der Liste aktualisieren
    });
    repo.listen("suggestions", (list, fromCache) => {
      this.suggestions = list;
      if (!fromCache) this.loaded.suggestions = true;
      this.renderChips();
      if (this.loaded.items && this.loaded.suggestions) this.flush();
    });

    // Antwortet der Server nicht (offline), nach 4 s trotzdem mit den lokalen Daten weiterarbeiten
    setTimeout(() => {
      this.loaded.items = this.loaded.suggestions = true;
      this.render();
      this.flush();
    }, 4000);
  }

  // Führt eine Aktion erst aus, wenn Liste und Vorschläge vom Server geladen sind
  whenLoaded(action) {
    if (this.loaded.items && this.loaded.suggestions) return action();
    this.queue.push(action);
  }
  flush() {
    const waiting = this.queue;
    this.queue = [];
    waiting.forEach((action) => action());
  }

  // Fügt einen Artikel hinzu, sofern er nicht schon offen auf der Liste steht.
  // Rückgabe: true = wirklich hinzugefügt
  addItemByName(text) {
    const name = this.normalizeName(text);
    if (!name) return false;
    const key = Repository.suggestionKey(name);
    const existing = this.items.find((i) => !i.done && Repository.suggestionKey(i.name) === key);
    if (existing) {
      // Bewusst selbst hinzugefügt: bleibt künftig unabhängig vom Gericht auf der Liste
      if (existing.auto) this.repo.setItemManual(existing.id);
      return false;
    }
    this.repo.addItem(name);
    return true;
  }

  // Schreibweise vereinheitlichen: gelernte Schreibweise verwenden, sonst erster Buchstabe groß ("" bei leerer Eingabe)
  normalizeName(text) {
    const name = text.trim();
    if (!name) return "";
    const known = this.suggestions.find((s) => s.id === Repository.suggestionKey(name));
    return known ? known.name : name.charAt(0).toUpperCase() + name.slice(1);
  }

  // Eingabe aus dem Textfeld oder einem Vorschlag übernehmen.
  // refocus = true nur beim Tippen im Textfeld, damit die Tastatur bei Vorschlägen nicht aufgeht.
  add(text, refocus = false) {
    if (!text.trim()) return;
    this.addItemByName(text);
    this.input.value = "";
    this.renderChips();
    if (refocus) this.input.focus();
  }

  // ----- Gruppen -----

  // Alle Produkte einer Gruppe auf einmal hinzufügen (bereits offene werden übersprungen)
  addGroup(group) {
    if (!group.items.length) return Toast.show(`Die Gruppe „${group.name}“ ist leer`);
    const added = group.items.filter((name) => this.addItemByName(name)).length;
    if (added) Toast.show(`${added} ${added === 1 ? "Produkt" : "Produkte"} aus „${group.name}“ hinzugefügt`, "success");
    else Toast.show(`Alles aus „${group.name}“ steht schon auf der Liste`);
  }

  // Gruppen als Schnellwahl-Knöpfe über der Liste
  renderGroups() {
    this.manageBtn.classList.toggle("hidden", !this.groups.length);
    if (!this.groups.length) { // noch keine Gruppe: Einstieg zum Anlegen anbieten
      this.groupBox.replaceChildren(h("button", { class: "chip", onclick: () => this.openGroupEditor() },
        "Gruppe anlegen, z. B. Essentials"));
      return;
    }
    this.groupBox.replaceChildren(...this.groups.map((g) =>
      h("button", { class: "chip group", onclick: () => this.addGroup(g) }, g.name, " ", h("span", { class: "count" }, String(g.items.length)))));
  }

  // Übersicht aller Gruppen zum Bearbeiten
  openGroupManager() {
    const rows = this.groups.map((g) =>
      h("button", { class: "group-row", onclick: () => this.openGroupEditor(g) },
        h("span", {}, h("strong", {}, g.name), h("small", {}, `${g.items.length} ${g.items.length === 1 ? "Produkt" : "Produkte"}`)),
        Icons.get("edit", 18)));
    Modal.open(
      h("h3", {}, "Gruppen"),
      ...(rows.length ? rows : [h("p", { class: "hint" }, "Noch keine Gruppen angelegt.")]),
      h("button", { class: "btn primary block", onclick: () => this.openGroupEditor() }, Icons.get("plus", 20), "Neue Gruppe"));
  }

  // Dialog zum Anlegen (group = undefined) oder Bearbeiten einer Gruppe
  openGroupEditor(group) {
    const name = h("input", { type: "text", placeholder: "z. B. Essentials", value: group?.name ?? "", autocomplete: "off", autocapitalize: "sentences" });
    const products = new ItemListField(group?.items ?? [], "Produkt hinzufügen", (t) => this.normalizeName(t));

    const save = () => {
      products.add(false); // noch nicht bestätigte Eingabe nicht verlieren
      const n = name.value.trim();
      if (!n) return name.focus();
      if (!products.items.length) return products.input.focus();
      const data = { name: n, items: products.items };
      group ? this.repo.updateGroup(group.id, data) : this.repo.addGroup(data);
      Modal.close();
    };

    Modal.open(
      h("h3", {}, group ? "Gruppe bearbeiten" : "Neue Gruppe"),
      h("div", { class: "field" }, h("label", {}, "Name"), name),
      h("div", { class: "field" }, h("label", {}, "Produkte"), products.el),
      h("button", { class: "btn primary block", onclick: save }, "Speichern"),
      group && h("button", { class: "btn danger block", onclick: () => {
        if (confirm(`Gruppe „${group.name}“ wirklich löschen?`)) { this.repo.deleteGroup(group.id); Modal.close(); }
      } }, "Löschen"));
  }

  // Vorschläge: beim Tippen passende, sonst die meistgekauften
  renderChips() {
    const q = this.input.value.trim().toLowerCase();
    const openKeys = new Set(this.items.filter((i) => !i.done).map((i) => Repository.suggestionKey(i.name)));
    let list = this.suggestions.filter((s) => !openKeys.has(s.id));
    if (q) {
      list = list.filter((s) => s.name.toLowerCase().includes(q))
        .sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || b.count - a.count);
    } else {
      list.sort((a, b) => b.count - a.count);
    }
    list = list.slice(0, 8);
    if (!list.length) this.editingChips = false;
    this.chipHead.classList.toggle("hidden", !list.length);
    this.chipTitle.textContent = q ? "Vorschläge" : "Häufig gekauft";
    this.editBtn.textContent = this.editingChips ? "Fertig" : "Bearbeiten";
    // Im Löschmodus entfernt ein Tipp den Vorschlag dauerhaft, sonst wird er zur Liste hinzugefügt
    this.chipBox.replaceChildren(...list.map((s) => this.editingChips
      ? h("button", { class: "chip removable", "aria-label": `${s.name} entfernen`, onclick: () => this.repo.deleteSuggestion(s.id) }, s.name, Icons.get("close", 14))
      : h("button", { class: "chip", onclick: () => this.add(s.name) }, s.name)));
  }

  render() {
    const open = this.items.filter((i) => !i.done).sort((a, b) => a.createdAt - b.createdAt);
    const done = this.items.filter((i) => i.done).sort((a, b) => a.createdAt - b.createdAt);
    const rows = [...open, ...done].map((i) => this.row(i));
    this.listBox.replaceChildren(...(rows.length ? rows : [h("div", { class: "empty" }, this.loaded.items ? "Die Liste ist leer" : "Liste wird geladen …")]));
    if (done.length) {
      this.listBox.append(h("button", { class: "btn soft block", style: "margin-top:10px",
        onclick: () => this.repo.clearDone(done.map((d) => d.id)) }, `Erledigte entfernen (${done.length})`));
    }
    this.renderChips();
  }

  row(item) {
    return h("div", { class: "item" + (item.done ? " done" : "") },
      h("button", { class: "check", onclick: () => this.repo.setItemDone(item.id, !item.done) }, item.done ? Icons.get("check", 15) : null),
      h("button", { class: "label", onclick: () => this.repo.setItemDone(item.id, !item.done) },
        item.name,
        item.auto ? Icons.get("dish", 14) : null,   // kommt aus dem Wochenmenü
        this.groupKeys.has(Repository.suggestionKey(item.name)) ? Icons.get("tag", 14) : null),
      h("button", { class: "del", "aria-label": "Bearbeiten", onclick: () => this.openEditor(item) }, Icons.get("edit", 18)),
      h("button", { class: "del", "aria-label": "Löschen", onclick: () => this.repo.deleteItem(item.id) }, Icons.get("close", 18)));
  }

  // Dialog zum Umbenennen eines Eintrags und zum Zuordnen zu Gruppen
  openEditor(item) {
    const input = h("input", { type: "text", value: item.name, autocomplete: "off", autocapitalize: "sentences", enterkeyhint: "done" });

    // Gruppen, in denen das Produkt aktuell steht
    const oldKey = Repository.suggestionKey(item.name);
    const selected = new Set(this.groups
      .filter((g) => g.items.some((n) => Repository.suggestionKey(n) === oldKey)).map((g) => g.id));
    const groupChips = h("div", { class: "chips" });
    const renderGroupChips = () => groupChips.replaceChildren(...this.groups.map((g) =>
      h("button", { class: "chip toggle" + (selected.has(g.id) ? " on" : ""), onclick: () => {
        selected.has(g.id) ? selected.delete(g.id) : selected.add(g.id);
        renderGroupChips();
      } }, selected.has(g.id) ? Icons.get("check", 14) : null, g.name)));
    renderGroupChips();

    const save = () => {
      let name = input.value.trim();
      if (name) {
        name = name.charAt(0).toUpperCase() + name.slice(1);
        if (name !== item.name) {
          this.repo.renameItem(item.id, name);
          if (item.auto) this.repo.setItemManual(item.id); // selbst bearbeitet: bleibt unabhängig vom Gericht
        }
      } else {
        name = item.name; // leere Eingabe ändert den Namen nicht
      }
      this.applyGroupSelection(item.name, name, selected);
      Modal.close();
    };
    Modal.open(
      h("h3", {}, "Eintrag bearbeiten"),
      h("form", { class: "field", onsubmit: (e) => { e.preventDefault(); save(); } }, input),
      this.groups.length && h("div", { class: "field" }, h("label", {}, "Gruppen"), groupChips),
      h("button", { class: "btn primary block", onclick: save }, "Speichern"),
      h("button", { class: "btn block", onclick: () => Modal.close() }, "Abbrechen"));
    setTimeout(() => input.focus(), 50);
  }

  // Speichert die Gruppenzuordnung eines Produkts (beim Umbenennen bleibt die Zuordnung erhalten)
  applyGroupSelection(oldName, newName, selected) {
    const key = Repository.suggestionKey;
    this.groups.forEach((g) => {
      let items = g.items.map((n) => (key(n) === key(oldName) ? newName : n)); // Umbenennen
      const has = items.some((n) => key(n) === key(newName));
      if (selected.has(g.id) && !has) items.push(newName);
      if (!selected.has(g.id)) items = items.filter((n) => key(n) !== key(newName));
      if (items.join("\n") !== g.items.join("\n")) this.repo.updateGroup(g.id, { items });
    });
  }
}

// =====================================================================
//  DishesView: Gerichte, Wochenmenü mit Tagesplan, Abgleich mit der Einkaufsliste
//  Daten: dishes/{id} = { name, ingredients }, menu/{Woche} = { plan: { gerichtId: Tag } }
// =====================================================================
class DishesView {
  constructor(repo, shopping) {
    this.repo = repo;
    this.shopping = shopping;          // für den Abgleich mit der Einkaufsliste
    this.sync = new MenuSync(repo);
    this.dishes = [];
    this.meta = [];                    // Merker-Dokumente (z. B. "Standardgerichte schon angelegt")
    this.loaded = { dishes: false, meta: false };
    this.seeded = false;
    this.query = "";
    this.week = Week.current();
    this.plan = {};                    // gerichtId -> Wochentag (0 = Montag)
    this.stopMenu = null;

    this.search = h("input", { type: "text", placeholder: "Gericht suchen oder neu anlegen", autocomplete: "off", enterkeyhint: "search" });
    this.search.addEventListener("input", () => { this.query = this.search.value.trim().toLowerCase(); this.renderList(); });
    this.planBox = h("div", { class: "card plan" });
    this.listBox = h("div", { class: "card dish-list" });
    this.el = h("section", { class: "content dishes hidden" },
      h("form", { class: "add-row", onsubmit: (e) => { e.preventDefault(); this.search.blur(); } },
        this.search,
        h("button", { class: "btn primary add-btn", type: "button", "aria-label": "Neues Gericht",
          onclick: () => this.openDishEditor(null, this.search.value.trim()) }, Icons.get("plus", 22))),
      this.planBox, this.listBox);

    this.render();
    repo.listen("dishes", (list, fromCache) => {
      this.dishes = list.sort((a, b) => a.name.localeCompare(b.name, "de"));
      if (!fromCache) this.loaded.dishes = true;
      this.render();
      this.trySeed();
    });
    repo.listen("meta", (list, fromCache) => {
      this.meta = list;
      if (!fromCache) this.loaded.meta = true;
      this.trySeed();
    });
    this.subscribeMenu();
  }

  // Beim allerersten Öffnen die Standardgerichte anlegen (nur einmal pro Haushalt, erst wenn der Server geantwortet hat)
  trySeed() {
    if (this.seeded || !this.loaded.dishes || !this.loaded.meta) return;
    if (this.dishes.length || this.meta.some((m) => m.id === "seed")) return;
    this.seeded = true;
    this.repo.seedDishes(DishCatalog.all());
  }

  // Menü der aktuellen Kalenderwoche beobachten
  subscribeMenu() {
    this.stopMenu?.();
    this.week = Week.current();
    this.stopMenu = this.repo.listenDoc("menu", this.week.key, (data) => {
      this.plan = data?.plan ?? {};
      this.render();
    });
  }
  // Bei Wochenwechsel automatisch auf das neue (leere) Wochenmenü umschalten
  checkWeek() { if (Week.current().key !== this.week.key) this.subscribeMenu(); }

  render() { this.renderPlan(); this.renderList(); }

  // ----- Wochenmenü: Tag für Tag -----
  renderPlan() {
    const w = this.week;
    const rows = w.days.map((date, i) => {
      const inDay = this.dishes.filter((d) => this.plan[d.id] === i);
      return h("div", { class: "plan-day" + (i === w.today ? " today" : "") },
        h("div", { class: "plan-label" }, h("strong", {}, Week.DAYS[i]), h("small", {}, `${date.getDate()}.${date.getMonth() + 1}.`)),
        h("div", { class: "plan-dishes" }, ...(inDay.length
          ? inDay.map((d) => h("button", { class: "chip dish-chip", onclick: () => this.openDayPicker(d) }, d.name))
          : [h("span", { class: "plan-empty" }, "–")])));
    });
    const hasPlan = Object.keys(this.plan).length > 0;
    this.planBox.replaceChildren(
      h("div", { class: "plan-head" }, h("h2", {}, "Wochenmenü"), h("span", {}, w.label)),
      ...(hasPlan ? rows : [h("p", { class: "hint plan-hint" }, "Hake unten Gerichte an. Sie werden auf die Tage verteilt, und die Zutaten landen auf der Einkaufsliste.")]));
  }

  // Nächster passender Tag: ab heute der Tag mit den wenigsten Gerichten (bei Gleichstand der frühere)
  pickDay() {
    const counts = Array(7).fill(0);
    Object.values(this.plan).forEach((d) => { if (d in counts) counts[d] += 1; });
    let best = this.week.today;
    for (let d = this.week.today; d < 7; d++) if (counts[d] < counts[best]) best = d;
    return best;
  }

  // Tag eines Gerichts ändern oder entfernen
  openDayPicker(dish) {
    const current = this.plan[dish.id];
    const buttons = this.week.days.map((date, i) =>
      h("button", { class: "day-btn" + (i === current ? " on" : "") + (i === this.week.today ? " today" : ""), onclick: () => this.setDay(dish, i) },
        h("strong", {}, Week.DAYS[i]), h("small", {}, String(date.getDate()))));
    Modal.open(
      h("h3", {}, dish.name),
      h("p", { class: "hint" }, "An welchem Tag soll gekocht werden?"),
      h("div", { class: "day-grid" }, ...buttons),
      h("button", { class: "btn danger block", onclick: () => { Modal.close(); this.toggle(dish); } }, "Aus dem Menü nehmen"));
  }
  setDay(dish, day) {
    this.plan[dish.id] = day;
    this.repo.setMenuDay(this.week.key, dish.id, day);
    Modal.close();
    this.render();
  }

  // ----- Gerichteliste -----
  renderList() {
    if (!this.loaded.dishes && !this.dishes.length) {
      this.listBox.replaceChildren(h("div", { class: "empty" }, "Gerichte werden geladen …"));
      return;
    }
    const q = this.query;
    const shown = this.dishes.filter((d) => !q || d.name.toLowerCase().includes(q)
      || (d.ingredients || []).some((n) => n.toLowerCase().includes(q)));
    this.listBox.replaceChildren(...(shown.length ? shown.map((d) => this.dishRow(d))
      : [h("div", { class: "empty" }, q ? "Kein Gericht gefunden. Mit + kannst du es neu anlegen." : "Noch keine Gerichte angelegt.")]));
  }

  dishRow(dish) {
    const on = dish.id in this.plan;
    return h("div", { class: "dish" + (on ? " on" : "") },
      h("button", { class: "check", "aria-label": on ? "Aus dem Menü nehmen" : "Ins Menü aufnehmen", onclick: () => this.toggle(dish) },
        on ? Icons.get("check", 15) : null),
      h("button", { class: "dish-main", onclick: () => this.toggle(dish) },
        h("span", { class: "dish-name" }, dish.name),
        h("span", { class: "dish-ing" }, (dish.ingredients || []).join(", "))),
      h("button", { class: "del", "aria-label": "Bearbeiten", onclick: () => this.openDishEditor(dish) }, Icons.get("edit", 18)));
  }

  // ----- Menü ändern und Einkaufsliste abgleichen -----
  toggle(dish) {
    if (dish.id in this.plan) {
      delete this.plan[dish.id];
      this.repo.removeFromMenu(this.week.key, dish.id);
    } else {
      const day = this.pickDay();
      this.plan[dish.id] = day;
      this.repo.setMenuDay(this.week.key, dish.id, day);
    }
    this.render();
    this.syncShopping();
  }

  // Einkaufsliste mit dem Menü abgleichen (erst wenn die Liste vom Server geladen ist)
  syncShopping(dishes = this.dishes, plan = this.plan) {
    const week = this.week.key;
    this.shopping.whenLoaded(() => this.sync.reconcile(week, plan, dishes, this.shopping.items));
  }

  // ----- Gericht anlegen / bearbeiten -----
  openDishEditor(dish, presetName = "") {
    const name = h("input", { type: "text", placeholder: "z. B. Lieblings-Eintopf", value: dish?.name ?? presetName, autocomplete: "off", autocapitalize: "sentences" });
    const ingredients = new ItemListField(dish?.ingredients ?? [], "Zutat hinzufügen", (t) => this.shopping.normalizeName(t));

    const save = () => {
      ingredients.add(false); // noch nicht bestätigte Eingabe nicht verlieren
      const n = name.value.trim();
      if (!n) return name.focus();
      if (!ingredients.items.length) return ingredients.input.focus();
      const data = { name: n, ingredients: ingredients.items };
      if (dish) {
        this.repo.updateDish(dish.id, data);
        // Ist das Gericht im Menü, die Einkaufsliste mit den geänderten Zutaten abgleichen
        if (dish.id in this.plan) this.syncShopping(this.dishes.map((d) => (d.id === dish.id ? { ...d, ...data } : d)));
      } else {
        this.repo.addDish(data);
      }
      Modal.close();
    };

    const remove = () => {
      if (!confirm(`Gericht „${dish.name}“ wirklich löschen?`)) return;
      this.repo.deleteDish(dish.id);
      if (dish.id in this.plan) {
        const plan = { ...this.plan };
        delete plan[dish.id];
        this.plan = plan;
        this.repo.removeFromMenu(this.week.key, dish.id);
        this.syncShopping(this.dishes.filter((d) => d.id !== dish.id), plan);
      }
      Modal.close();
    };

    Modal.open(
      h("h3", {}, dish ? "Gericht bearbeiten" : "Neues Gericht"),
      h("div", { class: "field" }, h("label", {}, "Name"), name),
      h("div", { class: "field" }, h("label", {}, "Zutaten"), ingredients.el),
      h("button", { class: "btn primary block", onclick: save }, "Speichern"),
      dish && h("button", { class: "btn danger block", onclick: remove }, "Löschen"));
  }
}

// =====================================================================
//  TasksView: Aufgaben mit Intervall, Ampel und Gesamtscore
// =====================================================================
class TasksView {
  static EXAMPLES = [
    ["Fenster putzen", 3, "monate"], ["Bad putzen", 1, "wochen"], ["Staubsaugen", 1, "wochen"],
    ["Bettwäsche wechseln", 2, "wochen"], ["Kühlschrank reinigen", 1, "monate"]
  ];

  static LATER_DAYS = 14; // Aufgaben, die frühestens in so vielen Tagen fällig sind, kommen in "Später fällig"

  constructor(repo) {
    this.repo = repo;
    this.tasks = [];
    this.laterOpen = false; // "Später fällig" aufgeklappt?
    this.scoreBox = h("div", { class: "card score" });
    this.listBox = h("div", { class: "content", style: "padding:0" });
    this.el = h("section", { class: "content hidden" },
      this.scoreBox, this.listBox,
      h("button", { class: "btn primary block", onclick: () => this.openEditor() }, Icons.get("plus", 20), "Aufgabe hinzufügen"));
    this.render(); // sofort Score-Bereich zeigen, bis Daten eintreffen
    repo.listen("tasks", (list) => { this.tasks = list; this.render(); });
  }

  render() {
    const now = Date.now();
    this.renderScore(now);
    // Nach Fälligkeit sortieren: überfällig zuerst, dann die als Nächstes anstehenden
    const sorted = [...this.tasks].sort((a, b) => ScoreCalculator.remaining(a, now) - ScoreCalculator.remaining(b, now));
    if (!sorted.length) {
      this.listBox.replaceChildren(h("div", { class: "card empty" },
        h("p", {}, "Noch keine Aufgaben angelegt."),
        h("button", { class: "btn soft", onclick: () => this.addExamples() }, "Beispiele hinzufügen")));
      return;
    }
    // Aufgaben, die noch lange nicht dran sind, wandern in einen einklappbaren Bereich
    const limit = TasksView.LATER_DAYS * DAY;
    const soon = sorted.filter((t) => ScoreCalculator.remaining(t, now) <= limit);
    const later = sorted.filter((t) => ScoreCalculator.remaining(t, now) > limit);

    const parts = soon.map((t) => this.card(t, now));
    if (!soon.length) parts.push(h("div", { class: "card empty" }, `Nichts fällig in den nächsten ${TasksView.LATER_DAYS} Tagen`));
    if (later.length) parts.push(this.laterSection(later, now));
    this.listBox.replaceChildren(...parts);
  }

  // Einklappbarer Bereich "Später fällig" mit Anzahl; der Zustand bleibt beim Aktualisieren erhalten
  laterSection(later, now) {
    const toggle = h("button", { class: "later-toggle" + (this.laterOpen ? " open" : ""), "aria-expanded": String(this.laterOpen),
      onclick: () => { this.laterOpen = !this.laterOpen; this.render(); } },
      h("span", {}, "Später fällig", h("span", { class: "count" }, String(later.length))),
      Icons.get("chevron", 20));
    return h("div", { class: "later" }, toggle, ...(this.laterOpen ? later.map((t) => this.card(t, now)) : []));
  }

  renderScore(now) {
    const score = ScoreCalculator.overall(this.tasks, now);
    const R = 52, C = 2 * Math.PI * R;
    const value = score ?? 0;
    const ring = h("div", { class: "ring" });
    ring.innerHTML = `<svg width="120" height="120" viewBox="0 0 120 120">
      <circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--line)" stroke-width="12"/>
      <circle cx="60" cy="60" r="${R}" fill="none" stroke="${ScoreCalculator.scoreColor(value)}" stroke-width="12"
        stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - value / 100)}"
        style="transition: stroke-dashoffset .6s ease"/></svg>
      <div class="num">${score ?? "–"}</div>`;
    const late = this.tasks.filter((t) => ScoreCalculator.ratio(t, now) >= 1).length;
    this.scoreBox.replaceChildren(ring, h("div", {},
      h("h2", {}, score === null ? "Ordnungs-Score" : ScoreCalculator.label(score)),
      h("p", {}, score === null ? "Lege Aufgaben an, dann wird dein Score berechnet."
        : late ? `${late} ${late === 1 ? "Aufgabe ist" : "Aufgaben sind"} überfällig.` : "Alles im grünen Bereich.")));
  }

  card(task, now) {
    const ratio = ScoreCalculator.ratio(task, now);
    const state = ScoreCalculator.state(ratio);
    const width = Math.min(100, Math.round(ratio * 100));
    return h("div", { class: "card task" },
      h("div", { class: "task-top" },
        h("span", { class: "dot " + state }),
        h("button", { class: "task-name", onclick: () => this.openEditor(task) }, task.name)),
      h("div", { class: "bar" }, h("i", { class: state, style: `width:${width}%` })),
      h("div", { class: "task-info" }, `${ScoreCalculator.describe(task, now)} · ${ScoreCalculator.intervalText(task)}`),
      h("button", { class: "btn soft block", onclick: () => this.repo.completeTask(task.id) }, Icons.get("check", 18), "Erledigt"));
  }

  addExamples() {
    TasksView.EXAMPLES.forEach(([name, v, u]) =>
      this.repo.addTask({ name, intervalValue: v, intervalUnit: u, lastDone: Date.now() }));
  }

  // Dialog zum Anlegen (task = undefined) oder Bearbeiten
  openEditor(task) {
    const toInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const today = toInput(Date.now());
    const name = h("input", { type: "text", placeholder: "z. B. Fenster putzen", value: task?.name ?? "" });
    const num = h("input", { type: "number", min: "1", max: "999", inputmode: "numeric", value: String(task?.intervalValue ?? 1) });
    const unit = h("select", {}, ...Object.entries(ScoreCalculator.UNITS).map(([k, u]) =>
      h("option", { value: k }, u.many)));
    unit.value = task?.intervalUnit ?? "wochen";
    const last = h("input", { type: "date", max: today, value: toInput(task?.lastDone ?? Date.now()) });

    const save = () => {
      const n = name.value.trim();
      const v = parseInt(num.value, 10);
      if (!n || !(v >= 1) || !last.value) return;
      const data = { name: n, intervalValue: v, intervalUnit: unit.value, lastDone: new Date(last.value + "T12:00:00").getTime() };
      task ? this.repo.updateTask(task.id, data) : this.repo.addTask(data);
      Modal.close();
    };

    Modal.open(
      h("h3", {}, task ? "Aufgabe bearbeiten" : "Neue Aufgabe"),
      h("div", { class: "field" }, h("label", {}, "Name"), name),
      h("div", { class: "field" }, h("label", {}, "Intervall: alle …"),
        h("div", { class: "row" }, num, unit)),
      h("div", { class: "field" }, h("label", {}, "Zuletzt erledigt am"), last),
      h("button", { class: "btn primary block", onclick: save }, "Speichern"),
      task && h("button", { class: "btn danger block", onclick: () => {
        if (confirm(`„${task.name}“ wirklich löschen?`)) { this.repo.deleteTask(task.id); Modal.close(); }
      } }, "Löschen"));
  }
}

// =====================================================================
//  App: Start, Haushaltscode, Tabs, Einstellungen
// =====================================================================
class App {
  constructor(root) { this.root = root; }

  async start() {
    this.registerServiceWorker();
    this.disableZoom();
    if (firebaseConfig.apiKey.startsWith("DEIN")) {
      return this.showMessage("Firebase noch nicht eingerichtet", "Trage deine Firebase-Daten in firebase-config.js ein (siehe README.md, Schritt 1).");
    }
    const app = initializeApp(firebaseConfig);
    // Offline-Speicher: Daten bleiben auf dem Gerät erhalten und werden später synchronisiert
    this.db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
    try {
      await signInAnonymously(getAuth(app));
    } catch (e) {
      console.error(e);
      return this.showMessage("Anmeldung fehlgeschlagen", "Beim ersten Start wird Internet benötigt. Prüfe außerdem, ob „Anonym“ in Firebase Authentication aktiviert ist.");
    }
    // Schnellzugriff per Link, z. B. für einen Kurzbefehl: ?code=XXXXXXXXXXXX&add=Milch
    const params = new URLSearchParams(location.search);
    const linkCode = Session.normalize(params.get("code") || "");
    if (linkCode.length === 12 && !Session.get()) Session.set(linkCode);

    const code = Session.get();
    code ? this.showMain(code) : this.showWelcome();
    if (code) this.handleQuickAdd(params);
  }

  // Verarbeitet ?add=Produkt: Eintrag hinzufügen. Ohne Wert wird nur das Eingabefeld geöffnet.
  handleQuickAdd(params) {
    if (!params.has("add")) return;
    const text = (params.get("add") || "").trim();
    this.select("shopping");
    if (text) this.shopping.whenLoaded(() => this.shopping.add(text));
    else this.shopping.input.focus();
    history.replaceState(null, "", location.pathname); // Parameter aus der Adresse entfernen
  }

  // Verhindert versehentliches Zoomen per Pinch-Geste (Doppeltipp-Zoom blockiert das CSS)
  disableZoom() {
    ["gesturestart", "gesturechange", "gestureend"].forEach((t) =>
      document.addEventListener(t, (e) => e.preventDefault()));
  }

  registerServiceWorker() {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  showMessage(title, text) {
    this.root.replaceChildren(h("div", { class: "welcome" }, h("div", { class: "logo" }, Icons.get("settings", 40)), h("h1", {}, title), h("p", { class: "hint" }, text)));
  }

  // --- Startbildschirm: neuen Haushalt anlegen oder beitreten ---
  showWelcome() {
    const codeInput = h("input", { type: "text", placeholder: "Code eingeben (XXXX-XXXX-XXXX)", autocapitalize: "characters", autocomplete: "off" });
    const join = () => {
      const code = Session.normalize(codeInput.value);
      if (code.length !== 12) return alert("Der Code besteht aus 12 Zeichen.");
      Session.set(code); this.showMain(code);
    };
    this.root.replaceChildren(h("div", { class: "welcome" },
      h("div", { class: "logo" }, Icons.get("home", 44)),
      h("h1", {}, "Willkommen"),
      h("p", { class: "hint" }, "Lege einen neuen Haushalt an oder tritt mit dem Code einer anderen Person bei."),
      h("button", { class: "btn primary block", onclick: () => { const c = Session.generate(); Session.set(c); this.showMain(c); } }, "Neuen Haushalt erstellen"),
      h("div", { class: "hint" }, "oder"),
      h("div", { class: "field" }, codeInput),
      h("button", { class: "btn soft block", onclick: join }, "Mit Code beitreten")));
  }

  // --- Hauptansicht ---
  showMain(code) {
    this.repo = new Repository(this.db, code);
    this.shopping = new ShoppingView(this.repo);
    this.dishes = new DishesView(this.repo, this.shopping);
    this.tasks = new TasksView(this.repo);
    this.views = { shopping: this.shopping, dishes: this.dishes, tasks: this.tasks };

    this.title = h("h1", {}, "Haushalt");
    this.sub = h("div", { class: "sub" });
    const header = h("div", { class: "header" }, h("div", {}, this.title, this.sub),
      h("button", { class: "icon-btn", onclick: () => this.openSettings(code) }, Icons.get("settings", 22)));

    this.tabButtons = {
      shopping: h("button", { class: "tab", onclick: () => this.select("shopping") }, Icons.get("cart", 24), "Einkauf"),
      dishes: h("button", { class: "tab", onclick: () => this.select("dishes") }, Icons.get("dish", 24), "Gerichte"),
      tasks: h("button", { class: "tab", onclick: () => this.select("tasks") }, Icons.get("tasks", 24), "Haushalt")
    };
    const tabbar = h("nav", { class: "tabbar" }, this.tabButtons.shopping, this.tabButtons.dishes, this.tabButtons.tasks);
    this.offline = h("div", { class: "status hidden" }, "Offline");

    // Rotes Fehlerbanner (zeigt z. B. "permission-denied", wenn die Firestore-Regeln fehlen)
    this.errorBox = h("div", { class: "error-banner hidden", onclick: () => this.errorBox.classList.add("hidden") });
    Repository.onError = (text) => { this.errorBox.textContent = text; this.errorBox.classList.remove("hidden"); };

    this.root.replaceChildren(this.offline, this.errorBox, header, this.tasks.el, this.dishes.el, this.shopping.el, tabbar);
    this.select("shopping"); // App startet immer mit der Einkaufsliste

    // Ampel regelmäßig aktualisieren (Zeit vergeht auch ohne Änderungen)
    setInterval(() => { this.tasks.render(); this.dishes.checkWeek(); }, 60000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { this.tasks.render(); this.dishes.checkWeek(); } });
    const updateOnline = () => this.offline.classList.toggle("hidden", navigator.onLine);
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    updateOnline();
  }

  select(tab) {
    Object.entries(this.views).forEach(([k, v]) => v.el.classList.toggle("hidden", k !== tab));
    Object.entries(this.tabButtons).forEach(([k, b]) => b.classList.toggle("active", k === tab));
    this.title.textContent = { shopping: "Einkaufsliste", dishes: "Gerichte", tasks: "Haushalt" }[tab];
    this.sub.textContent = ""; // kein Untertitel
  }

  openSettings(code) {
    Modal.open(
      h("h3", {}, "Einstellungen"),
      h("div", { class: "field" }, h("label", {}, "Haushaltscode"), h("div", { class: "code" }, Session.format(code))),
      h("p", { class: "hint" }, "Gib diesen Code an Mitbewohner weiter. Wer ihn auf seinem iPhone eingibt, arbeitet an denselben Listen. Gib ihn nur an Personen weiter, denen du vertraust."),
      h("button", { class: "btn soft block", onclick: async () => {
        try { await navigator.clipboard.writeText(Session.format(code)); alert("Code kopiert."); } catch { alert(Session.format(code)); }
      } }, "Code kopieren"),
      h("button", { class: "btn danger block", onclick: () => {
        if (confirm("Haushalt auf diesem Gerät verlassen? Die Daten bleiben erhalten, du brauchst den Code zum erneuten Beitritt.")) {
          this.repo.stop(); Session.clear(); location.reload();
        }
      } }, "Haushalt verlassen"),
      h("button", { class: "btn block", onclick: () => Modal.close() }, "Schließen"));
  }
}

new App(document.getElementById("app")).start();
