/* ==========================================================
   AquaGuard AI - istifadəçi tərəfi
   Sensor datası: sensors.js (statik /data/sensors.json, serversiz)
   Foto-bildiriş və elanlar: backend (/api/...)
   ========================================================== */

const API_BASE = "";                       // eyni domen (Vercel və lokal server)
const REFRESH_MS = 15000;                  // ekranın yenilənmə intervalı

const RISK_LABEL = { low: "Normal", medium: "Diqqət", high: "Təcili" };
const ISSUE_LABEL = SensorData.ISSUE_LABEL;
const REPORT_TYPE = {
  leak: "Su sızması",
  burst: "Boru partlayışı",
  flood: "Daşqın",
  other: "Digər problem",
};

/* ----------------------------------------------------------
   2. API ÇAĞIRIŞI
   ---------------------------------------------------------- */
async function api(path, options) {
  const res = await fetch(API_BASE + path, options);
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).detail || ""; } catch {}
    throw new Error(`Server xətası ${res.status}${detail ? ": " + detail : ""}`);
  }
  return res.json();
}

/* ----------------------------------------------------------
   3. KÖMƏKÇİ FUNKSİYALAR
   ---------------------------------------------------------- */
const $ = (id) => document.getElementById(id);

function esc(text) {
  const d = document.createElement("div");
  d.textContent = String(text ?? "");
  return d.innerHTML;
}

function toHour(p) {
  if (typeof p.hour === "number") return p.hour;
  const d = new Date(p.time);
  return d.getHours() + d.getMinutes() / 60;
}

/* ----------------------------------------------------------
   4. XƏRİTƏ
   ---------------------------------------------------------- */
const map = L.map("map", { zoomControl: true }).setView([40.395, 49.85], 12);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "© OpenStreetMap",
}).addTo(map);

const markers = {};   // id -> L.marker
let sensors = [];
let selectedId = null;

