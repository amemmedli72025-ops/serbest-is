/* ==========================================================
   AquaGuard AI - admin paneli (Supabase Auth + Database + Storage)
   Supabase ayarları /api/config-dan gəlir (Vercel mühit dəyişənləri).
   ========================================================== */

const BUCKET = "report-photos";
const SENSOR_REFRESH_MS = 60000;   // sensor datası 10 dəqiqədə bir dəyişir

const TYPE_LABEL = { leak: "Su sızması", burst: "Boru partlayışı", flood: "Daşqın", other: "Digər problem" };
const URGENCY_LABEL = { high: "Təcili", medium: "Diqqət", low: "Aşağı" };
const STATUS_LABEL = { new: "Yeni", in_progress: "İcrada", resolved: "Həll olunub", rejected: "Rədd edildi" };
const RISK_LABEL = { high: "Təcili", medium: "Diqqət", low: "Normal" };
const LEVEL_LABEL = { danger: "Təcili", warning: "Xəbərdarlıq", info: "Məlumat" };
const LEVEL_COLOR = { danger: "#C8283F", warning: "#D99A00", info: "#1D6E8C" };
const OPEN = new Set(["new", "in_progress"]);

// Server sensor datasını verə bilməsə, ərazi seçimi üçün bu siyahı işlədilir
const SENSOR_FALLBACK = [
  { id: "S1", name: "Nizami küçəsi", lat: 40.3765, lng: 49.8395, risk: "low", pressure: 4.6, flow: 38.0 },
  { id: "S2", name: "Neftçilər prospekti", lat: 40.3685, lng: 49.8430, risk: "medium", pressure: 3.9, flow: 52.4 },
  { id: "S3", name: "28 May küçəsi", lat: 40.3800, lng: 49.8520, risk: "low", pressure: 4.4, flow: 41.2 },
  { id: "S4", name: "Azadlıq prospekti", lat: 40.4180, lng: 49.8700, risk: "high", pressure: 3.1, flow: 71.5 },
  { id: "S5", name: "Bakıxanov küçəsi", lat: 40.3950, lng: 49.8200, risk: "low", pressure: 4.5, flow: 44.0 },
];

/* Elan şablonları: {area} və {until} avtomatik doldurulur */
const TEMPLATES = {
  outage: {
    level: "danger", hours: "6",
    title: "Qəza-bərpa işləri: su verilişi dayandırılıb",
    message: "{area} ərazisində su borusunda qəza aşkarlanıb, ekipaj yerindədir. Təmir müddətində ətraf binalarda su verilişi müvəqqəti dayandırılıb. Təxmini bərpa vaxtı: {until}.",
  },
  lowpressure: {
    level: "warning", hours: "12",
    title: "Aşağı su təzyiqi gözlənilir",
    message: "{area} ərazisində şəbəkədə yoxlama aparılır. {until} tarixinədək yuxarı mərtəbələrdə su təzyiqi aşağı ola bilər. Narahatlığa görə üzr istəyirik.",
  },
  flood: {
    level: "warning", hours: "24",
    title: "Daşqın xəbərdarlığı",
    message: "{area} ətrafında güclü yağış gözlənilir, drenaj sistemi yüklənə bilər. Zirzəmi və alçaq mərtəbələrdə ehtiyatlı olun. Su basmasını görsəniz, \"Problem bildir\" ilə bizə göndərin.",
  },
  planned: {
    level: "info", hours: "24",
    title: "Planlı profilaktik işlər",
    message: "{area} ərazisində {until} tarixinədək planlı profilaktik işlər aparılır. Su verilişində qısa fasilələr ola bilər.",
  },
  restored: {
    level: "info", hours: "2",
    title: "Su verilişi bərpa olunub",
    message: "{area} ərazisində təmir işləri başa çatıb, su verilişi bərpa olunub. Anlayışınız üçün təşəkkür edirik.",
  },
};

const $ = (id) => document.getElementById(id);

function esc(text) {
  const d = document.createElement("div");
  d.textContent = String(text ?? "");
  return d.innerHTML;
}

