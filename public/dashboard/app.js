(function () {
  "use strict";

  // Konfigurasi
  var TOKEN_KEY = "soilcloud_token";
  var LAND_KEY = "soilcloud_land";
  var LOGIN_URL = "/api/login";
  var SOIL_URL = "/api/soil";
  var LAHAN_URL = "/api/lahan";
  var REFRESH_MS = 2000;  // 2 detik
  var CHART_POINTS = 40;

  // Pembulatan disamakan dengan tampilan LCD (lihat kode ESP32):
  // N, P, K, EC memakai `(int)` -> dipotong ke bilangan bulat;
  // pH, kelembapan, suhu memakai `%.1f` -> satu desimal.
  function truncValue(value) {
    var number = Number(value);
    if (!Number.isFinite(number)) return "--";
    return String(Math.trunc(number));
  }

  function oneDecimalValue(value) {
    var number = Number(value);
    if (!Number.isFinite(number)) return "--";
    return String(Math.round(number * 10) / 10);
  }

  var CARD_PARAMS = [
    { key: "nitrogen", format: truncValue },
    { key: "phosphorus", format: truncValue },
    { key: "potassium", format: truncValue },
    { key: "ph", format: oneDecimalValue },
    { key: "temperature", format: oneDecimalValue },
    { key: "moisture", format: oneDecimalValue },
    { key: "ec", format: truncValue }
  ];

  var SERIES = [
    { field: "nitrogen", label: "Nitrogen (N)", color: "#2F7D4A" },
    { field: "phosphorus", label: "Phosphorus (P)", color: "#C77D0A" },
    { field: "potassium", label: "Potassium (K)", color: "#2A6F97" }
  ];

  // Petani: nilai sensor terbaru, urutan sesuai tampilan panel.
  var LATEST_PARAMS = [
    { key: "nitrogen", format: truncValue },
    { key: "phosphorus", format: truncValue },
    { key: "potassium", format: truncValue },
    { key: "ph", format: oneDecimalValue },
    { key: "ec", format: truncValue },
    { key: "moisture", format: oneDecimalValue },
    { key: "temperature", format: oneDecimalValue }
  ];

  var GRID_COLOR = "#E3E9E5";
  var TICK_COLOR = "#5E6B63";

  var els = {
    // login
    loginOverlay: document.getElementById("loginOverlay"),
    loginForm: document.getElementById("loginForm"),
    loginBtn: document.getElementById("loginBtn"),
    loginError: document.getElementById("loginError"),
    loginUsername: document.getElementById("loginUsername"),
    loginPassword: document.getElementById("loginPassword"),
    // dashboard
    dashboard: document.getElementById("dashboard"),
    logoutBtn: document.getElementById("logoutBtn"),
    lastUpdate: document.getElementById("lastUpdate"),
    retryBtn: document.getElementById("retryBtn"),
    errorAlert: document.getElementById("errorAlert"),
    sensorCards: document.getElementById("sensorCards"),
    chartNote: document.getElementById("chartNote"),
    historyBody: document.getElementById("historyBody"),
    historyNote: document.getElementById("historyNote"),
    fertilityBox: document.getElementById("fertilityBox"),
    fertilityValue: document.getElementById("fertilityValue"),
    recText: document.getElementById("recText"),
    canvas: document.getElementById("nutrientChart"),
    historyLimit: document.getElementById("historyLimit"),
    landSelect: document.getElementById("landSelect"),
    landPickerLabel: document.getElementById("landPickerLabel"),
    landBanner: document.getElementById("landBanner"),
    landLoading: document.getElementById("landLoading"),
    latestPanel: document.getElementById("latestPanel"),
    latestNote: document.getElementById("latestNote")
  };

  var chart = null;
  var hasRendered = false;
  var isFetching = false;
  var pendingLoad = null;
  var landLoadSeq = 0;
  var prevValues = {};
  var pollTimer = null;

  // Role diambil dari JWT untuk menyusun tampilan. Server tetap yang
  // menentukan data apa yang boleh dikirim, jadi ini bukan pembatas keamanan.
  var state = {
    role: "petani",
    lands: [],
    activeLand: null,
    landId: null
  };

  function isPetani() { return state.role !== "penyuluh"; }

  // ===== AUTH =====
  function getToken() { return localStorage.getItem(TOKEN_KEY); }
  function setToken(t) { localStorage.setItem(TOKEN_KEY, t); }
  function clearToken() { localStorage.removeItem(TOKEN_KEY); }

  function decodeJwt(token) {
    try {
      var payload = token.split(".")[1];
      if (!payload) return null;
      var base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
      var json = decodeURIComponent(
        Array.prototype.map
          .call(atob(base64), function (char) {
            return "%" + ("00" + char.charCodeAt(0).toString(16)).slice(-2);
          })
          .join("")
      );
      return JSON.parse(json);
    } catch (error) {
      return null;
    }
  }

  function showLogin() {
    stopPolling();
    els.dashboard.hidden = true;
    els.loginOverlay.hidden = false;
    els.loginError.hidden = true;
    els.loginUsername.focus();
  }

  function showDashboard() {
    els.loginOverlay.hidden = true;
    els.dashboard.hidden = false;
    // Ukuran layout baru valid setelah unhide — hitung ulang header & tab aktif.
    syncHeaderHeight();
    updateActive();
  }

  function handleLogout() {
    clearToken();
    stopPolling();
    state.role = "petani";
    state.lands = [];
    state.activeLand = null;
    state.landId = null;
    hasRendered = false;
    prevValues = {};
    destroyChart();
    delete document.body.dataset.role;
    els.landSelect.innerHTML = "";
    els.landSelect.disabled = false;
    els.landBanner.hidden = true;
    showLogin();
  }

  function showLoginError(message) {
    els.loginError.textContent = message;
    els.loginError.hidden = false;
  }

  function handleLogin(event) {
    event.preventDefault();
    var username = els.loginUsername.value.trim();
    var password = els.loginPassword.value;

    if (!username || !password) {
      showLoginError("Username dan password wajib diisi.");
      return;
    }

    els.loginBtn.disabled = true;
    els.loginBtn.textContent = "Memproses...";

    fetch(LOGIN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ username: username, password: password })
    })
      .then(function (res) {
        return readJson(res, function (payload, status) {
          return (payload && payload.message) || "Login gagal (HTTP " + status + ")";
        });
      })
      .then(function (payload) {
        if (!payload || payload.success !== true || !payload.token) {
          throw new Error(payload && payload.message ? payload.message : "Respons login tidak dikenal");
        }
        return payload;
      })
      .then(function (payload) {
        setToken(payload.token);
        initSession();
      })
      .catch(function (error) {
        showLoginError(error.message || "Login gagal. Coba lagi.");
      })
      .finally(function () {
        els.loginBtn.disabled = false;
        els.loginBtn.textContent = "Masuk";
        els.loginPassword.value = "";
      });
  }

  // ===== LAHAN =====
  function renderLandOptions() {
    var select = els.landSelect;
    select.innerHTML = "";

    if (!state.lands.length) {
      var kosong = document.createElement("option");
      kosong.value = "";
      kosong.textContent = "Belum ada lahan";
      select.appendChild(kosong);
      select.disabled = true;
      return;
    }

    select.disabled = false;

    // Petani tanpa lahan aktif: dropdown harus mulai dari "Pilih lahan",
    // bukan diam-diam menampilkan Lahan A tanpa memicu event change.
    var butuhPlaceholder = isPetani() && !state.landId;
    if (butuhPlaceholder) {
      var pilih = document.createElement("option");
      pilih.value = "";
      pilih.textContent = "Pilih lahan";
      select.appendChild(pilih);
    }

    state.lands.forEach(function (lahan) {
      var option = document.createElement("option");
      option.value = String(lahan.id);
      option.textContent = lahan.nama;
      select.appendChild(option);
    });

    if (state.landId) {
      select.value = String(state.landId);
    } else if (butuhPlaceholder) {
      select.value = "";
    }
  }

  function updateLandBanner() {
    var banner = els.landBanner;
    if (!banner) return;

    var active = state.activeLand;
    if (isPetani()) {
      banner.textContent = active
        ? "Data pengukuran baru akan tercatat di " + active.nama + "."
        : "Pilih lahan dulu. Data dari alat belum bisa disimpan sebelum ada lahan aktif.";
      banner.dataset.tone = active ? "info" : "warn";
    } else {
      banner.textContent = active
        ? "Alat sedang mengirim data ke " + active.nama + ". Pilihan di atas hanya mengubah data yang ditampilkan."
        : "Belum ada lahan aktif. Petani perlu memilih lahan sebelum alat mengirim data.";
      banner.dataset.tone = active ? "info" : "warn";
    }
    banner.hidden = false;
  }

  // Penyuluh memuat data setelah ganti lahan, jadi indikator lahan ditutup di sini.
  function setLandLoading(active) {
    if (!els.landLoading) return;
    els.landLoading.hidden = !active;
  }

  // Penyuluh: pilihan lahan hanya mengubah data yang ditampilkan.
  // Petani: pilihan lahan menentukan tujuan penyimpanan data alat.
  function handleLandChange() {
    var id = Number(els.landSelect.value);
    if (!Number.isInteger(id) || id < 1) return;

    // Nomor urut ganti lahan: penutup indikator dari perubahan lama tidak boleh
    // mematikan indikator milik perubahan yang lebih baru.
    var seq = ++landLoadSeq;

    if (!isPetani()) {
      state.landId = id;
      localStorage.setItem(LAND_KEY, String(id));
      resetView();
      setLandLoading(true);
      els.landSelect.disabled = true;
      // Indikator ditutup hanya setelah data lahan baru benar-benar tampil.
      loadData().finally(function () {
        if (seq !== landLoadSeq) return;
        setLandLoading(false);
        els.landSelect.disabled = state.lands.length === 0;
      });
      return;
    }

    els.landSelect.disabled = true;
    setLandLoading(true);
    fetch(LAHAN_URL + "/" + id + "/aktif", {
      method: "PUT",
      headers: { Accept: "application/json", Authorization: "Bearer " + getToken() }
    })
      .then(function (response) {
        if (response.status === 401) {
          clearToken();
          showLogin();
          throw new Error("Sesi berakhir. Silakan login kembali.");
        }
        return readJson(response, function (payload, status) {
          return (payload && payload.message) || "HTTP " + status;
        });
      })
      .then(function (payload) {
        if (!payload || payload.success !== true) {
          throw new Error(payload && payload.message ? payload.message : "Gagal memilih lahan");
        }
        state.landId = id;
        state.lands.forEach(function (lahan) { lahan.is_active = lahan.id === id; });
        state.activeLand = { id: id, nama: payload.data && payload.data.nama ? payload.data.nama : "" };
        renderLandOptions();
        updateLandBanner();
        resetView();
        // Spinner baru ditutup setelah data lahan baru tampil (lihat .finally).
        return loadData();
      })
      .catch(function (error) {
        console.error("Gagal memilih lahan:", error);
        setError(true);
        if (state.activeLand) {
          els.landSelect.value = String(state.activeLand.id);
        } else if (isPetani()) {
          els.landSelect.value = "";
        }
      })
      .finally(function () {
        if (seq !== landLoadSeq) return;
        setLandLoading(false);
        els.landSelect.disabled = state.lands.length === 0;
      });
  }

  function loadLands() {
    return fetch(LAHAN_URL, {
      headers: { Accept: "application/json", Authorization: "Bearer " + getToken() }
    })
      .then(function (response) {
        if (response.status === 401) {
          clearToken();
          showLogin();
          throw new Error("Sesi berakhir. Silakan login kembali.");
        }
        return readJson(response, function (payload, status) {
          return "HTTP " + status;
        });
      })
      .then(function (payload) {
        if (!payload || payload.success !== true || !Array.isArray(payload.data)) {
          throw new Error("Format data lahan tidak dikenal");
        }

        state.lands = payload.data;
        var active = null;
        payload.data.forEach(function (lahan) {
          if (lahan.is_active === true) active = lahan;
        });
        state.activeLand = active;

        if (isPetani()) {
          // Petani selalu mengikuti lahan aktif di server.
          state.landId = active ? active.id : null;
        } else {
          var saved = Number(localStorage.getItem(LAND_KEY));
          var savedAda = payload.data.some(function (lahan) { return lahan.id === saved; });
          state.landId = savedAda ? saved : (active ? active.id : (payload.data[0] ? payload.data[0].id : null));
        }

        renderLandOptions();
        updateLandBanner();
      });
  }

  // ===== UTIL =====
  function parseTimestamp(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") return new Date(value < 1e12 ? value * 1000 : value);
    var date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }

  // Jam memakai pemisah ":" — locale id-ID memakai "." untuk waktu.
  function pad2(n) { return String(n).padStart(2, "0"); }

  function formatClock(date) {
    if (!date) return "-";
    return pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds());
  }

  function formatDateTime(date) {
    if (!date) return "-";
    return date.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" }) + ", " + formatClock(date);
  }

  function formatStamp(date) {
    if (!date) return "-";
    return date.toLocaleDateString("id-ID", { day: "2-digit", month: "short" }) + " " + formatClock(date);
  }

  function levelFromClassification(value) {
    var text = String(value || "").toLowerCase();
    if (text.indexOf("tinggi") !== -1 || text.indexOf("high") !== -1) return "high";
    if (text.indexOf("rendah") !== -1 || text.indexOf("low") !== -1) return "low";
    if (text.indexOf("sedang") !== -1 || text.indexOf("medium") !== -1) return "mid";
    return "idle";
  }

  // ===== RENDER =====
  function setError(visible) { els.errorAlert.hidden = !visible; }

  // Tampilkan/sembunyikan satu note ("Memuat...", "Gagal...", empty-state).
  function setNote(noteEl, message) {
    noteEl.hidden = !message;
    noteEl.textContent = message || "";
  }

  // Header tingginya dinamis; bar tab sticky menempel pakai --header-h.
  function syncHeaderHeight() {
    var topbar = document.querySelector(".topbar");
    if (topbar) {
      document.documentElement.style.setProperty("--header-h", topbar.offsetHeight + "px");
    }
  }

  // Scroll-spy: tab nav mengikuti bagian yang sedang terlihat.
  // Zona utama: ringkasan, monitoring (section split), riwayat.
  // - Desktop (panel berdampingan): dalam zona monitoring, tab aktif = klik terakhir
  //   (Monitoring/Rekomendasi), kembali ke default saat pindah zona.
  // - Mobile (panel menumpuk): tab mengikuti panel yang sedang terlihat.
  var spyIds = ["ringkasan", "monitoring", "riwayat"];

  // Petani hanya punya ringkasan (klasifikasi) dan rekomendasi.
  function applyRoleLayout() {
    var petani = isPetani();
    spyIds = petani ? ["ringkasan", "rekomendasi"] : ["ringkasan", "monitoring", "riwayat"];

    var monitoringLink = document.querySelector('.tabs a[href="#monitoring"]');
    var riwayatLink = document.querySelector('.tabs a[href="#riwayat"]');
    if (monitoringLink) monitoringLink.hidden = petani;
    if (riwayatLink) riwayatLink.hidden = petani;

    if (els.landPickerLabel) {
      els.landPickerLabel.textContent = petani ? "Lahan pengukuran" : "Lihat lahan";
    }

    if (els.latestPanel) els.latestPanel.hidden = !petani;

    // Petani tidak melihat grafik, jadi label section mengikuti panel rekomendasi.
    var split = document.getElementById("monitoring");
    if (split) split.setAttribute("aria-labelledby", petani ? "recTitle" : "chartTitle");

    var ringkasanSub = document.getElementById("ringkasanSub");
    if (ringkasanSub) {
      ringkasanSub.textContent = petani
        ? "Hasil pengukuran terbaru lahan Anda."
        : "Nilai terbaru dari perangkat sensor.";
    }
  }
  var navLinks = {};
  var preferredTab = null; // pilihan klik user di dalam zona monitoring
  var lastZone = null;

  function setActiveTab(id) {
    Object.keys(navLinks).forEach(function (key) {
      var active = key === id;
      navLinks[key].classList.toggle("is-active", active);
      if (active) {
        navLinks[key].setAttribute("aria-current", "true");
      } else {
        navLinks[key].removeAttribute("aria-current");
      }
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll(".tabs a"), function (link) {
    var id = link.getAttribute("href").slice(1);
    navLinks[id] = link;
    link.addEventListener("click", function (event) {
      // Scroll manual — URL tidak berubah jadi "#bagian".
      event.preventDefault();
      var section = document.getElementById(id);
      if (section) {
        section.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      if (id === "monitoring" || id === "rekomendasi") {
        preferredTab = id;
        setActiveTab(id);
      }
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      }
    });
  });

  function updateActive() {
    var topbar = document.querySelector(".topbar");
    var nav = document.querySelector(".tabs");
    var offset = (topbar ? topbar.offsetHeight : 0) + (nav ? nav.offsetHeight : 0) + 16;
    var atBottom =
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;

    var zone = spyIds[0];
    if (atBottom) {
      zone = spyIds[spyIds.length - 1];
    } else {
      spyIds.forEach(function (id) {
        var section = document.getElementById(id);
        if (section && section.getBoundingClientRect().top <= offset) {
          zone = id;
        }
      });
    }

    // Keluar dari zona monitoring → reset preferensi klik.
    if (zone !== lastZone) {
      if (lastZone === "monitoring" && zone !== "monitoring") {
        preferredTab = null;
      }
      lastZone = zone;
    }

    var activeId = zone;
    if (zone === "monitoring") {
      var chart = document.querySelector(".chart-panel");
      var rec = document.getElementById("rekomendasi");
      if (chart && rec) {
        var chartRect = chart.getBoundingClientRect();
        var recRect = rec.getBoundingClientRect();
        var stacked = recRect.top >= chartRect.bottom - 4; // mobile: panel menumpuk
        if (stacked) {
          activeId = recRect.top <= offset ? "rekomendasi" : "monitoring";
        } else if (preferredTab) {
          activeId = preferredTab;
        }
      } else if (preferredTab) {
        activeId = preferredTab;
      }
    }

    setActiveTab(activeId);
  }

  function setLoading(active) {
    els.sensorCards.classList.toggle("is-loading", active && !hasRendered);

    if (active && !hasRendered) {
      setChartNote("Memuat data...");
      setNote(els.historyNote, "Memuat data...");
    }
  }

  function setChartNote(message) {
    if (message) { els.chartNote.textContent = message; els.chartNote.hidden = false; }
    else { els.chartNote.hidden = true; }
  }

  function setCardValue(key, text) {
    var valueEl = document.getElementById("val-" + key);
    if (!valueEl) return;
    var previous = prevValues[key];
    valueEl.textContent = text;
    if (previous !== undefined && previous !== text && text !== "--") {
      valueEl.classList.remove("flash");
      void valueEl.offsetWidth;
      valueEl.classList.add("flash");
    }
    prevValues[key] = text;
  }

  function renderLastUpdate(latest) {
    var last = els.lastUpdate;
    if (!latest) {
      last.textContent = "-";
      return;
    }
    last.textContent = formatDateTime(parseTimestamp(latest.timestamp));
  }

  // Satu kartu sensor: nilai + meta ("Diperbarui ...") dari data terbaru.
  function updateCard(key, format, latest) {
    setCardValue(key, latest ? format(latest[key]) : "--");
    var metaEl = document.getElementById("meta-" + key);
    if (!metaEl) return;
    metaEl.textContent = latest
      ? "Diperbarui " + formatClock(parseTimestamp(latest.timestamp))
      : "Belum ada data pengukuran.";
  }

  // Kartu tingkat kesuburan: level berwarna mengikuti classification.
  function updateFertilityCard(latest) {
    var classification = latest ? latest.classification || "Tidak diketahui" : null;
    setCardValue("fertility", classification || "--");
    var valueEl = document.getElementById("val-fertility");
    if (valueEl) valueEl.dataset.level = classification ? levelFromClassification(classification) : "idle";
    var metaEl = document.getElementById("meta-fertility");
    if (!metaEl) return;
    if (!latest) {
      metaEl.textContent = "Belum ada data pengukuran.";
    } else if (latest.timestamp) {
      metaEl.textContent = "Diperbarui " + formatClock(parseTimestamp(latest.timestamp));
    } else {
      metaEl.textContent = "Hasil pengukuran terbaru.";
    }
  }

  function renderCards(latest) {
    CARD_PARAMS.forEach(function (param) {
      updateCard(param.key, param.format, latest);
    });
    updateFertilityCard(latest);
  }

  // Panel petani: hanya nilai terbaru, tanpa timestamp/grafik/riwayat.
  function renderLatestParams(latest) {
    LATEST_PARAMS.forEach(function (param) {
      var valueEl = document.getElementById("latest-" + param.key);
      if (valueEl) valueEl.textContent = latest ? param.format(latest[param.key]) : "--";
    });
    if (els.latestNote) els.latestNote.hidden = !!latest;
  }

  function renderFertility(latest) {
    if (!els.fertilityBox || !els.fertilityValue || !els.recText) return;
    if (!latest) {
      els.fertilityBox.dataset.level = "idle";
      els.fertilityValue.textContent = "--";
      els.recText.textContent = "Menunggu data pengukuran.";
      return;
    }
    var classification = latest.classification || "Tidak diketahui";
    els.fertilityBox.dataset.level = levelFromClassification(classification);
    els.fertilityValue.textContent = classification;
    els.recText.textContent = latest.recommendation ? String(latest.recommendation) : "Belum ada rekomendasi dari perangkat.";
  }

  function renderChart(rows) {
    var points = rows.slice().reverse().slice(-CHART_POINTS);
    if (!points.length) { destroyChart(); setChartNote("Belum ada data pengukuran."); return; }
    if (typeof window.Chart === "undefined") { setChartNote("Grafik tidak dapat dimuat. Chart.js tidak tersedia."); return; }
    setChartNote(null);

    var labels = points.map(function (row) { return formatClock(parseTimestamp(row.timestamp)); });
    var datasets = SERIES.map(function (series) {
      return {
        label: series.label,
        data: points.map(function (row) { var n = Number(row[series.field]); return isFinite(n) ? n : null; }),
        borderColor: series.color,
        backgroundColor: series.color,
        borderWidth: 2,
        pointRadius: 2,
        pointHoverRadius: 5,
        tension: 0.3,
        spanGaps: true
      };
    });

    if (chart) { chart.data.labels = labels; chart.data.datasets = datasets; chart.update(); return; }

    chart = new window.Chart(els.canvas.getContext("2d"), {
      type: "line",
      data: { labels: labels, datasets: datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom", labels: { color: TICK_COLOR, usePointStyle: true, pointStyle: "line", boxHeight: 2 } },
          tooltip: { mode: "index", intersect: false }
        },
        scales: {
          x: { title: { display: true, text: "Waktu", color: TICK_COLOR }, grid: { color: GRID_COLOR }, ticks: { color: TICK_COLOR, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } },
          y: { title: { display: true, text: "Nilai", color: TICK_COLOR }, grid: { color: GRID_COLOR }, ticks: { color: TICK_COLOR }, beginAtZero: true }
        }
      }
    });
  }

  function destroyChart() { if (chart) { chart.destroy(); chart = null; } }

  // Kolom "Sumber Data": nilai dari API; data lama tanpa field ini dianggap online.
  function sourceCell(value) {
    var source = value === "sync" ? "sync" : "online";
    var td = document.createElement("td");
    var badge = document.createElement("span");
    badge.className = "badge-source";
    badge.dataset.source = source;
    badge.textContent = source === "sync" ? "SYNC" : "ONLINE";
    td.appendChild(badge);
    return td;
  }

  function renderHistory(rows) {
    var body = els.historyBody;
    var note = els.historyNote;
    body.innerHTML = "";
    if (!rows.length) {
      setNote(note, "Belum terdapat riwayat pengukuran.");
      return;
    }
    note.hidden = true;
    var fragment = document.createDocumentFragment();
    rows.forEach(function (row) {
      var tr = document.createElement("tr");
      tr.appendChild(sourceCell(row.data_source));
      [
        { text: formatStamp(parseTimestamp(row.timestamp)) },
        { text: truncValue(row.nitrogen) },
        { text: truncValue(row.phosphorus) },
        { text: truncValue(row.potassium) },
        { text: oneDecimalValue(row.ph) },
        { text: oneDecimalValue(row.moisture) },
        { text: oneDecimalValue(row.temperature) + " \u00B0C" },
        { text: truncValue(row.ec) + " \u00B5S/cm" }
      ].forEach(function (cell) {
        var td = document.createElement("td");
        td.textContent = cell.text;
        tr.appendChild(td);
      });
      var classification = row.classification || "-";
      var levelTd = document.createElement("td");
      levelTd.textContent = classification;
      levelTd.dataset.level = levelFromClassification(classification);
      tr.appendChild(levelTd);
      fragment.appendChild(tr);
    });
    body.appendChild(fragment);
  }

  function render(rows) {
    var latest = rows.length ? rows[0] : null;

    if (isPetani()) {
      // Server hanya mengirim klasifikasi, rekomendasi, dan nilai sensor terbaru.
      updateFertilityCard(latest);
      renderFertility(latest);
      renderLatestParams(latest);
    } else {
      renderLastUpdate(latest);
      renderCards(latest);
      renderFertility(latest);
      renderChart(rows);
      renderHistory(rows);
    }

    hasRendered = true;
  }

  // ===== DATA FETCH =====
  // Baca body JSON; bila respons gagal, lempar Error dengan pesan yang
  // diputuskan `onNotOk(payload, status)` — boleh memakai pesan dari server.
  function readJson(response, onNotOk) {
    return response.json().then(function (payload) {
      if (!response.ok) throw new Error(onNotOk(payload, response.status));
      return payload;
    });
  }

  function loadData() {
    var token = getToken();
    if (!token) { showLogin(); return Promise.resolve(); }

    // Petani: data lahan aktif. Penyuluh: lahan yang dipilih di dropdown.
    if (isPetani() && !state.activeLand) {
      render([]);
      setError(false);
      return Promise.resolve();
    }
    if (!isPetani() && !state.landId) {
      setLandLoading(false);
      els.landSelect.disabled = state.lands.length === 0;
      return Promise.resolve();
    }
    // Masih ada permintaan berjalan (mis. polling): tunggu dulu, lalu muat ulang.
    if (isFetching) return pendingLoad.then(function () { return loadData(); });

    isFetching = true;
    setLoading(true);

    var limit = els.historyLimit ? els.historyLimit.value : "10";
    var url = isPetani()
      ? SOIL_URL
      : SOIL_URL + "?land_id=" + encodeURIComponent(state.landId) + "&limit=" + encodeURIComponent(limit);

    pendingLoad = fetch(url, {
      headers: { Accept: "application/json", Authorization: "Bearer " + token }
    })
      .then(function (response) {
        if (response.status === 401) {
          clearToken();
          showLogin();
          throw new Error("Sesi berakhir. Silakan login kembali.");
        }
        return readJson(response, function (payload, status) {
          return "HTTP " + status;
        });
      })
      .then(function (payload) {
        if (!payload || payload.success !== true || !Array.isArray(payload.data)) {
          throw new Error("Format data tidak dikenal");
        }
        render(payload.data);
        setError(false);
      })
      .catch(function (error) {
        console.error("Gagal memuat data:", error);
        setError(true);
        if (!hasRendered) {
          setChartNote("Gagal memuat data.");
          setNote(els.historyNote, "Gagal memuat data.");
        }
      })
      .finally(function () {
        isFetching = false;
        setLoading(false);
      });

    // Pengganti ganti lahan menutup indikatornya sendiri setelah promise ini
    // selesai, sehingga spinner hilang bersamaan dengan data baru tampil.
    return pendingLoad;
  }

  function resetView() {
    hasRendered = false;
    prevValues = {};
    destroyChart();
    setError(false);
    setChartNote("Memuat data...");
    setNote(els.historyNote, "Memuat data...");
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(loadData, REFRESH_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  // Sesi: baca role dari JWT, siapkan tampilan, muat lahan, lalu mulai polling.
  function initSession() {
    var token = getToken();
    var claims = token ? decodeJwt(token) : null;

    if (!claims || (claims.role !== "petani" && claims.role !== "penyuluh")) {
      clearToken();
      showLogin();
      return;
    }

    state.role = claims.role;
    document.body.dataset.role = state.role;
    applyRoleLayout();
    showDashboard();

    loadLands()
      .then(function () {
        if (isPetani() && !state.activeLand) {
          resetView();
          render([]);
        } else {
          loadData();
        }
        startPolling();
      })
      .catch(function (error) {
        console.error("Gagal memuat lahan:", error);
        setError(true);
      });
  }

  // ===== INIT =====
  els.loginForm.addEventListener("submit", handleLogin);
  els.logoutBtn.addEventListener("click", handleLogout);
  els.retryBtn.addEventListener("click", loadData);
  els.historyLimit.addEventListener("change", loadData);
  els.landSelect.addEventListener("change", handleLandChange);

  window.addEventListener("scroll", updateActive, { passive: true });

  window.addEventListener("resize", function () {
    syncHeaderHeight();
    updateActive();
  });

  if (getToken()) {
    initSession();
  } else {
    showLogin();
    syncHeaderHeight();
  }

  // Bersihkan hash sisa dari URL lama (tanpa mengubah posisi scroll).
  if (window.location.hash && window.history && window.history.replaceState) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
})();
