/* ==========================================================
   AquaGuard AI - sensor datası (istifadəçi və admin səhifələri üçün ortaq)

   Sensor datası sintetikdir və /data/sensors.json faylındadır
   (scripts/generate_sensor_data.py ilə yaradılır). Faylda bu günün hər
   10 dəqiqəsi üçün ölçmələr və AI-ın (IsolationForest) nəticəsi var.
   Burada cari Bakı vaxtına uyğun an seçilir, ona görə xəritə gün ərzində
   "canlı" dəyişir. Server tələb olunmur: fayl statik verilir.
   ========================================================== */

const SensorData = (() => {
  const RISK = { l: "low", m: "medium", h: "high" };
  const ISSUE = { n: "none", l: "leak", b: "burst", p: "lowpressure", f: "flood" };

  const ISSUE_LABEL = {
    none: "Problem yoxdur",
    leak: "Sızma ehtimalı",
    burst: "Boru partlayışı",
    lowpressure: "Aşağı təzyiq",
    flood: "Daşqın riski",
  };

  let doc = null;
  let loading = null;

  function load() {
    if (doc) return Promise.resolve(doc);
    if (!loading) {
      loading = fetch("/data/sensors.json", { cache: "no-cache" })
        .then((r) => {
          if (!r.ok) throw new Error("sensors.json: " + r.status);
          return r.json();
        })
        .then((d) => (doc = d))
        .catch((e) => {
          loading = null;  // növbəti cəhddə yenidən yükləsin
          throw e;
        });
    }
    return loading;
  }

  // Bakı vaxtı ilə gecə yarısından keçən dəqiqələr
  function bakuMinutes(date = new Date()) {
    const parts = {};
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Baku", hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
    return (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  }

  function stepIndex(date) {
    const step = doc.step_min || 10;
    const n = doc.sensors[0].p.length;
    return Math.min(n - 1, Math.floor(bakuMinutes(date) / step));
  }

  function hhmm(i) {
    const m = i * (doc.step_min || 10);
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  }

  function sensorAt(s, i) {
    const issue = ISSUE[s.issue[i]] || "none";
    return {
      id: s.id,
      name: s.name,
      district: s.district,
      lat: s.lat,
      lng: s.lng,
      pressure: s.p[i],
      flow: s.f[i],
      drain: s.d[i],
      risk: RISK[s.risk[i]] || "low",
      issue,
      confidence: s.conf[i],
      pressure_drop_pct: s.drop[i],
      alert_time: s.start[i] >= 0 ? hhmm(s.start[i]) : null,
    };
  }

  function alertMessage(x) {
    const crew = x.risk === "high" ? "Ekipaj göndərilməlidir." : "Əlavə yoxlama tövsiyə olunur.";
    switch (x.issue) {
      case "burst":
        return `Təzyiq qəfil ${x.pressure_drop_pct}% düşüb, axın kəskin artıb. Boru partlayışı ehtimalı ${x.confidence}%. Ekipaj dərhal göndərilməlidir.`;
      case "leak":
        return `Təzyiq normaldan ${x.pressure_drop_pct}% aşağıdır, axın artıb. Sızma ehtimalı ${x.confidence}%. ${crew}`;
      case "lowpressure":
        return `Təzyiq normaldan ${x.pressure_drop_pct}% aşağıdır, axın isə normaldır. Nasos və ya klapan problemi ola bilər. ${crew}`;
      case "flood":
        return `Drenaj ${x.drain}% doludur, daşqın riski ${x.confidence}%. ${x.risk === "high" ? "Təcili tədbir görülməlidir." : "Vəziyyət izlənilir."}`;
      default:
        return "";
    }
  }

  /** Cari an üçün bütün sensorlar və aktiv həyəcanlar */
  async function snapshot(date = new Date()) {
    await load();
    const i = stepIndex(date);
    const sensors = doc.sensors.map((s) => sensorAt(s, i));
    const order = { high: 0, medium: 1, low: 2 };
    const alerts = sensors
      .filter((x) => x.issue !== "none")
      .sort((a, b) => order[a.risk] - order[b.risk] || a.alert_time.localeCompare(b.alert_time))
      .map((x) => ({
        sensor_id: x.id,
        street: x.name,
        district: x.district,
        time: x.alert_time,
        level: x.risk,
        issue: x.issue,
        message: alertMessage(x),
      }));
    return { sensors, alerts, time: hhmm(i), engine: doc.engine };
  }

  /** Sensorun bu günkü ölçmələri: 00:00-dan indiyədək */
  async function history(id, date = new Date()) {
    await load();
    const s = doc.sensors.find((x) => x.id === id);
    if (!s) return [];
    const i = stepIndex(date);
    const step = doc.step_min || 10;
    const out = [];
    for (let k = 0; k <= i; k++) {
      out.push({ hour: (k * step) / 60, pressure: s.p[k], flow: s.f[k], drain: s.d[k] });
    }
    return out;
  }

  return { load, snapshot, history, ISSUE_LABEL };
})();