// Bakı vaxtı ilə "13.11 23:26" formatı (brauzerin dil ayarından asılı olmadan)
function fmtBaku(iso) {
  const parts = {};
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Baku", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(iso)).forEach((p) => { parts[p.type] = p.value; });
  return `${parts.day}.${parts.month} ${parts.hour}:${parts.minute}`;
}
const fmtTime = fmtBaku;

function show(view) {
  for (const v of ["loginView", "messageView", "dashView"]) $(v).hidden = v !== view;
  if (view === "dashView") setTimeout(() => map.invalidateSize(), 50);
}

function showMessage(text, withLogout) {
  $("messageText").textContent = text;
  $("messageLogout").hidden = !withLogout;
  show("messageView");
}

/* ----------------------------------------------------------
   1. SUPABASE QOŞULMASI
   ---------------------------------------------------------- */
let sb = null;
let reports = [];
let announcements = [];
let sensors = [];
let sensorAlerts = [];
let selectedId = null;
let channel = null;
let sensorTimer = null;

async function init() {
  let cfg;
  try {
    const res = await fetch("/api/config");
    if (!res.ok) throw new Error(res.status);
    cfg = await res.json();
  } catch {
    return showMessage("Server ilə əlaqə yoxdur (/api/config cavab vermir). Vercel-də son deploy-u yoxlayın.");
  }
  if (!cfg.supabase_url || !cfg.supabase_key) {
    return showMessage("Supabase qoşulmayıb. Vercel-də SUPABASE_URL və SUPABASE_PUBLISHABLE_KEY dəyişənlərini təyin edib Redeploy edin.");
  }

  sb = supabase.createClient(cfg.supabase_url, cfg.supabase_key);

  sb.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") onSignedOut();
    else if (event === "SIGNED_IN" && session) setTimeout(() => onSignedIn(session), 0);
  });

  const { data } = await sb.auth.getSession();
  if (data.session) onSignedIn(data.session);
  else show("loginView");
}

let signingIn = false;
async function onSignedIn(session) {
  if (signingIn || !$("dashView").hidden) return;
  signingIn = true;
  try {
    const { data: isAdmin, error } = await sb.rpc("is_admin");
    if (error) return showMessage("Yoxlama alınmadı: " + error.message + ". schema.sql işə salınıbmı?", true);
    if (!isAdmin) return showMessage(`${session.user.email} admin deyil. Admin əlavə etmək üçün README-yə baxın.`, true);

    $("whoami").textContent = session.user.email;
    show("dashView");
    await Promise.all([loadReports(), loadAnnouncements(), loadSensors()]);
    subscribe();
    clearInterval(sensorTimer);
    sensorTimer = setInterval(loadSensors, SENSOR_REFRESH_MS);
  } finally {
    signingIn = false;
  }
}

function onSignedOut() {
  if (channel) sb.removeChannel(channel);
  channel = null;
  clearInterval(sensorTimer);
  reports = [];
  announcements = [];
  selectedId = null;
  $("reportDetail").hidden = true;
  show("loginView");
}

/* ----------------------------------------------------------
   2. GİRİŞ / ÇIXIŞ
   ---------------------------------------------------------- */
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("loginBtn");
  btn.disabled = true;
  btn.textContent = "Yoxlanılır…";
  $("loginError").hidden = true;
  let error;
  try {
    ({ error } = await sb.auth.signInWithPassword({
      email: $("email").value.trim(),
      password: $("password").value,
    }));
  } catch (err) {
    error = err;
  } finally {
    btn.disabled = false;
    btn.textContent = "Daxil ol";
  }
  if (error) {
    $("loginError").textContent = error.message === "Invalid login credentials"
      ? "E-poçt və ya şifrə yanlışdır."
      : error.message;
    $("loginError").hidden = false;
  } else {
    $("password").value = "";
  }
});

const logout = () => sb.auth.signOut();
$("logoutBtn").addEventListener("click", logout);
$("messageLogout").addEventListener("click", logout);

/* ----------------------------------------------------------
   3. TABLAR
   ---------------------------------------------------------- */
let currentTab = "reports";
function setTab(name) {
  currentTab = name;
  document.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
  document.querySelectorAll(".tabpanel").forEach((p) => { p.hidden = p.dataset.panel !== name; });
  if (name !== "announce") setPickMode(false);
}
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => setTab(t.dataset.tab)));