function pinIcon(risk, selected) {
  return L.divIcon({
    className: "pin-wrap",
    html: `<span class="pin pin-${risk}${selected ? " pin-selected" : ""}"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

function drawMarkers() {
  sensors.forEach((s) => {
    const icon = pinIcon(s.risk, s.id === selectedId);
    if (markers[s.id]) {
      markers[s.id].setIcon(icon);
    } else {
      markers[s.id] = L.marker([s.lat, s.lng], { icon, title: s.name })
        .addTo(map)
        .on("click", () => selectSensor(s.id));
    }
  });
}

/* ----------------------------------------------------------
   5. YAN PANEL: xülasə + bildirişlər
   ---------------------------------------------------------- */
function renderSummary() {
  const count = (r) => sensors.filter((s) => s.risk === r).length;
  $("summary").innerHTML = `
    <div class="stat stat-high"><b>${count("high")}</b><span>Təcili</span></div>
    <div class="stat stat-medium"><b>${count("medium")}</b><span>Diqqət</span></div>
    <div class="stat stat-low"><b>${count("low")}</b><span>Normal</span></div>`;
}

function renderAlerts(alerts) {
  const list = $("alerts");
  if (!alerts.length) {
    list.innerHTML = '<li class="empty">Hazırda bildiriş yoxdur. Şəbəkə normaldır.</li>';
    return;
  }
  list.innerHTML = alerts
    .map(
      (a, i) => `
      <li>
        <button class="alert alert-${esc(a.level)}" type="button" data-index="${i}">
          <div class="alert-top"><span>${esc(a.street)}</span><span class="alert-time">${esc(a.time)}</span></div>
          <div class="alert-msg">${esc(a.message)}</div>
        </button>
      </li>`
    )
    .join("");

  list.querySelectorAll(".alert").forEach((btn) => {
    btn.addEventListener("click", () => {
      const a = alerts[Number(btn.dataset.index)];
      if (a.sensor_id) selectSensor(a.sensor_id);
    });
  });
}

/* ----------------------------------------------------------
   6. SENSOR DETALI + QRAFİKLƏR (SVG, kitabxanasız)
   ---------------------------------------------------------- */
function chartSVG(points, key, unit, color) {
  const W = 320, H = 130, pl = 34, pr = 8, pt = 8, pb = 22;
  const vals = points.map((p) => p[key]);
  const min = Math.min(...vals), max = Math.max(...vals);
  const pad = (max - min) * 0.12 || 1;
  const lo = min - pad, hi = max + pad;
  const x = (h) => pl + (h / 24) * (W - pl - pr);
  const y = (v) => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb);

  const line = points.map((p) => `${x(toHour(p)).toFixed(1)},${y(p[key]).toFixed(1)}`).join(" ");
  const xTicks = [0, 6, 12, 18, 24]
    .map((h) => `<text x="${x(h)}" y="${H - 6}" text-anchor="middle">${String(h).padStart(2, "0")}:00</text>`)
    .join("");
  const grid = [lo + pad, (lo + hi) / 2, hi - pad]
    .map((v) => `
      <line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" stroke="#d6e4e3" stroke-width="1"/>
      <text x="${pl - 5}" y="${y(v) + 3}" text-anchor="end">${v.toFixed(1)}</text>`)
    .join("");

  return `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(key)} qrafiki, ${esc(unit)}">
      ${grid}
      <polyline points="${line}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
      ${xTicks}
    </svg>`;
}

async function selectSensor(id) {
  selectedId = id;
  drawMarkers();

  const s = sensors.find((x) => x.id === id);
  if (!s) return;
  map.flyTo([s.lat, s.lng], Math.max(map.getZoom(), 13), { duration: 0.6 });

  $("detail").hidden = false;
  $("detailName").textContent = s.name;
  $("detailStatus").textContent = `${s.district} · ${RISK_LABEL[s.risk]}: ${ISSUE_LABEL[s.issue]}`;
  $("readings").innerHTML = `
    <div class="reading"><b>${s.pressure.toFixed(1)}</b> bar<span>Təzyiq</span></div>
    <div class="reading"><b>${s.flow.toFixed(1)}</b> L/s<span>Axın sürəti</span></div>
    <div class="reading"><b>${s.drain}</b> %<span>Drenaj doluluğu</span></div>`;
  $("chartPressure").innerHTML = "";
  $("chartFlow").innerHTML = "";
  $("chartDrain").innerHTML = "";
  $("detail").scrollIntoView({ behavior: "smooth", block: "nearest" });

  let history = [];
  try {
    history = await SensorData.history(id);
  } catch (err) {
    history = [];
  }
  if (selectedId !== id) return;  // arada başqa sensor seçilibsə
  if (history.length < 2) {
    $("chartPressure").textContent = "Gün yeni başlayıb, qrafik üçün hələ kifayət qədər ölçmə yoxdur.";
    return;
  }
  $("chartPressure").innerHTML = chartSVG(history, "pressure", "bar", "#1D6E8C");
  $("chartFlow").innerHTML = chartSVG(history, "flow", "L/s", "#C8283F");
  $("chartDrain").innerHTML = chartSVG(history, "drain", "%", "#2A9468");
}

$("detailClose").addEventListener("click", () => {
  selectedId = null;
  $("detail").hidden = true;
  drawMarkers();
});

/* ----------------------------------------------------------
   7. VƏTƏNDAŞ FOTO-BİLDİRİŞİ
   ---------------------------------------------------------- */
const dialog = $("reportDialog");
const photo = $("photo");

function resetReport() {
  $("reportForm").reset();
  $("preview").hidden = true;
  $("reportResult").hidden = true;
  $("fileLabel").textContent = "Şəkil seçin";
}

$("reportBtn").addEventListener("click", () => { resetReport(); dialog.showModal(); });
$("reportCancel").addEventListener("click", () => dialog.close());

photo.addEventListener("change", () => {
  const file = photo.files[0];
  if (!file) return;
  $("fileLabel").textContent = file.name;
  $("preview").src = URL.createObjectURL(file);
  $("preview").hidden = false;
  $("reportResult").hidden = true;
});

// Telefon şəkilləri 5-10 MB olur, Vercel isə 4.5 MB-dan böyük sorğunu qəbul etmir.
// Ona görə göndərməzdən əvvəl şəkli kiçildib JPEG-ə çeviririk.
async function shrinkImage(file, maxSide = 1600, quality = 0.82) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", quality));
    return blob || file;
  } catch {
    return file;  // brauzer formatı aça bilmirsə (məs. HEIC), olduğu kimi göndəririk
  }
}

// İstifadəçinin yeri (icazə verməsə və ya 8 saniyəyə tapılmasa, yersiz göndəririk)
function getLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
    );
  });
}

$("reportForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = photo.files[0];
  if (!file) return;

  const send = $("reportSend");
  const box = $("reportResult");
  send.disabled = true;
  send.textContent = "Təhlil edilir…";

  try {
    const body = new FormData();
    const small = await shrinkImage(file);
    body.append("photo", small, "photo.jpg");
    const note = $("note").value.trim();
    if (note) body.append("note", note);
    if ($("useLocation").checked) {
      const pos = await getLocation();
      if (pos) {
        body.append("lat", pos.lat);
        body.append("lng", pos.lng);
      }
    }
    const r = await api("/api/report", { method: "POST", body });
    box.className = `result ${r.urgency}`;
    box.innerHTML = `
      <b>${esc(REPORT_TYPE[r.type] || REPORT_TYPE.other)}, təcililik: ${esc(RISK_LABEL[r.urgency] || r.urgency)}</b>
      ${esc(r.description)}
      ${r.saved ? `<small>Bildiriş nömrəsi: ${esc(String(r.id).slice(0, 8).toUpperCase())}</small>` : ""}`;
  } catch (err) {
    box.className = "result high";
    box.textContent = "Bildiriş göndərilmədi. Bir az sonra yenidən cəhd edin. (" + err.message + ")";
  } finally {
    box.hidden = false;
    send.disabled = false;
    send.textContent = "Bildirişi göndər";
  }
});

/* ----------------------------------------------------------
   7b. RƏSMİ ELANLAR (admindən gələn bildirişlər)
   ---------------------------------------------------------- */
const LEVEL_LABEL = { danger: "Təcili", warning: "Xəbərdarlıq", info: "Məlumat" };
const LEVEL_COLOR = { danger: "#C8283F", warning: "#D99A00", info: "#1D6E8C" };
const announceLayer = L.layerGroup().addTo(map);
const announceCircles = {};

// Bakı vaxtı ilə "13.11 23:26" formatı (brauzerin dil ayarından asılı olmadan)
function fmtBaku(iso) {
  const parts = {};
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Baku", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(iso)).forEach((p) => { parts[p.type] = p.value; });
  return `${parts.day}.${parts.month} ${parts.hour}:${parts.minute}`;
}
const fmtUntil = (iso) => (iso ? fmtBaku(iso) : "");

async function loadAnnouncements() {
  let list = [];
  try {
    list = await api("/api/announcements");
    if (!Array.isArray(list)) list = [];
  } catch {
    return;  // elanlar alınmasa, köhnələri ekranda qalsın
  }
  renderAnnouncements(list);
}

function renderAnnouncements(list) {
  $("announceWrap").hidden = list.length === 0;
  announceLayer.clearLayers();
  for (const k of Object.keys(announceCircles)) delete announceCircles[k];

  for (const a of list) {
    if (a.lat == null || a.lng == null) continue;
    const color = LEVEL_COLOR[a.level] || LEVEL_COLOR.info;
    announceCircles[a.id] = L.circle([a.lat, a.lng], {
      radius: a.radius_m || 500,
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.12,
      dashArray: a.level === "info" ? "6 6" : null,
    })
      .bindPopup(`<b>${esc(a.title)}</b><br>${esc(a.message)}`)
      .addTo(announceLayer);
  }

  $("announcements").innerHTML = list.map((a) => `
    <li>
      <button class="announce announce-${esc(a.level)}" type="button" data-id="${esc(a.id)}">
        <span class="announce-tag">${esc(LEVEL_LABEL[a.level] || a.level)}${a.area_name ? " · " + esc(a.area_name) : ""}</span>
        <b>${esc(a.title)}</b>
        <span class="announce-msg">${esc(a.message)}</span>
        ${a.ends_at ? `<span class="announce-until">${esc(fmtUntil(a.ends_at))} tarixinədək</span>` : ""}
      </button>
    </li>`).join("");

  $("announcements").querySelectorAll(".announce").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = announceCircles[btn.dataset.id];
      if (!c) return;
      map.flyToBounds(c.getBounds(), { maxZoom: 15, duration: 0.6 });
      c.openPopup();
    });
  });
}

/* ----------------------------------------------------------
   8. BAŞLANĞIC + AVTOMATİK YENİLƏMƏ
   ---------------------------------------------------------- */
async function loadSensors() {
  try {
    const snap = await SensorData.snapshot();
    sensors = snap.sensors;
    $("demoNote").hidden = true;
    $("asOf").textContent = `Vəziyyət: bu gün ${snap.time} (Bakı vaxtı) · ${sensors.length} sensor`;
    drawMarkers();
    renderSummary();
    renderAlerts(snap.alerts);
    // Açıq sensor detalı varsa, rəqəmləri yeniləyək
    if (selectedId && !$("detail").hidden) refreshDetailNumbers();
  } catch (err) {
    console.warn("Sensor datası yüklənmədi:", err.message);
    $("demoNote").hidden = false;
    if (!sensors.length) $("alerts").innerHTML = '<li class="empty">Sensor datası yüklənmədi. Səhifəni yeniləyin.</li>';
  }
}

function refreshDetailNumbers() {
  const s = sensors.find((x) => x.id === selectedId);
  if (!s) return;
  $("detailStatus").textContent = `${s.district} · ${RISK_LABEL[s.risk]}: ${ISSUE_LABEL[s.issue]}`;
}

async function loadAll() {
  await Promise.all([loadSensors(), loadAnnouncements()]);
}

loadAll();
setInterval(loadAll, REFRESH_MS);