function updateTabCounts() {
  const n = reports.filter((r) => r.status === "new").length;
  $("tabCountReports").textContent = n ? n : "";
  const live = announcements.filter(isLive).length;
  $("tabCountAnnounce").textContent = live ? live : "";
  $("tabCountSensors").textContent = sensorAlerts.length ? sensorAlerts.length : "";
}

/* ----------------------------------------------------------
   4. XƏRİTƏ
   ---------------------------------------------------------- */
const map = L.map("map").setView([40.395, 49.85], 12);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "© OpenStreetMap",
}).addTo(map);

const announceLayer = L.layerGroup().addTo(map);
const sensorLayer = L.layerGroup().addTo(map);
const reportLayer = L.layerGroup().addTo(map);
const previewLayer = L.layerGroup().addTo(map);
const announceCircles = {};

function reportIcon(r, selected) {
  const cls = OPEN.has(r.status) ? `pin-${r.urgency}` : "pin-done";
  return L.divIcon({
    className: "pin-wrap",
    html: `<span class="pin ${cls}${selected ? " pin-selected" : ""}"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

function drawReportMarkers() {
  reportLayer.clearLayers();
  for (const r of filteredReports()) {
    if (r.lat == null || r.lng == null) continue;
    L.marker([r.lat, r.lng], { icon: reportIcon(r, r.id === selectedId), title: TYPE_LABEL[r.type] })
      .on("click", (e) => {
        if (pickMode) return map.fire("click", { latlng: e.latlng });
        setTab("reports");
        openReport(r.id);
      })
      .addTo(reportLayer);
  }
}

/* ----------------------------------------------------------
   5. VƏTƏNDAŞ BİLDİRİŞLƏRİ
   ---------------------------------------------------------- */
async function loadReports() {
  const { data, error } = await sb
    .from("reports")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) {
    $("reportList").innerHTML = `<li class="empty">Yüklənmədi: ${esc(error.message)}</li>`;
    return;
  }
  reports = data;
  renderReports();
}

function filteredReports() {
  const f = $("statusFilter").value;
  if (f === "all") return reports;
  if (f === "open") return reports.filter((r) => OPEN.has(r.status));
  return reports.filter((r) => r.status === f);
}

function renderReports() {
  const n = (s) => reports.filter((r) => r.status === s).length;
  $("adminSummary").innerHTML = `
    <div class="stat stat-high"><b>${n("new")}</b><span>Yeni</span></div>
    <div class="stat stat-medium"><b>${n("in_progress")}</b><span>İcrada</span></div>
    <div class="stat stat-low"><b>${n("resolved")}</b><span>Həll olunub</span></div>`;

  const list = filteredReports();
  $("reportList").innerHTML = list.length
    ? list.map((r) => `
      <li>
        <button class="alert alert-${OPEN.has(r.status) ? esc(r.urgency) : "low"}${r.id === selectedId ? " alert-active" : ""}" type="button" data-id="${esc(r.id)}">
          <div class="alert-top">
            <span>${esc(TYPE_LABEL[r.type] || r.type)} · ${esc(URGENCY_LABEL[r.urgency] || r.urgency)}</span>
            <span class="alert-time">${esc(fmtTime(r.created_at))}</span>
          </div>
          <div class="alert-msg">${esc(r.note || r.description || "")}</div>
          <span class="badge badge-${esc(r.status)}">${esc(STATUS_LABEL[r.status] || r.status)}</span>
        </button>
      </li>`).join("")
    : '<li class="empty">Bu filtrə uyğun bildiriş yoxdur.</li>';

  $("reportList").querySelectorAll(".alert").forEach((b) =>
    b.addEventListener("click", () => openReport(b.dataset.id)));
  drawReportMarkers();
  updateTabCounts();
  fillAreaOptions();
}

$("statusFilter").addEventListener("change", renderReports);

async function openReport(id) {
  const r = reports.find((x) => x.id === id);
  if (!r) return;
  selectedId = id;
  renderReports();

  $("reportDetail").hidden = false;
  $("rdTitle").textContent = `${TYPE_LABEL[r.type] || r.type} · ${URGENCY_LABEL[r.urgency] || r.urgency}`;
  $("rdMeta").textContent = `${fmtTime(r.created_at)} · №${r.id.slice(0, 8).toUpperCase()}`;
  $("rdDesc").textContent = r.description || "—";
  $("rdNoteWrap").hidden = !r.note;
  $("rdNote").textContent = r.note || "";
  $("rdStatus").value = r.status;
  $("rdAdminNote").value = r.admin_note || "";
  $("rdMsg").textContent = "";

  if (r.lat != null && r.lng != null) {
    $("rdLocation").innerHTML =
      `<a href="https://www.google.com/maps?q=${r.lat},${r.lng}" target="_blank" rel="noopener">Xəritədə aç (${r.lat.toFixed(5)}, ${r.lng.toFixed(5)})</a>`;
    map.flyTo([r.lat, r.lng], Math.max(map.getZoom(), 15), { duration: 0.6 });
  } else {
    $("rdLocation").textContent = "Yer göstərilməyib.";
  }

  $("rdPhotoLink").hidden = true;
  $("rdNoPhoto").hidden = true;
  if (r.photo_path) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(r.photo_path, 3600);
    if (selectedId !== id) return;
    if (error || !data) {
      $("rdNoPhoto").textContent = "Şəkil açılmadı.";
      $("rdNoPhoto").hidden = false;
    } else {
      $("rdPhoto").src = data.signedUrl;
      $("rdPhotoLink").href = data.signedUrl;
      $("rdPhotoLink").hidden = false;
    }
  } else {
    $("rdNoPhoto").textContent = "Şəkil yoxdur.";
    $("rdNoPhoto").hidden = false;
  }
  $("reportDetail").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

$("rdClose").addEventListener("click", () => {
  selectedId = null;
  $("reportDetail").hidden = true;
  renderReports();
});

$("rdForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = selectedId;
  if (!id) return;
  $("rdSave").disabled = true;
  const { data, error } = await sb
    .from("reports")
    .update({ status: $("rdStatus").value, admin_note: $("rdAdminNote").value.trim() || null })
    .eq("id", id)
    .select()
    .single();
  $("rdSave").disabled = false;
  if (error) {
    $("rdMsg").textContent = "Saxlanmadı: " + error.message;
    return;
  }
  upsertReport(data);
  $("rdMsg").textContent = "Yadda saxlanıldı.";
});

$("rdDelete").addEventListener("click", async () => {
  const r = reports.find((x) => x.id === selectedId);
  if (!r || !confirm("Bu bildiriş və şəkli birdəfəlik silinsin? Geri qaytarmaq mümkün olmayacaq.")) return;
  if (r.photo_path) await sb.storage.from(BUCKET).remove([r.photo_path]);
  const { error } = await sb.from("reports").delete().eq("id", r.id);
  if (error) {
    $("rdMsg").textContent = "Silinmədi: " + error.message;
    return;
  }
  reports = reports.filter((x) => x.id !== r.id);
  selectedId = null;
  $("reportDetail").hidden = true;
  renderReports();
});

// Vətəndaş bildirişindən elan hazırlamaq
$("rdAnnounce").addEventListener("click", () => {
  const r = reports.find((x) => x.id === selectedId);
  if (!r) return;
  const tpl = r.type === "flood" ? "flood" : r.urgency === "high" ? "outage" : "lowpressure";
  prepareAnnouncement(r.lat != null ? `r:${r.id}` : "none", tpl);
});

function upsertReport(row) {
  const i = reports.findIndex((x) => x.id === row.id);
  if (i >= 0) reports[i] = row;
  else reports.unshift(row);
  renderReports();
}

/* ----------------------------------------------------------
   6. RƏSMİ ELANLAR
   ---------------------------------------------------------- */
function isLive(a) {
  const now = Date.now();
  return a.active && new Date(a.starts_at).getTime() <= now && (!a.ends_at || new Date(a.ends_at).getTime() > now);
}

async function loadAnnouncements() {
  const { data, error } = await sb
    .from("announcements")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    const hint = /relation|does not exist|schema cache/i.test(error.message)
      ? " — 02_announcements.sql işə salınıbmı?"
      : "";
    $("anList").innerHTML = `<li class="empty">Yüklənmədi: ${esc(error.message)}${esc(hint)}</li>`;
    return;
  }
  announcements = data;
  renderAnnouncements();
}

function announceState(a) {
  if (!a.active) return ["Dayandırılıb", "rejected"];
  if (a.ends_at && new Date(a.ends_at).getTime() <= Date.now()) return ["Müddəti bitib", "rejected"];
  return ["Qüvvədədir", "resolved"];
}

function renderAnnouncements() {
  // Xəritə: yalnız qüvvədə olanlar
  announceLayer.clearLayers();
  for (const k of Object.keys(announceCircles)) delete announceCircles[k];
  for (const a of announcements.filter(isLive)) {
    if (a.lat == null || a.lng == null) continue;
    const color = LEVEL_COLOR[a.level] || LEVEL_COLOR.info;
    announceCircles[a.id] = L.circle([a.lat, a.lng], {
      radius: a.radius_m || 500, color, weight: 2, fillColor: color, fillOpacity: 0.1,
      dashArray: a.level === "info" ? "6 6" : null,
    })
      .bindPopup(`<b>${esc(a.title)}</b><br>${esc(a.area_name || "")}`)
      .on("click", (e) => {
        if (!pickMode) return;
        e.target.closePopup();
        map.fire("click", { latlng: e.latlng });
      })
      .addTo(announceLayer);
  }

  const list = $("anFilter").value === "live" ? announcements.filter(isLive) : announcements;
  $("anList").innerHTML = list.length
    ? list.map((a) => {
      const [stateText, stateCls] = announceState(a);
      return `
      <li class="an-item">
        <button class="alert alert-${a.level === "danger" ? "high" : a.level === "warning" ? "medium" : "low"}" type="button" data-id="${esc(a.id)}">
          <div class="alert-top">
            <span>${esc(LEVEL_LABEL[a.level] || a.level)}${a.area_name ? " · " + esc(a.area_name) : ""}</span>
            <span class="alert-time">${esc(fmtTime(a.created_at))}</span>
          </div>
          <div><b>${esc(a.title)}</b></div>
          <div class="alert-msg">${esc(a.message)}</div>
          <span class="badge badge-${stateCls}">${esc(stateText)}${a.ends_at ? " · " + esc(fmtTime(a.ends_at)) + " tarixinədək" : ""}</span>
        </button>
        <div class="an-actions">
          ${a.active
            ? `<button class="btn btn-ghost btn-sm" type="button" data-act="stop" data-id="${esc(a.id)}">Dayandır</button>`
            : `<button class="btn btn-ghost btn-sm" type="button" data-act="start" data-id="${esc(a.id)}">Yenidən aktiv et</button>`}
          <button class="btn btn-danger btn-sm" type="button" data-act="delete" data-id="${esc(a.id)}">Sil</button>
        </div>
      </li>`;
    }).join("")
    : '<li class="empty">Elan yoxdur. Yuxarıdakı formadan ilk elanı göndərin.</li>';

  $("anList").querySelectorAll(".alert").forEach((b) => b.addEventListener("click", () => {
    const c = announceCircles[b.dataset.id];
    if (c) { map.flyToBounds(c.getBounds(), { maxZoom: 15, duration: 0.6 }); c.openPopup(); }
  }));
  $("anList").querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => announceAction(b.dataset.act, b.dataset.id)));
  updateTabCounts();
}

$("anFilter").addEventListener("change", renderAnnouncements);

async function announceAction(act, id) {
  let error;
  if (act === "delete") {
    if (!confirm("Bu elan birdəfəlik silinsin?")) return;
    ({ error } = await sb.from("announcements").delete().eq("id", id));
    if (!error) announcements = announcements.filter((a) => a.id !== id);
  } else {
    const patch = { active: act === "start" };
    // Müddəti bitmiş elanı yenidən aktiv edəndə müddəti 6 saat uzadırıq
    const a = announcements.find((x) => x.id === id);
    if (act === "start" && a && a.ends_at && new Date(a.ends_at).getTime() <= Date.now()) {
      patch.ends_at = new Date(Date.now() + 6 * 3600e3).toISOString();
    }
    let data;
    ({ data, error } = await sb.from("announcements").update(patch).eq("id", id).select().single());
    if (!error) upsertAnnouncement(data, false);
  }
  if (error) alert("Alınmadı: " + error.message);
  renderAnnouncements();
}

function upsertAnnouncement(row, rerender = true) {
  const i = announcements.findIndex((x) => x.id === row.id);
  if (i >= 0) announcements[i] = row;
  else announcements.unshift(row);
  if (rerender) renderAnnouncements();
}

/* ---- Elan formu: ərazi seçimi ---- */
const draft = { lat: null, lng: null };
let pickMode = false;
let lastGenerated = { title: "", message: "" };

function areaCandidates() {
  const problem = sensors.filter((s) => s.risk !== "low");
  const normal = sensors.filter((s) => s.risk === "low");
  const located = reports.filter((r) => OPEN.has(r.status) && r.lat != null).slice(0, 15);
  return { problem, normal, located };
}

function fillAreaOptions() {
  const sel = $("anArea");
  const prev = sel.value;
  const { problem, normal, located } = areaCandidates();
  const opt = (v, t) => `<option value="${esc(v)}">${esc(t)}</option>`;
  sel.innerHTML =
    opt("", "— Ərazi seçin —") +
    (problem.length ? `<optgroup label="Problemli ərazilər (sensor AI)">${problem.map((s) => opt(`s:${s.id}`, `${s.name} — ${RISK_LABEL[s.risk]}`)).join("")}</optgroup>` : "") +
    (located.length ? `<optgroup label="Vətəndaş bildirişləri">${located.map((r) => opt(`r:${r.id}`, `${TYPE_LABEL[r.type]} · ${fmtTime(r.created_at)}`)).join("")}</optgroup>` : "") +
    (normal.length ? `<optgroup label="Digər sensor əraziləri">${normal.map((s) => opt(`s:${s.id}`, s.name)).join("")}</optgroup>` : "") +
    `<optgroup label="Başqa">${opt("pick", "Xəritədən özüm seçim…")}${opt("none", "Bütün şəhər (ərazisiz)")}</optgroup>`;
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function applyArea(value) {
  setPickMode(value === "pick");
  if (value.startsWith("s:")) {
    const s = sensors.find((x) => x.id === value.slice(2));
    if (s) setDraftPoint(s.lat, s.lng, s.name);
  } else if (value.startsWith("r:")) {
    const r = reports.find((x) => x.id === value.slice(2));
    if (r && r.lat != null) setDraftPoint(r.lat, r.lng, $("anAreaName").value || "");
  } else if (value === "none") {
    draft.lat = draft.lng = null;
    $("anAreaName").value = "Bütün şəhər";
    drawPreview();
  }
  regenerate();
}

function setDraftPoint(lat, lng, name) {
  draft.lat = lat;
  draft.lng = lng;
  if (name !== undefined) $("anAreaName").value = name;
  drawPreview();
  map.flyTo([lat, lng], Math.max(map.getZoom(), 14), { duration: 0.5 });
}

function drawPreview() {
  previewLayer.clearLayers();
  if (draft.lat == null) return;
  const color = LEVEL_COLOR[$("anLevel").value];
  L.circle([draft.lat, draft.lng], {
    radius: Number($("anRadius").value) || 500,
    color, weight: 2, dashArray: "4 6", fillColor: color, fillOpacity: 0.18, interactive: false,
  }).addTo(previewLayer);
  L.circleMarker([draft.lat, draft.lng], { radius: 4, color, fillOpacity: 1, interactive: false }).addTo(previewLayer);
}

function setPickMode(on) {
  pickMode = on;
  $("anPickHint").hidden = !on;
  map.getContainer().classList.toggle("picking", on);
}

map.on("click", (e) => {
  if (!pickMode) return;
  setDraftPoint(+e.latlng.lat.toFixed(5), +e.latlng.lng.toFixed(5));
  if (!$("anAreaName").value || $("anAreaName").value === "Bütün şəhər") {
    $("anAreaName").value = "";
    $("anAreaName").focus();
  }
  setPickMode(false);
  regenerate();
});

/* ---- Elan formu: şablonlar ---- */
function untilText() {
  const h = Number($("anDuration").value);
  if (!h) return "yaxın saatlarda";
  return fmtTime(new Date(Date.now() + h * 3600e3).toISOString());
}

function regenerate(force = false) {
  const t = TEMPLATES[$("anTemplate").value];
  if (!t) return;
  const area = $("anAreaName").value.trim() || "Göstərilən";
  const title = t.title;
  const message = t.message.replaceAll("{area}", area).replaceAll("{until}", untilText());
  // İstifadəçi mətni əl ilə dəyişibsə, üzərinə yazmırıq
  if (force || $("anTitle").value === "" || $("anTitle").value === lastGenerated.title) $("anTitle").value = title;
  if (force || $("anMessage").value === "" || $("anMessage").value === lastGenerated.message) $("anMessage").value = message;
  lastGenerated = { title, message };
}

$("anArea").addEventListener("change", (e) => applyArea(e.target.value));
$("anTemplate").addEventListener("change", () => {
  const t = TEMPLATES[$("anTemplate").value];
  if (t) {
    $("anLevel").value = t.level;
    $("anDuration").value = t.hours;
    drawPreview();
  }
  regenerate(true);
});
$("anDuration").addEventListener("change", () => regenerate());
$("anAreaName").addEventListener("input", () => regenerate());
$("anLevel").addEventListener("change", drawPreview);
$("anRadius").addEventListener("input", drawPreview);

function resetAnnounceForm() {
  $("anForm").reset();
  draft.lat = draft.lng = null;
  lastGenerated = { title: "", message: "" };
  $("anMsg").textContent = "";
  previewLayer.clearLayers();
  setPickMode(false);
}
$("anReset").addEventListener("click", resetAnnounceForm);

function prepareAnnouncement(areaValue, templateKey) {
  setTab("announce");
  resetAnnounceForm();
  fillAreaOptions();
  $("anArea").value = areaValue;
  applyArea(areaValue);
  if (templateKey) {
    $("anTemplate").value = templateKey;
    $("anTemplate").dispatchEvent(new Event("change"));
  }
  $("anTitle").focus();
}

$("anForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const area = $("anArea").value;
  if (!area) {
    $("anMsg").textContent = "Ərazini seçin (və ya \"Bütün şəhər\").";
    return;
  }
  if (area !== "none" && draft.lat == null) {
    $("anMsg").textContent = "Xəritədə nöqtə seçilməyib.";
    return;
  }
  if (!confirm("Elan bütün istifadəçilərin ekranında görünəcək. Göndərilsin?")) return;

  const hours = Number($("anDuration").value);
  const row = {
    title: $("anTitle").value.trim(),
    message: $("anMessage").value.trim(),
    level: $("anLevel").value,
    area_name: $("anAreaName").value.trim() || null,
    lat: area === "none" ? null : draft.lat,
    lng: area === "none" ? null : draft.lng,
    radius_m: Math.min(20000, Math.max(50, Number($("anRadius").value) || 500)),
    ends_at: hours ? new Date(Date.now() + hours * 3600e3).toISOString() : null,
  };

  $("anSend").disabled = true;
  const { data, error } = await sb.from("announcements").insert(row).select().single();
  $("anSend").disabled = false;
  if (error) {
    $("anMsg").textContent = "Göndərilmədi: " + error.message;
    return;
  }
  upsertAnnouncement(data);
  resetAnnounceForm();
  $("anMsg").textContent = "Elan göndərildi. İstifadəçilər onu 15 saniyə ərzində görəcək.";
});

/* ----------------------------------------------------------
   7. SENSORLAR (FastAPI + AI)
   ---------------------------------------------------------- */
async function loadSensors() {
  let ok = true;
  try {
    const snap = await SensorData.snapshot();
    sensors = snap.sensors;
    sensorAlerts = snap.alerts;
    $("sensorNote").textContent = `Vəziyyət: bu gün ${snap.time} (Bakı vaxtı). Data sintetikdir, AI (IsolationForest) ilə əvvəlcədən təhlil olunub.`;
  } catch {
    ok = false;
    sensors = SENSOR_FALLBACK;
    sensorAlerts = [];
    $("sensorNote").textContent = "Sensor datası yüklənmədi. Ərazi seçimi üçün sensorların standart siyahısı göstərilir.";
  }
  $("sensorNote").hidden = false;
  $("sensorNote").classList.toggle("as-of", ok);
  $("sensorNote").classList.toggle("demo-note", !ok);

  sensorLayer.clearLayers();
  for (const s of sensors) {
    L.marker([s.lat, s.lng], {
      title: s.name,
      icon: L.divIcon({ className: "pin-wrap", html: `<span class="sq sq-${s.risk}"></span>`, iconSize: [16, 16], iconAnchor: [8, 8] }),
    })
      .bindTooltip(`${s.name}: ${s.pressure.toFixed(1)} bar, ${s.flow.toFixed(1)} L/s${s.drain != null ? `, drenaj ${s.drain}%` : ""}`)
      .on("click", () => {
        // Seçim rejimində sensora klik = həmin ərazini seçmək
        if (pickMode) {
          setPickMode(false);
          $("anArea").value = `s:${s.id}`;
          applyArea(`s:${s.id}`);
        }
      })
      .addTo(sensorLayer);
  }

  $("sensorAlerts").innerHTML = sensorAlerts.length
    ? sensorAlerts.map((a) => `
      <li class="an-item">
        <div class="alert alert-${esc(a.level)} alert-static">
          <div class="alert-top"><span>${esc(a.street)}</span><span class="alert-time">${esc(a.time)}-dan</span></div>
          <div class="alert-msg"><b>${esc(SensorData.ISSUE_LABEL[a.issue] || "")}</b> · ${esc(a.district || "")}</div>
          <div class="alert-msg">${esc(a.message)}</div>
        </div>
        <div class="an-actions">
          <button class="btn btn-primary btn-sm" type="button" data-sensor="${esc(a.sensor_id)}" data-tpl="${esc(templateFor(a))}">Elan hazırla</button>
        </div>
      </li>`).join("")
    : `<li class="empty">${ok ? "Sensorlarda problem yoxdur." : "Sensor datası alınmadı."}</li>`;

  $("sensorAlerts").querySelectorAll("[data-sensor]").forEach((b) => b.addEventListener("click", () =>
    prepareAnnouncement(`s:${b.dataset.sensor}`, b.dataset.tpl)));

  $("sensorList").innerHTML = sensors.map((s) => `
    <li>
      <div class="alert alert-${esc(s.risk)} alert-static">
        <div class="alert-top"><span>${esc(s.name)}</span><span class="alert-time">${esc(RISK_LABEL[s.risk] || "")}</span></div>
        <div class="alert-msg">${esc(s.district || "")} · ${s.pressure.toFixed(1)} bar · ${s.flow.toFixed(1)} L/s${s.drain != null ? ` · drenaj ${s.drain}%` : ""}</div>
      </div>
    </li>`).join("");

  updateTabCounts();
  fillAreaOptions();
}

// Sensor problemi -> uyğun elan şablonu
function templateFor(a) {
  if (a.issue === "flood") return "flood";
  if (a.issue === "burst") return "outage";
  if (a.issue === "leak") return a.level === "high" ? "outage" : "lowpressure";
  return "lowpressure";
}

/* ----------------------------------------------------------
   8. CANLI YENİLƏNMƏ (Supabase Realtime)
   ---------------------------------------------------------- */
function subscribe() {
  if (channel) sb.removeChannel(channel);
  channel = sb
    .channel("aquaguard-admin")
    .on("postgres_changes", { event: "*", schema: "public", table: "reports" }, (p) => {
      if (p.eventType === "DELETE") {
        reports = reports.filter((x) => x.id !== p.old.id);
        renderReports();
      } else {
        upsertReport(p.new);
        if (p.eventType === "INSERT") flashTitle();
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "announcements" }, (p) => {
      if (p.eventType === "DELETE") {
        announcements = announcements.filter((x) => x.id !== p.old.id);
        renderAnnouncements();
      } else {
        upsertAnnouncement(p.new);
      }
    })
    .subscribe();
}

let flashTimer = null;
function flashTitle() {
  const base = "AquaGuard AI · Admin";
  let on = true, n = 0;
  clearInterval(flashTimer);
  flashTimer = setInterval(() => {
    document.title = on ? "● Yeni bildiriş" : base;
    on = !on;
    if (++n > 9) { clearInterval(flashTimer); document.title = base; }
  }, 700);
}

// Müddəti bitən elanlar avtomatik "bitib" görünsün
setInterval(() => { if (announcements.length) renderAnnouncements(); }, 60000);

init();
