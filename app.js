/* 스마트시티 통합 앱 프로토타입 (바닐라 JS, 빌드 불필요) */
(() => {
  const D = window.CITY_DATA;
  const LOAD = Date.now();
  const $ = (s) => document.querySelector(s);
  const view = $("#view");

  // ---------- 저장소 ----------
  const KEY = "smartcity.v1";
  const S = Object.assign(
    { myCoupons: [], favStops: ["BS101"], eventFav: [], reservations: [], reports: [], partnerStores: [], partnerCoupons: [], autoJump: true, sound: true, busLive: { key: "", where: "gps" },
      money: window.CITY_DATA.money.start, txs: [], bookings: [], watches: [], freed: [] },
    (() => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } })()
  );
  // 저장소가 막힌 환경(일부 브라우저·임베드)에서도 화면은 그대로 동작
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {} updateWallet(); };

  // 화면 상태 (저장 안 함)
  const UI = { tab: "home", benefitSeg: "coupon", couponCat: "전체", freeFilter: "전체", parkFilter: "전체", foodCat: "전체", openOnly: false, civilSeg: "info", query: "",
    shelterType: "전체", facDate: {}, safeWalk: null };
  const alarms = {}; // "BS101|101" -> { fired }

  // ---------- 유틸 ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dist = (o) => Math.round(Math.hypot(o.x - D.user.x, o.y - D.user.y));
  const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + "km" : m + "m");
  const walk = (m) => Math.max(1, Math.round(m / 67)) + "분";
  const byDist = (a, b) => dist(a) - dist(b);
  const today = () => new Date().toLocaleDateString("sv-SE");
  const nowHM = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const hm = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove("show"), 2200);
  }
  function openSheet(html) {
    $("#sheet").innerHTML = `<div class="grab"></div>${html}`;
    $("#sheetBg").classList.add("show");
  }
  function closeSheet() { $("#sheetBg").classList.remove("show"); }
  $("#sheetBg").addEventListener("click", (e) => { if (e.target.id === "sheetBg") closeSheet(); });

  // ---------- 데이터 계산 ----------
  const allStores = () => [...D.stores, ...S.partnerStores];
  // 실시간으로 생겨나는 데이터 (타임쿠폰, 타임세일, 주차 자리 증가, 줄서기 대기)
  const live = { coupons: [], events: [], parkBoost: {}, waits: [] };
  const alive = (x) => !x.expires || x.expires > Date.now();
  const allCoupons = () => [...live.coupons.filter(alive), ...S.partnerCoupons, ...D.coupons];
  const couponById = (id) => [...live.coupons, ...S.partnerCoupons, ...D.coupons].find((c) => c.id === id);
  const allEvents = () => [...live.events.filter(alive), ...D.events];
  const eventById = (id) => [...live.events, ...D.events].find((e) => e.id === id);
  const leftTime = (t) => { const s = Math.max(0, Math.round((t - Date.now()) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const storeOf = (id) => allStores().find((s) => s.id === id);
  const won = (n) => Math.round(n).toLocaleString("ko-KR") + "원";

  // ---------- 지역화폐 ----------
  // 쿠폰 문구에서 할인액 계산 (실서비스: 쿠폰에 할인 규칙을 구조화해 저장)
  function couponDiscount(c, amt) {
    if (!c || !amt) return 0;
    const pct = c.title.match(/(\d+)%/);
    if (pct) return Math.round((amt * +pct[1]) / 100);
    if (c.title.includes("반값")) return Math.round(amt / 2);
    const fixed = c.title.match(/([\d,]+)원/);
    if (fixed) return Math.min(amt, +fixed[1].replace(/,/g, ""));
    return Math.min(amt, 3000); // 1+1, 무료 제공 등은 혜택가 3,000원으로 환산
  }
  function addTx(tx) { S.txs.unshift({ ...tx, at: Date.now() }); if (S.txs.length > 50) S.txs.pop(); }

  // ---------- 공공시설 예약 ----------
  const dayStr = (o) => new Date(Date.now() + o * 864e5).toLocaleDateString("sv-SE");
  const dayLabel = (d) => { const i = [0, 1, 2].find((o) => dayStr(o) === d); return `${["오늘", "내일", "모레"][i] ?? ""} ${d.slice(5).replace("-", ".")}`; };
  const slotKey = (fid, d, t) => `${fid}_${d}_${t}`;
  const facOf = (id) => D.facilities.find((f) => f.id === id);
  function slotState(f, d, t) {
    const k = slotKey(f.id, d, t);
    if (S.bookings.some((b) => b.key === k)) return "mine";
    if (t !== "1박" && d === dayStr(0) && hm(t) <= nowHM()) return "past";
    if (S.freed.includes(k)) return "free";
    const h = [...k].reduce((a, ch) => (a * 33 + ch.charCodeAt(0)) >>> 0, 5381);
    return h % 10 < 6 ? "full" : "free";
  }

  // 버스 도착 (초)
  // - 실시간(TAGO): 받아온 시점의 남은 시간에서 경과 시간을 빼서 계속 줄어들게 표시
  // - 예시 데이터: 로딩 시점의 first(분) 기준으로 배차간격마다 반복
  function etaSec(r) {
    if (r.live) return Math.max(0, Math.round(r.eta - (Date.now() - r.at) / 1000));
    const p = r.interval * 60;
    const el = Math.floor((Date.now() - LOAD) / 1000);
    return (((r.first * 60 - el) % p) + p) % p;
  }
  function nextSec(r) {
    if (r.live) return r.nextEta == null ? null : Math.max(0, Math.round(r.nextEta - (Date.now() - r.at) / 1000));
    return etaSec(r) + r.interval * 60;
  }
  const routeDesc = (r) => (r.live ? (r.left ? `${r.left}정거장 전` : "곧 도착") : `${r.dest} 방면`);

  // ---------- 실시간 버스 (국토교통부 TAGO) ----------
  // 인증키는 이용자가 앱에서 입력 → 이 기기(localStorage)에만 저장. 저장소(GitHub)에는 키가 없다.
  const BUS_PRESETS = {
    "대전 시청": [36.3504, 127.3845], "부산 시청": [35.1798, 129.075], "대구 시청": [35.8714, 128.6014],
    "광주 시청": [35.1601, 126.8514], "수원 시청": [37.2636, 127.0286], "세종 시청": [36.48, 127.289],
  };
  const BUS = { status: "off", msg: "", stops: [], pos: null, stopsAt: 0, updatedAt: 0, loading: false, gen: 0 };
  const liveOn = () => !!S.busLive?.key;
  const busStops = () => (BUS.stops.length && (BUS.status === "ok" || BUS.status === "loading") ? BUS.stops : D.busStops);
  const busIsLive = () => BUS.stops.length > 0 && BUS.status === "ok";

  function getPos() {
    const w = S.busLive.where;
    if (w !== "gps") return Promise.resolve(BUS_PRESETS[w] || BUS_PRESETS["대전 시청"]);
    return new Promise((res, rej) => {
      if (!navigator.geolocation) return rej(new Error("이 기기는 위치 기능을 지원하지 않아요. 테스트 지역을 골라 주세요."));
      navigator.geolocation.getCurrentPosition(
        (p) => res([p.coords.latitude, p.coords.longitude]),
        (e) => rej(new Error(e.code === 1 ? "위치 권한이 꺼져 있어요. 브라우저 설정에서 허용하거나 테스트 지역을 골라 주세요." : "현재 위치를 찾지 못했어요. 잠시 후 다시 시도해 주세요.")),
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
      );
    });
  }

  async function refreshStops(gen) {
    const [lat, lng] = await getPos();
    const list = await TagoBus.nearbyStops(S.busLive.key, lat, lng);
    if (gen !== BUS.gen) return; // 그 사이 설정이 바뀜
    const old = new Map(BUS.stops.map((s) => [s.id, s]));
    const kx = Math.cos((lat * Math.PI) / 180) * 111320;
    BUS.pos = { lat, lng };
    BUS.stopsAt = Date.now();
    BUS.stops = list.slice(0, 8).map((s) => ({
      ...s, live: true, facilities: [], nearby: [],
      x: Math.round((s.lng - lng) * kx), y: Math.round(-(s.lat - lat) * 110540),
      routes: old.get(s.id)?.routes || [], fetchedAt: old.get(s.id)?.fetchedAt || 0, error: null,
    }));
  }

  async function refreshArrivals(stops) {
    await Promise.all(stops.map(async (s) => {
      try { s.routes = await TagoBus.arrivals(S.busLive.key, s.cityCode, s.id); s.fetchedAt = Date.now(); s.error = null; }
      catch (e) {
        s.error = e.message;
        if (["20", "22", "30", "31", "network"].includes(e.code)) throw e; // 키·한도·연결 문제는 화면 전체 오류로
      }
    }));
  }

  // 자동 갱신 대상: 즐겨찾기 + 가까운 3곳 (하루 호출 한도를 아끼기 위해 최대 4곳)
  const autoTargets = () => [...new Set([...BUS.stops.filter((s) => S.favStops.includes(s.id)), ...BUS.stops.slice(0, 3)])].slice(0, 4);

  // 설정을 바꾸면 gen이 올라가고, 진행 중이던 예전 요청 결과는 버림
  async function busRefresh(forceStops) {
    if (!liveOn() || BUS.loading) return;
    const gen = BUS.gen;
    BUS.loading = true;
    if (!BUS.stops.length) { BUS.status = "loading"; rerenderBus(); }
    let status = "ok", msg = "";
    try {
      if (forceStops || !BUS.stops.length || Date.now() - BUS.stopsAt > 5 * 60e3) await refreshStops(gen);
      if (gen !== BUS.gen) return;
      if (!BUS.stops.length) { status = "empty"; msg = "주변 500m 안에 조회되는 정류장이 없어요. 서울은 TAGO에서 제공하지 않아 조회되지 않을 수 있어요."; }
      else await refreshArrivals(autoTargets());
    } catch (e) {
      status = "error"; msg = e.message || "알 수 없는 오류";
    } finally {
      if (gen === BUS.gen) BUS.loading = false;
    }
    if (gen !== BUS.gen) return;
    Object.assign(BUS, { status, msg, updatedAt: Date.now() });
    rerenderBus();
  }
  function busReset(status) {
    BUS.gen++;
    Object.assign(BUS, { status, msg: "", stops: [], pos: null, stopsAt: 0, updatedAt: 0, loading: false });
  }
  // 입력 중이 아닐 때만 화면 갱신, 열린 정류장 상세는 그 자리에서 갱신
  function rerenderBus() {
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
    if (["home", "bus"].includes(UI.tab) && !typing) render();
    if (UI.openStop && $("#sheetBg").classList.contains("show") && $("#sheet [data-stop-sheet]")) stopSheet(UI.openStop, true);
  }
  function busStale() { return liveOn() && !BUS.loading && Date.now() - BUS.updatedAt > 55e3; }
  setInterval(() => { if (!document.hidden && ["home", "bus"].includes(UI.tab) && busStale()) busRefresh(); }, 60e3);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && busStale()) busRefresh(); });

  function busStatusCard() {
    const upd = BUS.updatedAt ? new Date(BUS.updatedAt).toLocaleTimeString("ko-KR") : "";
    const where = S.busLive.where === "gps" ? "현재 위치" : esc(S.busLive.where);
    if (!liveOn()) return `<div class="card row" style="background:var(--brand-soft)"><span style="font-size:26px">🛰️</span>
      <div class="grow"><b>실시간 버스 연결하기</b><div class="muted">지금은 예시 데이터예요. 공공데이터포털 인증키를 넣으면 내 주변 실제 버스가 나와요.</div></div>
      <button class="btn sm" data-act="busSetup">연결</button></div>`;
    if (BUS.status === "loading") return `<div class="card muted">📡 ${where} 주변 정류장과 도착 정보를 불러오는 중…</div>`;
    if (BUS.status === "error" || BUS.status === "empty") return `<div class="card" style="background:var(--bad-soft)">
      <b style="color:var(--bad)">${BUS.status === "empty" ? "정류장을 찾지 못했어요" : "실시간 정보를 불러오지 못했어요"}</b><div class="muted" style="margin:4px 0 8px">${esc(BUS.msg)}</div>
      <div class="muted" style="margin-bottom:8px">아래는 예시 데이터예요.</div>
      <div class="row"><button class="btn sm grow" data-act="busRefresh">다시 시도</button><button class="btn sm ghost grow" data-act="busSetup">설정</button></div></div>`;
    return `<div class="card row" style="background:var(--ok-soft)"><span style="font-size:22px">📡</span>
      <div class="grow"><b style="color:var(--ok)">실시간 · ${where} 기준</b><div class="muted">${upd} 갱신 · 1분마다 자동 · 국토교통부 TAGO</div></div>
      <button class="icon-btn" data-act="busRefresh" aria-label="새로고침">${BUS.loading ? "⏳" : "🔄"}</button>
      <button class="icon-btn" data-act="busSetup" aria-label="설정">⚙️</button></div>`;
  }

  function busSetupSheet() {
    const cur = S.busLive;
    openSheet(`<h2>🛰️ 실시간 버스 연결</h2>
      <div class="muted">국토교통부 TAGO 버스 정보(공공데이터포털)를 사용해요. 인증키는 <b>이 기기에만 저장</b>되고, 공공데이터포털 조회에만 쓰여요.</div>
      <div class="card" style="margin-top:12px;background:#fafbfd"><b>인증키 받는 법 (무료, 5분)</b>
        <ol style="line-height:1.8;padding-left:20px;margin:6px 0 0;font-size:14px">
          <li>공공데이터포털(data.go.kr) 가입·로그인</li>
          <li><b>국토교통부_(TAGO)_버스도착정보</b>와 <b>국토교통부_(TAGO)_버스정류소정보</b> 두 개를 각각 활용신청 (자동 승인)</li>
          <li>마이페이지 → 데이터 활용 → 개인 API 인증키(Decoding)를 복사해 아래에 붙여넣기</li></ol>
        <a href="https://www.data.go.kr/tcs/dss/selectDataSetList.do?keyword=TAGO%20%EB%B2%84%EC%8A%A4" target="_blank" rel="noopener">공공데이터포털에서 TAGO 버스 찾기 ↗</a>
        <div class="muted" style="font-size:12px;margin-top:4px">발급 직후에는 키가 등록되기까지 1~2시간 걸릴 수 있어요.</div></div>
      <form id="busForm">
        <label class="field"><span>인증키</span><input name="key" value="${esc(cur.key || "")}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="공공데이터포털 인증키 붙여넣기" required /></label>
        <label class="field"><span>기준 위치</span><select name="where">
          <option value="gps" ${cur.where === "gps" ? "selected" : ""}>📍 내 현재 위치 (GPS)</option>
          ${Object.keys(BUS_PRESETS).map((k) => `<option ${cur.where === k ? "selected" : ""}>${k}</option>`).join("")}
        </select></label>
        <div class="muted" style="font-size:12px;margin:-4px 0 12px">서울은 TAGO에서 제공하지 않아요. PC에서 시험할 때는 테스트 지역을 골라 보세요.</div>
        <button class="btn block">저장하고 연결</button>
      </form>
      ${cur.key ? `<button class="btn block gray" style="margin-top:8px" data-act="busOff">연결 끊기 (키 삭제)</button>` : ""}`);
  }
  const fmtEta = (s) => (s < 60 ? "곧 도착" : `${Math.floor(s / 60)}분 ${String(s % 60).padStart(2, "0")}초`);

  // 주차 잔여면: 시간에 따라 자연스럽게 변동하는 시뮬레이션
  function parkFree(p) {
    const seed = p.id.charCodeAt(1) * 1.7;
    const t = Date.now() / 1000 / 90;
    const ratio = 0.04 + 0.42 * (1 + Math.sin(t + seed)) / 2;
    const b = live.parkBoost[p.id];
    const boost = b && b.until > Date.now() ? b.n : 0;
    return Math.min(p.total, Math.round(p.total * ratio) + boost);
  }
  function parkLevel(p) {
    const r = parkFree(p) / p.total;
    if (r < 0.1) return { label: "혼잡", cls: "red", color: "var(--bad)" };
    if (r < 0.25) return { label: "보통", cls: "orange", color: "var(--warn)" };
    return { label: "여유", cls: "green", color: "var(--ok)" };
  }

  function isOpen(r) {
    const n = nowHM(), o = hm(r.open), c = hm(r.close);
    return c > o ? n >= o && n < c : n >= o || n < c;
  }
  const evStatus = (e) => (today() < e.start ? "예정" : today() > e.end ? "종료" : "진행중");

  function couponState(id) {
    const m = S.myCoupons.find((c) => c.id === id);
    return m ? (m.used ? "used" : "have") : "none";
  }

  // ---------- 헤더/탭 ----------
  function updateWallet() {
    $("#walletCount").textContent = S.myCoupons.filter((c) => !c.used).length;
    $("#walletMoney").textContent = S.money >= 10000 ? (S.money / 10000).toFixed(1).replace(".0", "") + "만" : S.money.toLocaleString("ko-KR");
  }
  const TITLES = {
    home: ["우리동네 한 앱", `${D.user.district} · 현재 위치 기준`],
    bus: ["버스 · 정류장", "실시간 도착정보와 정류장 부대서비스"],
    benefit: ["상가 혜택 · 행사", "가맹점 쿠폰, 무상서비스, 대형매장 행사"],
    parking: ["주차장", "실시간 잔여면 · 요금 · 감면"],
    food: ["음식점", "가까운 맛집과 영업 상태"],
    safety: ["재난 · 안전", "재난 경보, 대피소 안내, 안심귀가"],
    civil: ["민원 · 시설예약", "서류 안내 · 생활불편 신고 · 공공시설 예약"],
  };
  function go(tab) {
    UI.tab = tab;
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    const [t, s] = TITLES[tab];
    $("#title").innerHTML = `${t}<small>${s}</small>`;
    render();
    view.scrollTop = 0;
    if ((tab === "bus" || tab === "home") && busStale()) busRefresh();
  }

  function render() {
    view.innerHTML = { home, bus, benefit, parking, food, safety, civil }[UI.tab]();
    tick();
  }

  const seg = (key, opts) =>
    `<div class="seg">${opts.map(([v, l]) => `<button data-act="seg" data-k="${key}" data-v="${v}" class="${UI[key] === v ? "on" : ""}">${l}</button>`).join("")}</div>`;

  // ---------- 홈 ----------
  function home() {
    const stop = [...busStops()].sort(byDist)[0];
    const next = [...stop.routes].sort((a, b) => etaSec(a) - etaSec(b))[0];
    const liveTag = busIsLive() ? `<span class="chip" style="background:rgba(255,255,255,.22);color:#fff">📡 실시간</span>` : "";
    const freePark = [...D.parking].sort(byDist).slice(0, 2);
    const ongoing = allEvents().filter((e) => evStatus(e) === "진행중");
    const openFood = D.restaurants.filter(isOpen).length;
    const hr = new Date().getHours();
    const greet = hr < 11 ? "좋은 아침이에요" : hr < 17 ? "좋은 오후예요" : "편안한 저녁 되세요";

    return `
      <div class="search">🔎<input id="q" placeholder="정류장, 매장, 주차장, 민원 검색" value="${esc(UI.query)}" autocomplete="off" /></div>
      <div id="searchResult">${UI.query ? searchResult(UI.query) : ""}</div>
      ${installCard()}
      ${live.alert && alive(live.alert) ? alertCard(true) : ""}

      <div class="hero">
        <div class="muted">${greet}, ${D.user.name}님 ${liveTag}</div>
        <h2>가장 가까운 <b>${esc(stop.name)}</b> 정류장<br/>${next ? `${esc(next.no)}번 <span data-eta="${esc(stop.id)}|${esc(next.no)}"></span>` : stop.fetchedAt ? "도착 예정 버스 없음" : "도착 정보 불러오는 중…"}</h2>
        <button class="btn sm" style="background:#fff;color:var(--brand)" data-act="stop" data-id="${stop.id}">정류장 전체 보기</button>
      </div>

      <div class="quick">
        <button data-act="tab" data-v="bus"><span class="ico">🚌</span>버스<small>정류장 ${busStops().length}곳</small></button>
        <button data-act="tab" data-v="benefit"><span class="ico">🎟️</span>쿠폰<small>${allCoupons().length}장 발행중</small></button>
        <button data-act="benefitSeg" data-v="event"><span class="ico">🛍️</span>행사<small>진행중 ${ongoing.length}건</small></button>
        <button data-act="tab" data-v="parking"><span class="ico">🅿️</span>주차<small>${D.parking.length}곳</small></button>
        <button data-act="tab" data-v="food"><span class="ico">🍽️</span>맛집<small>영업중 ${openFood}곳</small></button>
        <button data-act="tab" data-v="civil"><span class="ico">🏛️</span>민원<small>신고·발급</small></button>
        <button data-act="tab" data-v="safety"><span class="ico">🚨</span>안전<small>${live.alert && alive(live.alert) ? `<b style="color:var(--bad)">${live.alert.level}</b>` : "대피소·안심귀가"}</small></button>
        <button data-act="civilSeg" data-v="facility"><span class="ico">🏟️</span>시설예약<small>${D.facilities.length}곳</small></button>
        <button data-act="wallet"><span class="ico">💳</span>${D.money.name}<small>${won(S.money)}</small></button>
      </div>

      <div class="sec-title"><h2>내 주변 지도</h2><span class="muted">핀을 눌러 상세보기</span></div>
      ${mapSvg()}

      <div class="sec-title"><h2>지금 받을 수 있는 쿠폰</h2><button data-act="tab" data-v="benefit">전체</button></div>
      <div class="hscroll">${allCoupons().slice(0, 5).map((c) => {
        const st = storeOf(c.storeId);
        return `<div class="card"><span class="chip blue">${esc(c.cat)}</span><div style="font-weight:800;margin:6px 0 2px">${esc(c.title)}</div>
          <div class="muted">${esc(st?.name || "")} · ${fmtDist(dist(st))}</div>
          <button class="btn sm ${couponState(c.id) === "none" ? "" : "gray"}" style="margin-top:10px" data-act="getCoupon" data-id="${c.id}">${couponState(c.id) === "none" ? "쿠폰 받기" : "받음"}</button></div>`;
      }).join("")}</div>

      <div class="sec-title"><h2>대형매장 진행중 행사</h2><button data-act="benefitSeg" data-v="event">전체</button></div>
      ${ongoing.map(eventCard).join("") || `<div class="card empty">진행중인 행사가 없어요</div>`}

      <div class="sec-title"><h2>가까운 주차장</h2><button data-act="tab" data-v="parking">전체</button></div>
      ${freePark.map(parkCard).join("")}

      <div class="sec-title"><h2>시정 알림</h2><button data-act="tab" data-v="civil">민원</button></div>
      <div class="card">${D.civil.notices.map((n) => `<div class="list-item"><span class="chip">${n.tag}</span><span class="grow">${n.title}</span></div>`).join("")}</div>
    `;
  }

  // 설치 안내 카드: 이미 설치했거나, 다른 페이지 안에 들어가 있거나, 닫았으면 숨김
  const INSTALL = {
    prompt: null,
    standalone: () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
    embedded: () => { try { return window.top !== window; } catch { return true; } },
    ios: () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1),
  };
  function installCard() {
    if (S.installHidden || INSTALL.standalone() || INSTALL.embedded()) return "";
    if (!INSTALL.prompt && !INSTALL.ios()) return "";
    return `<div class="card row" style="background:var(--brand-soft)">
      <img src="icons/icon-192.png" alt="" width="48" height="48" style="border-radius:12px;flex:none" />
      <div class="grow"><b>앱으로 설치하기</b><div class="muted">홈 화면에서 바로 열고, 인터넷이 끊겨도 쓸 수 있어요</div></div>
      <button class="btn sm" data-act="install">설치</button>
      <button class="icon-btn" data-act="installHide" aria-label="닫기" style="flex:none">✕</button></div>`;
  }
  function installSheet() {
    openSheet(`<h2>📲 아이폰에 설치하기</h2><div class="muted">Safari에서 세 단계면 끝나요</div>
      <ol style="line-height:2;padding-left:20px;margin-top:12px">
        <li>화면 아래 <b>공유 버튼 ⬆️</b>을 누르세요</li>
        <li>목록을 내려 <b>"홈 화면에 추가"</b>를 누르세요</li>
        <li>오른쪽 위 <b>"추가"</b>를 누르면 완료!</li></ol>
      <div class="muted">카카오톡 등 다른 앱 안에서 열었다면, 먼저 <b>Safari로 열기</b>를 해 주세요.</div>
      <button class="btn block" style="margin-top:14px" data-act="close">알겠어요</button>`);
  }

  function mapSvg() {
    const pin = (o, color, act, label) =>
      `<g data-act="${act}" data-id="${o.id}" style="cursor:pointer"><circle cx="${o.x}" cy="${o.y}" r="17" fill="${color}" stroke="#fff" stroke-width="4"/><text x="${o.x}" y="${o.y + 6}" font-size="17" text-anchor="middle">${label}</text></g>`;
    return `<svg class="map" viewBox="-460 -200 1060 580" role="img" aria-label="주변 지도">
      <rect x="-460" y="-200" width="1060" height="580" fill="#e9eef5"/>
      <rect x="120" y="190" width="200" height="140" rx="20" fill="#d4ecd9"/>
      <text x="220" y="320" font-size="22" fill="#5b8f68" text-anchor="middle">중앙공원</text>
      <path d="M-460 0 H600 M0 -200 V380 M-460 220 H600 M280 -200 V380 M-300 -200 V380" stroke="#fff" stroke-width="26"/>
      ${D.parking.map((p) => pin(p, "#7b5cd6", "park", "P")).join("")}
      ${D.restaurants.map((r) => pin(r, "#f08a24", "rest", "🍴")).join("")}
      ${allStores().filter((s) => s.x != null).map((s) => pin(s, "#1e9e55", "store", "🎁")).join("")}
      ${busStops().map((b) => pin(b, "#1f6feb", "stop", "🚌")).join("")}
      <circle cx="0" cy="0" r="34" fill="#1f6feb" opacity=".18"><animate attributeName="r" values="20;42;20" dur="2.4s" repeatCount="indefinite"/></circle>
      <circle cx="0" cy="0" r="12" fill="#1f6feb" stroke="#fff" stroke-width="5"/>
    </svg>
    <div class="muted" style="margin:6px 4px 0">
      <span class="dot" style="background:#1f6feb"></span> 정류장 &nbsp;<span class="dot" style="background:#1e9e55"></span> 가맹상가
      &nbsp;<span class="dot" style="background:#7b5cd6"></span> 주차장 &nbsp;<span class="dot" style="background:#f08a24"></span> 음식점</div>`;
  }

  function searchResult(q) {
    const k = q.trim().toLowerCase();
    if (!k) return "";
    const hit = (s) => s.toLowerCase().includes(k);
    const items = [
      ...busStops().filter((b) => hit(b.name) || b.routes.some((r) => hit(r.no))).map((b) => ["🚌", b.name + " 정류장", "stop", b.id]),
      ...allStores().filter((s) => hit(s.name) || hit(s.cat)).map((s) => ["🎁", s.name, "store", s.id]),
      ...D.parking.filter((p) => hit(p.name)).map((p) => ["🅿️", p.name, "park", p.id]),
      ...D.restaurants.filter((r) => hit(r.name) || hit(r.cat) || hit(r.menu)).map((r) => ["🍽️", r.name, "rest", r.id]),
      ...D.events.filter((e) => hit(e.title) || hit(e.place)).map((e) => ["🛍️", e.title, "event", e.id]),
      ...D.civil.docs.filter((d) => hit(d.name)).map((d) => ["🏛️", d.name, "doc", d.name]),
      ...D.shelters.filter((s) => hit(s.name) || hit(s.type) || hit("대피소")).map((s) => ["🚨", s.name, "shelterRoute", s.id]),
      ...D.facilities.filter((f) => hit(f.name) || hit(f.cat) || hit("예약")).map((f) => ["🏟️", f.name + " 예약", "facGo", f.id]),
    ];
    return `<div class="card">${items.length ? items.map(([i, n, a, id]) => `<div class="list-item" data-act="${a}" data-id="${esc(id)}" style="cursor:pointer"><span>${i}</span><span class="grow">${esc(n)}</span><span class="muted">›</span></div>`).join("") : `<div class="empty">검색 결과가 없어요</div>`}</div>`;
  }

  // ---------- 버스 ----------
  function arrivals(stop) {
    if (stop.live && !stop.fetchedAt) return stop.error ? `<div class="muted" style="padding:8px 0">⚠️ ${esc(stop.error)}</div>`
      : `<div class="muted" style="padding:8px 0">${UI.tab === "bus" && !autoTargets().includes(stop) ? `<button class="btn sm ghost" data-act="stop" data-id="${esc(stop.id)}">도착 정보 보기</button>` : "도착 정보 불러오는 중…"}</div>`;
    if (!stop.routes.length) return `<div class="muted" style="padding:8px 0">지금 도착 예정인 버스가 없어요</div>`;
    return [...stop.routes].sort((a, b) => etaSec(a) - etaSec(b)).map((r) => {
      const key = esc(`${stop.id}|${r.no}`);
      const crowd = { 여유: "green", 보통: "orange", 혼잡: "red" }[r.crowd];
      return `<div class="arrive" data-focus="bus-${key}">
        <div class="route-no route-${r.type}">${esc(r.no)}</div>
        <div class="grow"><div style="font-weight:700">${esc(routeDesc(r))}</div>
          ${r.crowd ? `<span class="chip ${crowd}">${r.crowd}</span>` : ""}${r.lowFloor ? `<span class="chip blue">♿ 저상</span>` : ""}<span class="chip">${esc(r.typeLabel || r.type)}</span></div>
        <div class="eta"><b data-eta="${key}"></b><div class="muted" data-eta2="${key}"></div>
          <button class="btn sm ${alarms[`${stop.id}|${r.no}`] ? "" : "ghost"}" style="margin-top:4px" data-act="alarm" data-id="${key}">${alarms[`${stop.id}|${r.no}`] ? "🔔 알림중" : "🔕 알림"}</button></div>
      </div>`;
    }).join("");
  }

  function stopCard(stop) {
    const fav = S.favStops.includes(stop.id);
    return `<div class="card">
      <div class="row"><div class="grow"><div style="font-weight:800;font-size:17px">${esc(stop.name)}</div>
        <div class="muted">${stop.code ? esc(stop.code) + " · " : ""}${fmtDist(dist(stop))} · 도보 ${walk(dist(stop))}</div></div>
        <button class="icon-btn" data-act="favStop" data-id="${esc(stop.id)}">${fav ? "⭐" : "☆"}</button>
        <button class="icon-btn" data-act="stop" data-id="${esc(stop.id)}">상세</button></div>
      <div style="margin-top:8px">${arrivals(stop)}</div>
    </div>`;
  }

  function bus() {
    const stops = [...busStops()].sort((a, b) => (S.favStops.includes(b.id) - S.favStops.includes(a.id)) || byDist(a, b));
    return busStatusCard() + `<div class="card muted" style="background:var(--brand-soft);color:var(--brand)">🔔 노선별 <b>알림</b>을 켜면 도착 2분 전에 알려드려요. ⭐ 즐겨찾기 정류장이 위에 표시됩니다.</div>
      ${stops.map(stopCard).join("")}`;
  }

  function stopSheet(id, refreshOnly) {
    const s = busStops().find((b) => b.id === id);
    if (!s) return;
    UI.openStop = id;
    // 자동 갱신 대상이 아닌 정류장은 열 때 도착 정보를 받아옴
    if (!refreshOnly && s.live && Date.now() - s.fetchedAt > 55e3 && !BUS.loading) {
      refreshArrivals([s]).catch((e) => { s.error = e.message; }).finally(() => rerenderBus());
    }
    openSheet(`<div data-stop-sheet></div><h2>🚌 ${esc(s.name)} 정류장</h2><div class="muted">${s.code ? esc(s.code) + " · " : ""}${fmtDist(dist(s))} · 도보 ${walk(dist(s))}${s.live ? " · 📡 실시간" : ""}</div>
      <div class="sec-title"><h2>${s.live ? "실시간 도착" : "도착 정보 (예시)"}</h2></div>${arrivals(s)}
      <div class="sec-title"><h2>정류장 부대서비스</h2></div>
      <div>${s.facilities.length ? s.facilities.map((f) => `<span class="chip green">✔ ${f}</span>`).join("") : `<span class="muted">지자체 스마트쉘터 정보와 연동되면 표시돼요</span>`}</div>
      ${s.nearby.length ? `<div class="sec-title"><h2>정류장 주변</h2></div><div>${s.nearby.map((n) => `<span class="chip">${n}</span>`).join("")}</div>` : ""}
      <div class="row" style="margin-top:16px">
        <button class="btn ghost grow" data-act="report" data-v="정류장 시설 고장" data-loc="${esc(s.name)} 정류장">시설 고장 신고</button>
        <button class="btn grow" data-act="route" data-id="${esc(s.name)} 정류장">길찾기</button></div>`);
    tick();
  }

  // ---------- 혜택 (쿠폰 / 무상서비스 / 행사) ----------
  function benefit() {
    const head = seg("benefitSeg", [["coupon", "🎟️ 쿠폰"], ["free", "🤝 무상서비스"], ["event", "🛍️ 대형매장 행사"]]);
    if (UI.benefitSeg === "coupon") {
      const cats = ["전체", ...new Set(allCoupons().map((c) => c.cat))];
      const list = allCoupons().filter((c) => UI.couponCat === "전체" || c.cat === UI.couponCat)
        .sort((a, b) => (!!b.live - !!a.live) || dist(storeOf(a.storeId)) - dist(storeOf(b.storeId)));
      return head + seg("couponCat", cats.map((c) => [c, c])) + list.map(couponCard).join("") +
        `<div class="card muted">🏪 사장님이신가요? 우측 상단 <b>🏪</b> 버튼에서 가맹 신청 후 쿠폰을 직접 발행할 수 있어요.</div>`;
    }
    if (UI.benefitSeg === "free") {
      const kinds = ["전체", ...new Set(allStores().flatMap((s) => s.freeServices))];
      const list = allStores().filter((s) => s.freeServices.length && (UI.freeFilter === "전체" || s.freeServices.includes(UI.freeFilter))).sort(byDist);
      return head + seg("freeFilter", kinds.map((k) => [k, k])) +
        list.map((s) => `<div class="card" data-act="store" data-id="${s.id}" style="cursor:pointer"><div class="row"><div class="grow"><b>${esc(s.name)}</b>
          <div class="muted">${esc(s.cat)} · ${fmtDist(dist(s))}</div></div><span class="muted">›</span></div>
          <div style="margin-top:6px">${s.freeServices.map((f) => `<span class="chip green">${esc(f)}</span>`).join("")}</div></div>`).join("");
    }
    const evs = allEvents().filter((e) => evStatus(e) !== "종료").sort((a, b) => (!!b.live - !!a.live) || a.start.localeCompare(b.start));
    return head + evs.map(eventCard).join("");
  }

  function couponCard(c) {
    const st = storeOf(c.storeId), state = couponState(c.id);
    const label = { none: "받기", have: "사용하기", used: "사용완료" }[state];
    return `<div class="card coupon" data-focus="coupon-${c.id}">
      <div class="l">${c.live ? `<span class="chip live">⚡ 남은시간 <span data-until="${c.expires}">${leftTime(c.expires)}</span></span>` : ""}<span class="chip blue">${esc(c.cat)}</span>${c.left <= 10 ? `<span class="chip red">마감임박 ${c.left}장</span>` : ""}
        <h3>${esc(c.title)}</h3><div class="muted">${esc(c.desc)}</div>
        <div class="muted" style="margin-top:6px" data-act="store" data-id="${st?.id}">📍 ${esc(st?.name || "")} · ${fmtDist(dist(st))} · ~${c.until.slice(5).replace("-", ".")}</div></div>
      <div class="r"><button class="btn sm ${state === "used" ? "gray" : state === "have" ? "" : "ghost"}" ${state === "used" ? "disabled" : ""}
        data-act="${state === "have" ? "useCoupon" : "getCoupon"}" data-id="${c.id}">${label}</button><span class="muted" style="font-size:11px">잔여 ${c.left}</span></div>
    </div>`;
  }

  function eventCard(e) {
    const st = evStatus(e), fav = S.eventFav.includes(e.id), needRes = e.desc.includes("예약");
    const reserved = S.reservations.includes(e.id);
    return `<div class="card" data-focus="event-${e.id}"><div class="row"><div class="grow">
        ${e.live ? `<span class="chip live">⚡ 종료까지 <span data-until="${e.expires}">${leftTime(e.expires)}</span></span>` : ""}<span class="chip ${st === "진행중" ? "green" : "orange"}">${st}</span><span class="chip">${e.tag}</span>
        <div style="font-weight:800;margin:6px 0 2px">${e.title}</div><div class="muted">${e.place} · ${fmtDist(dist(e))}</div></div>
        <button class="icon-btn" data-act="eventFav" data-id="${e.id}">${fav ? "❤️" : "🤍"}</button></div>
      <div style="margin:8px 0 4px">${e.desc}</div><div class="muted">📅 ${e.start.slice(5).replace("-", ".")} ~ ${e.end.slice(5).replace("-", ".")}</div>
      ${needRes ? `<button class="btn sm ${reserved ? "gray" : ""}" style="margin-top:10px" data-act="reserve" data-id="${e.id}" ${reserved ? "disabled" : ""}>${reserved ? "예약 완료" : "사전예약"}</button>` : ""}
    </div>`;
  }

  function storeSheet(id) {
    const s = storeOf(id);
    const cps = allCoupons().filter((c) => c.storeId === id);
    openSheet(`<h2>🎁 ${esc(s.name)}</h2><div class="muted">${esc(s.cat)} · ${fmtDist(dist(s))} · 도보 ${walk(dist(s))} ${s.partner ? "· 신규 가맹" : "· 스마트시티 가맹점"}</div>
      <div class="sec-title"><h2>무상서비스</h2></div>
      <div>${s.freeServices.map((f) => `<span class="chip green">✔ ${esc(f)}</span>`).join("") || `<span class="muted">없음</span>`}</div>
      <div class="sec-title"><h2>쿠폰</h2></div>${cps.map(couponCard).join("") || `<div class="muted">발행중인 쿠폰이 없어요</div>`}
      <div class="row" style="margin-top:8px"><button class="btn ghost grow" data-act="route" data-id="${esc(s.name)}">길찾기</button>
        <button class="btn grow" data-act="pay" data-id="${s.id}">💳 ${D.money.name} 결제</button></div>`);
  }

  function useCouponSheet(id) {
    const c = couponById(id), st = storeOf(c.storeId);
    const code = "SC-" + (Math.abs([...id + "smart"].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)) % 1e8).toString().padStart(8, "0");
    openSheet(`<h2>${esc(c.title)}</h2><div class="muted">${esc(st.name)} · ${esc(c.desc)}</div>
      ${qrSvg(code)}<div style="text-align:center;font-weight:800;letter-spacing:2px">${code}</div>
      <div class="muted" style="text-align:center;margin:6px 0 16px">매장 직원에게 화면을 보여주세요 · 유효기간 ~${c.until}</div>
      <button class="btn block" data-act="pay" data-id="${st.id}" data-v="${id}">💳 ${D.money.name}로 결제하며 쿠폰 적용</button>
      <button class="btn block gray" style="margin-top:8px" data-act="confirmUse" data-id="${id}">현금·카드 결제 (직원 확인으로 사용 처리)</button>`);
  }

  function qrSvg(text) {
    // 데모용 QR 모양 패턴 (실서비스에서는 QR 라이브러리/서버 발급 토큰 사용)
    let h = 2166136261, cells = "";
    const N = 21;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const finder = (a, b) => x >= a && x < a + 7 && y >= b && y < b + 7;
      let on;
      if (finder(0, 0) || finder(14, 0) || finder(0, 14)) {
        const lx = x % 14 % 7, ly = y % 14 % 7;
        on = lx === 0 || ly === 0 || lx === 6 || ly === 6 || (lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4);
      } else { h = Math.imul(h ^ text.charCodeAt((x + y * N) % text.length), 16777619); on = (h >>> 13) & 1; }
      if (on) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
    }
    return `<svg class="qr" viewBox="-1 -1 ${N + 2} ${N + 2}" shape-rendering="crispEdges"><rect x="-1" y="-1" width="${N + 2}" height="${N + 2}" fill="#fff"/><g fill="#111">${cells}</g></svg>`;
  }

  function walletSheet() {
    const mine = S.myCoupons.map((m) => ({ ...m, c: couponById(m.id) })).filter((m) => m.c);
    const monthCash = S.txs.filter((t) => t.cashback).reduce((a, t) => a + t.cashback, 0);
    const txIcon = { charge: "➕", pay: "🛒", facility: "🏟️", refund: "↩️" };
    openSheet(`<h2>💳 내 지갑</h2><div class="muted">${D.money.name} · 쿠폰 · 예약을 한곳에서</div>
      <div class="card money-card" style="margin-top:12px">
        <div class="muted">${D.money.name} 잔액</div><b class="big" data-focus="money">${won(S.money)}</b>
        <div class="muted" style="margin-top:4px">누적 캐시백 ${won(monthCash)} · 가맹점 결제 시 ${D.money.cashback * 100}% 적립</div>
        <div class="row" style="margin-top:12px">${[10000, 30000, 50000].map((a) => `<button class="btn sm grow" style="background:rgba(255,255,255,.2)" data-act="charge" data-v="${a}">+${a / 10000}만</button>`).join("")}</div>
        <div class="muted" style="font-size:11px;margin-top:6px">충전 시 ${D.money.chargeBonus * 100}% 추가 적립 (데모 · 실제 돈이 오가지 않아요)</div>
      </div>
      <button class="btn block" data-act="pay">🛒 가맹점에서 결제하기</button>

      <div class="sec-title"><h2>내 쿠폰 (${mine.filter((m) => !m.used).length})</h2></div>
      ${mine.length ? mine.map((m) => couponCard(m.c)).join("") : `<div class="empty">받은 쿠폰이 없어요. 혜택 탭에서 받아보세요.</div>`}

      <div class="sec-title"><h2>내 예약</h2></div>
      ${S.bookings.length || S.reservations.length ? `<div class="card">
        ${S.bookings.map((b) => { const f = facOf(b.fid); return `<div class="list-item"><span>🏟️</span><span class="grow"><b>${f.name}</b><div class="muted">${dayLabel(b.date)} ${b.time} · ${f.fee ? won(f.fee) : "무료"}</div></span>
          <button class="btn sm gray" data-act="cancelBook" data-id="${b.key}">취소</button></div>`; }).join("")}
        ${S.reservations.map((id) => { const e = eventById(id); return e ? `<div class="list-item"><span>🎫</span><span class="grow"><b>${e.title}</b><div class="muted">${e.place} · ${e.start}</div></span></div>` : ""; }).join("")}
      </div>` : `<div class="empty">예약 내역이 없어요</div>`}

      <div class="sec-title"><h2>최근 이용 내역</h2></div>
      <div class="card">${S.txs.length ? S.txs.slice(0, 10).map((t) => `<div class="list-item"><span>${txIcon[t.type]}</span>
        <span class="grow"><b>${esc(t.title)}</b><div class="muted">${new Date(t.at).toLocaleString("ko-KR")}${t.discount ? ` · 쿠폰 -${won(t.discount)}` : ""}${t.cashback ? ` · 캐시백 +${won(t.cashback)}` : ""}</div></span>
        <b style="color:${t.amount > 0 ? "var(--ok)" : "var(--ink)"}">${t.amount > 0 ? "+" : ""}${won(t.amount)}</b></div>`).join("") : `<div class="empty">이용 내역이 없어요</div>`}</div>`);
  }

  // 가맹점 결제: 결제금액 → 쿠폰 할인 → 지역화폐 차감 → 캐시백 적립
  function paySheet(storeId, couponId) {
    const stores = allStores();
    const sid = storeId || stores[0].id;
    openSheet(`<h2>🛒 ${D.money.name} 결제</h2><div class="muted">잔액 ${won(S.money)} · 결제 시 ${D.money.cashback * 100}% 캐시백</div>
      <form id="payForm">
        <label class="field"><span>가맹점</span><select name="store">${stores.map((s) => `<option value="${s.id}" ${s.id === sid ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
        <label class="field"><span>결제 금액</span><input name="amount" type="number" min="100" step="100" value="12000" required inputmode="numeric" /></label>
        <label class="field"><span>쿠폰 적용</span><select name="coupon" data-pre="${couponId || ""}"></select></label>
        <div class="card" id="paySum" style="background:#fafbfd"></div>
        <button class="btn block" id="payBtn">결제하기</button>
      </form>`);
    updatePay();
  }
  function payCalc() {
    const f = $("#payForm");
    const amount = Math.max(0, +f.amount.value || 0);
    const c = couponById(f.coupon.value);
    const discount = Math.min(amount, couponDiscount(c, amount));
    const total = amount - discount;
    return { f, amount, c, discount, total, cashback: Math.round(total * D.money.cashback), store: storeOf(f.store.value) };
  }
  function updatePay(storeChanged) {
    const f = $("#payForm");
    if (!f) return;
    // 선택한 가맹점에서 쓸 수 있는 내 쿠폰만 표시
    const usable = S.myCoupons.filter((m) => !m.used).map((m) => couponById(m.id)).filter((c) => c && c.storeId === f.store.value);
    if (storeChanged !== false) {
      const pre = f.coupon.dataset.pre;
      f.coupon.innerHTML = `<option value="">쿠폰 사용 안 함</option>` + usable.map((c) => `<option value="${c.id}" ${c.id === pre ? "selected" : ""}>${esc(c.title)}</option>`).join("");
      if (!pre && usable[0]) f.coupon.value = usable[0].id;
      f.coupon.dataset.pre = "";
    }
    const p = payCalc();
    $("#paySum").innerHTML = `<div class="sum-row"><span>결제 금액</span><span>${won(p.amount)}</span></div>
      <div class="sum-row"><span>쿠폰 할인 ${p.c ? `<span class="chip blue">${esc(p.c.title)}</span>` : ""}</span><span style="color:var(--bad)">-${won(p.discount)}</span></div>
      <div class="sum-row total"><span>최종 결제</span><span>${won(p.total)}</span></div>
      <div class="sum-row"><span>캐시백 적립</span><span style="color:var(--ok)">+${won(p.cashback)}</span></div>
      <div class="sum-row muted"><span>결제 후 잔액</span><span>${won(S.money - p.total + p.cashback)}</span></div>`;
    const lack = p.total > S.money;
    $("#payBtn").textContent = lack ? `잔액 부족 · ${won(p.total - S.money)} 충전하기` : `${won(p.total)} 결제하기`;
    $("#payBtn").dataset.lack = lack ? "1" : "";
  }
  function doPay() {
    const p = payCalc();
    if (!p.amount) return toast("결제 금액을 입력하세요");
    if (p.total > S.money) { walletSheet(); return toast(`잔액이 ${won(p.total - S.money)} 부족해요. 충전해 주세요`); }
    S.money += p.cashback - p.total;
    if (p.c) { const m = S.myCoupons.find((x) => x.id === p.c.id); if (m) m.used = true; }
    addTx({ type: "pay", title: p.store.name, amount: -p.total, discount: p.discount, cashback: p.cashback, storeId: p.store.id });
    save();
    openSheet(`<div style="text-align:center;padding:10px 0"><div style="font-size:48px">✅</div><h2>결제 완료</h2><div class="muted">${esc(p.store.name)}</div></div>
      <div class="card" style="background:#fafbfd">
        <div class="sum-row"><span>결제 금액</span><span>${won(p.amount)}</span></div>
        ${p.discount ? `<div class="sum-row"><span>쿠폰 할인</span><span style="color:var(--bad)">-${won(p.discount)}</span></div>` : ""}
        <div class="sum-row total"><span>${D.money.name} 차감</span><span>${won(p.total)}</span></div>
        <div class="sum-row"><span>캐시백</span><span style="color:var(--ok)">+${won(p.cashback)}</span></div>
        <div class="sum-row"><span>남은 잔액</span><b>${won(S.money)}</b></div></div>
      <button class="btn block" data-act="wallet">지갑 보기</button>`);
    render();
  }

  // ---------- 사업주 ----------
  function ownerSheet() {
    const mine = S.partnerStores;
    openSheet(`<h2>🏪 사업주 센터</h2><div class="muted">가맹 등록 후 쿠폰·무상서비스를 시민에게 바로 알릴 수 있어요.</div>
      ${mine.length ? `<div class="sec-title"><h2>내 가맹점</h2></div>${mine.map((s) => {
        const issued = S.partnerCoupons.filter((c) => c.storeId === s.id);
        const down = S.myCoupons.filter((m) => issued.some((c) => c.id === m.id)).length;
        const sales = S.txs.filter((t) => t.storeId === s.id).reduce((a, t) => a - t.amount, 0);
        return `<div class="card"><b>${esc(s.name)}</b> <span class="chip">${esc(s.cat)}</span><div class="muted">발행 쿠폰 ${issued.length}종 · 다운로드 ${down}회 · ${D.money.name} 매출 ${won(sales)}</div></div>`;
      }).join("")}
      <div class="sec-title"><h2>쿠폰 발행</h2></div>
      <form id="couponForm">
        <label class="field"><span>가맹점</span><select name="store">${mine.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></label>
        <label class="field"><span>쿠폰명</span><input name="title" required maxlength="30" placeholder="예) 아메리카노 1+1" /></label>
        <label class="field"><span>사용 조건</span><input name="desc" maxlength="50" placeholder="예) 평일 오후 2~5시" /></label>
        <div class="row"><label class="field grow"><span>수량</span><input name="left" type="number" min="1" value="50" /></label>
          <label class="field grow"><span>유효기간</span><input name="until" type="date" value="2026-12-31" /></label></div>
        <button class="btn block">쿠폰 발행하기</button>
      </form>` : ""}
      <div class="sec-title"><h2>가맹 신청</h2></div>
      <form id="joinForm">
        <label class="field"><span>상호명</span><input name="name" required maxlength="30" placeholder="예) 행복분식" /></label>
        <label class="field"><span>업종</span><select name="cat"><option>음식점</option><option>카페</option><option>베이커리</option><option>생활</option><option>뷰티</option><option>기타</option></select></label>
        <label class="field"><span>사업자등록번호</span><input name="biz" required pattern="[0-9\\-]{10,12}" placeholder="000-00-00000" /></label>
        <label class="field"><span>제공 가능한 무상서비스</span>
          <div>${["무료 와이파이", "휴대폰 충전", "화장실 개방", "물 무료 제공", "우산 무료 대여", "유모차 쉼터"].map((f) => `<label class="chip" style="cursor:pointer"><input type="checkbox" name="free" value="${f}" /> ${f}</label>`).join("")}</div></label>
        <button class="btn block ghost">가맹 신청 (데모: 즉시 승인)</button>
      </form>`);

    $("#joinForm").onsubmit = (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const id = "PS" + Date.now();
      S.partnerStores.push({ id, name: f.get("name"), cat: f.get("cat"), partner: true, freeServices: f.getAll("free"),
        x: Math.round(Math.random() * 500 - 250), y: Math.round(Math.random() * 300 - 120) });
      save(); toast("가맹 등록이 완료됐어요! 이제 쿠폰을 발행해 보세요."); ownerSheet(); render();
    };
    const cf = $("#couponForm");
    if (cf) cf.onsubmit = (e) => {
      e.preventDefault();
      const f = new FormData(e.target), st = storeOf(f.get("store"));
      S.partnerCoupons.unshift({ id: "PC" + Date.now(), storeId: st.id, title: f.get("title"), desc: f.get("desc") || "조건 없음",
        until: f.get("until"), left: Math.max(1, +f.get("left") || 1), cat: st.cat });
      save(); toast("쿠폰이 발행돼 주변 시민에게 노출됩니다."); ownerSheet(); render();
    };
  }

  // ---------- 주차 ----------
  function parkCard(p) {
    const free = parkFree(p), lv = parkLevel(p);
    const b = live.parkBoost[p.id];
    return `<div class="card" data-act="park" data-id="${p.id}" data-focus="park-${p.id}" style="cursor:pointer">
      ${b && b.until > Date.now() ? `<span class="chip live">⚡ 방금 ${b.n}면 비었어요</span>` : ""}
      <div class="row"><div class="grow"><b>${p.name}</b> <span class="chip">${p.type}</span>${p.ev ? `<span class="chip blue">⚡ 충전 ${p.ev}</span>` : ""}
        <div class="muted">${fmtDist(dist(p))} · ${p.hours}</div></div>
        <div style="text-align:right"><b style="font-size:20px;color:${lv.color}">${free}</b><span class="muted"> / ${p.total}</span><div><span class="chip ${lv.cls}">${lv.label}</span></div></div></div>
      <div class="gauge"><i style="width:${(free / p.total) * 100}%;background:${lv.color}"></i></div>
      <div class="muted">💳 ${p.fee}</div></div>`;
  }

  function parking() {
    const list = D.parking.filter((p) => UI.parkFilter === "전체" || p.type === UI.parkFilter || (UI.parkFilter === "전기차" && p.ev > 0))
      .sort((a, b) => (UI.parkFilter === "여유순" ? parkFree(b) / b.total - parkFree(a) / a.total : byDist(a, b)));
    return seg("parkFilter", [["전체", "가까운순"], ["여유순", "여유순"], ["공영", "공영"], ["민영", "민영"], ["전기차", "⚡ 전기차"]]) +
      list.map(parkCard).join("") + `<div class="muted" style="text-align:center">잔여면은 30초마다 자동 갱신됩니다</div>`;
  }

  function parkSheet(id) {
    const p = D.parking.find((x) => x.id === id), lv = parkLevel(p);
    openSheet(`<h2>🅿️ ${p.name}</h2><div class="muted">${p.type} · ${fmtDist(dist(p))} · ${p.hours}</div>
      <div class="card" style="margin-top:12px;text-align:center"><div class="muted">현재 주차 가능</div><b style="font-size:34px;color:${lv.color}">${parkFree(p)}</b><span class="muted"> / ${p.total}면</span></div>
      <div class="list-item"><span>💳</span><span class="grow">${p.fee}</span></div>
      <div class="list-item"><span>🎫</span><span class="grow">${p.discount || "감면 정보 없음"}</span></div>
      <div class="list-item"><span>⚡</span><span class="grow">전기차 충전 ${p.ev}면</span></div>
      <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-act="toastMsg" data-v="출차 시 등록 차량번호로 자동 결제됩니다 (데모)">자동결제 등록</button>
        <button class="btn grow" data-act="route" data-id="${p.name}">길찾기</button></div>`);
  }

  // ---------- 음식점 ----------
  function food() {
    const cats = ["전체", ...new Set(D.restaurants.map((r) => r.cat))];
    const list = D.restaurants.filter((r) => (UI.foodCat === "전체" || r.cat === UI.foodCat) && (!UI.openOnly || isOpen(r))).sort(byDist);
    return seg("foodCat", cats.map((c) => [c, c])) +
      `<label class="row muted" style="margin:0 4px 10px"><input type="checkbox" id="openOnly" ${UI.openOnly ? "checked" : ""}/> 지금 영업중만 보기</label>` +
      (list.map(restCard).join("") || `<div class="card empty">조건에 맞는 음식점이 없어요</div>`);
  }
  function restCard(r) {
    const open = isOpen(r);
    const w = live.waits.find((x) => x.id === r.id);
    return `<div class="card" data-act="rest" data-id="${r.id}" data-focus="rest-${r.id}" style="cursor:pointer">
      ${w ? `<span class="chip ${w.ready ? "live" : "blue"}">${w.ready ? "🔔 지금 입장하세요" : "⏳ 원격 줄서기 대기중"}</span>` : ""}<div class="row"><div class="grow">
      <b>${r.name}</b> <span class="chip">${r.cat}</span><div class="muted">⭐ ${r.rating} · ${r.price} · ${fmtDist(dist(r))}</div></div>
      <div style="text-align:right"><span class="chip ${open ? "green" : "red"}">${open ? "영업중" : "영업종료"}</span>
      ${open && r.wait ? `<div class="muted">대기 ${r.wait}팀</div>` : ""}</div></div>
      <div style="margin-top:6px">${r.tags.map((t) => `<span class="chip ${t === "착한가격업소" ? "blue" : ""}">#${t}</span>`).join("")}</div></div>`;
  }
  function restSheet(id) {
    const r = D.restaurants.find((x) => x.id === id), open = isOpen(r);
    openSheet(`<h2>🍽️ ${r.name}</h2><div class="muted">${r.cat} · ⭐ ${r.rating} · ${fmtDist(dist(r))} · 도보 ${walk(dist(r))}</div>
      <div class="list-item"><span>🕒</span><span class="grow">${r.open} ~ ${r.close} <span class="chip ${open ? "green" : "red"}">${open ? "영업중" : "영업종료"}</span></span></div>
      <div class="list-item"><span>📋</span><span class="grow">대표메뉴: ${r.menu} (${r.price})</span></div>
      <div class="list-item"><span>👥</span><span class="grow">현재 대기 ${open ? r.wait + "팀" : "-"}</span></div>
      <div style="margin-top:8px">${r.tags.map((t) => `<span class="chip">#${t}</span>`).join("")}</div>
      <div class="row" style="margin-top:14px">
        <button class="btn ghost grow" data-act="waitlist" data-id="${r.id}" ${open ? "" : "disabled"}>원격 줄서기</button>
        <button class="btn grow" data-act="route" data-id="${r.name}">길찾기</button></div>`);
  }

  // ---------- 민원 ----------
  function reportStatus(rp) {
    const m = (Date.now() - rp.at) / 60000;
    if (m < 1) return ["접수완료", "blue"];
    if (m < 3) return ["담당부서 배정", "orange"];
    return ["처리완료", "green"];
  }

  function civil() {
    const head = seg("civilSeg", [["info", "📄 민원 안내"], ["facility", "🏟️ 시설 예약"], ["report", "📢 생활불편 신고"], ["mine", `🗂️ 내 신고 (${S.reports.length})`]]);
    if (UI.civilSeg === "facility") return head + facilityView();
    if (UI.civilSeg === "info") {
      return head + `<div class="card">${D.civil.notices.map((n) => `<div class="list-item"><span class="chip orange">${n.tag}</span><span class="grow">${n.title}</span></div>`).join("")}</div>
        <div class="sec-title"><h2>자주 찾는 서류·민원</h2></div>
        <div class="card">${D.civil.docs.map((d) => `<div class="list-item" data-act="doc" data-id="${d.name}" style="cursor:pointer"><span>📄</span><span class="grow"><b>${d.name}</b><div class="muted">${d.fee}</div></span><span class="muted">›</span></div>`).join("")}</div>
        <div class="sec-title"><h2>가까운 무인민원발급기</h2></div>
        <div class="card">${[...D.civil.kiosks].sort(byDist).map((k) => `<div class="list-item"><span>🖨️</span><span class="grow"><b>${k.name}</b><div class="muted">${k.hours} · ${fmtDist(dist(k))}</div></span><button class="btn sm ghost" data-act="route" data-id="${k.name}">길찾기</button></div>`).join("")}</div>`;
    }
    if (UI.civilSeg === "report") {
      return head + `<form class="card" id="reportForm">
        <label class="field"><span>신고 유형</span><select name="type">${D.civil.reportTypes.map((t) => `<option ${t === UI.reportType ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="field"><span>위치</span><div class="row"><input name="loc" required value="${esc(UI.reportLoc || "")}" placeholder="주소 또는 장소" />
          <button type="button" class="btn sm ghost" data-act="myLoc" style="flex:none">📍 현재위치</button></div></label>
        <label class="field"><span>내용</span><textarea name="body" rows="4" required maxlength="500" placeholder="불편 사항을 적어주세요"></textarea></label>
        <label class="field"><span>사진 (선택)</span><input type="file" name="photo" accept="image/*" capture="environment" /></label>
        <button class="btn block">신고 접수</button>
        <div class="muted" style="margin-top:8px">접수된 신고는 담당 부서로 자동 전달되며 처리 결과를 알림으로 받아보실 수 있어요.</div>
      </form>`;
    }
    return head + (S.reports.length ? S.reports.map((rp) => {
      const [st, cls] = reportStatus(rp);
      return `<div class="card" data-focus="report-${rp.at}"><div class="row"><b class="grow">${esc(rp.type)}</b><span class="chip ${cls}">${st}</span></div>
        <div class="muted">📍 ${esc(rp.loc)} · ${new Date(rp.at).toLocaleString("ko-KR")}${rp.photo ? " · 📷 사진첨부" : ""}</div><div style="margin-top:6px">${esc(rp.body)}</div></div>`;
    }).join("") : `<div class="card empty">접수한 신고가 없어요</div>`);
  }

  // ---------- 공공시설 예약 ----------
  function facilityView() {
    return `<div class="card muted" style="background:var(--brand-soft);color:var(--brand)">🔔 마감된 시간을 누르면 <b>취소표 알림</b>이 등록돼요. 취소가 나오면 바로 예약 화면으로 이동합니다.</div>` +
      [...D.facilities].sort(byDist).map((f) => {
        const d = UI.facDate[f.id] || dayStr(0);
        const slots = f.times.map((t) => {
          const st = slotState(f, d, t), k = slotKey(f.id, d, t), watching = S.watches.includes(k);
          const sub = { free: "예약가능", mine: "내 예약", full: watching ? "🔔 알림 대기" : "마감", past: "지남" }[st];
          return `<button class="slot ${st}" data-focus="slot-${k}" data-act="slot" data-id="${k}" ${st === "past" ? "disabled" : ""}>${t}<small>${sub}</small></button>`;
        }).join("");
        return `<div class="card" data-focus="fac-${f.id}">
          <div class="row"><div class="grow"><b>${f.name}</b> <span class="chip">${f.cat}</span>
            <div class="muted">${f.unit} · ${f.fee ? won(f.fee) : "무료"} · ${fmtDist(dist(f))}</div></div></div>
          <div class="seg" style="padding-bottom:0;margin-top:8px">${[0, 1, 2].map((o) => `<button data-act="facDate" data-id="${f.id}" data-v="${dayStr(o)}" class="${d === dayStr(o) ? "on" : ""}">${dayLabel(dayStr(o))}</button>`).join("")}</div>
          <div class="slots">${slots}</div></div>`;
      }).join("");
  }

  function slotClick(k) {
    const [fid, d, t] = k.split("_"), f = facOf(fid), st = slotState(f, d, t);
    if (st === "free") {
      openSheet(`<h2>🏟️ ${f.name}</h2><div class="muted">${f.unit}</div>
        <div class="card" style="margin-top:12px;background:#fafbfd">
          <div class="sum-row"><span>날짜·시간</span><b>${dayLabel(d)} ${t}</b></div>
          <div class="sum-row"><span>이용료</span><b>${f.fee ? won(f.fee) : "무료"}</b></div>
          ${f.fee ? `<div class="sum-row muted"><span>${D.money.name} 잔액</span><span>${won(S.money)} → ${won(S.money - f.fee)}</span></div>` : ""}</div>
        <button class="btn block" data-act="book" data-id="${k}">${f.fee ? `${D.money.name}로 ${won(f.fee)} 결제하고 예약` : "예약하기"}</button>
        <div class="muted" style="margin-top:8px;text-align:center">이용 하루 전까지 취소하면 전액 환불돼요</div>`);
    } else if (st === "mine") {
      openSheet(`<h2>내 예약</h2><div class="muted">${f.name} · ${dayLabel(d)} ${t}</div>
        <button class="btn block gray" style="margin-top:16px" data-act="cancelBook" data-id="${k}">예약 취소${f.fee ? ` (${won(f.fee)} 환불)` : ""}</button>`);
    } else if (st === "full") {
      const on = S.watches.includes(k);
      S.watches = on ? S.watches.filter((x) => x !== k) : [...S.watches, k];
      save(); render();
      toast(on ? "취소표 알림을 껐어요" : `${dayLabel(d)} ${t} 취소표가 나오면 바로 알려드릴게요`);
    }
  }
  function book(k) {
    const [fid, d, t] = k.split("_"), f = facOf(fid);
    if (slotState(f, d, t) !== "free") return toast("이미 예약된 시간이에요");
    if (f.fee > S.money) { walletSheet(); return toast(`잔액이 부족해요. ${won(f.fee - S.money)} 이상 충전해 주세요`); }
    S.money -= f.fee;
    S.bookings.push({ key: k, fid, date: d, time: t });
    S.watches = S.watches.filter((x) => x !== k);
    if (f.fee) addTx({ type: "facility", title: `${f.name} 예약`, amount: -f.fee });
    save(); closeSheet(); render(); toast(`예약 완료! ${dayLabel(d)} ${t} · 지갑에서 확인하세요`);
  }
  function cancelBook(k) {
    const b = S.bookings.find((x) => x.key === k);
    if (!b) return;
    const f = facOf(b.fid);
    S.bookings = S.bookings.filter((x) => x.key !== k);
    if (!S.freed.includes(k)) S.freed.push(k);
    if (f.fee) { S.money += f.fee; addTx({ type: "refund", title: `${f.name} 예약 취소`, amount: f.fee }); }
    save(); closeSheet(); render(); toast("예약을 취소했어요" + (f.fee ? ` · ${won(f.fee)} 환불` : ""));
  }

  // ---------- 재난·안전 ----------
  function alertCard(compact) {
    const a = live.alert;
    return `<div class="card alert-card" data-focus="alert" ${compact ? `data-act="tab" data-v="safety" style="cursor:pointer"` : ""}>
      <div class="row"><span style="font-size:28px">🚨</span><div class="grow"><b style="font-size:17px">[${a.level}] ${D.user.district} 일대</b>
        <div class="muted">${new Date(a.at).toLocaleTimeString("ko-KR")} 발령 · <span data-until="${a.expires}">${leftTime(a.expires)}</span> 후 해제 예정</div></div></div>
      <div style="margin-top:8px">${a.msg}</div>
      ${compact ? `<div style="margin-top:8px;font-weight:700">대피소·행동요령 보기 ›</div>` : `<ol>${a.guide.map((g) => `<li>${g}</li>`).join("")}</ol>`}
    </div>`;
  }

  function safety() {
    const types = ["전체", ...new Set(D.shelters.map((s) => s.type))];
    const list = D.shelters.filter((s) => UI.shelterType === "전체" || s.type === UI.shelterType).sort(byDist);
    const w = UI.safeWalk;
    return `${live.alert && alive(live.alert) ? alertCard(false) : `<div class="card" style="background:var(--ok-soft)"><b style="color:var(--ok)">✅ 현재 ${D.user.district}에 발령된 재난 경보가 없어요</b><div class="muted">경보가 발령되면 이 화면으로 바로 안내합니다</div></div>`}

      <div class="card safewalk ${w ? "on" : ""}" data-focus="safewalk">
        <div class="row"><span style="font-size:26px">🌙</span><div class="grow"><b>안심귀가</b>
          <div class="muted">${w ? `보호자에게 실시간 위치 공유 중 · <span id="walkTime"></span> 경과` : "귀가 경로를 보호자와 관제센터에 공유해요"}</div></div></div>
        <div class="row" style="margin-top:10px">
          ${w ? `<button class="btn ghost grow" data-act="walkEnd">🏠 도착 완료</button>` : `<button class="btn grow" data-act="walkStart">귀가 시작</button>`}
          <button class="btn sos grow" data-act="sos">🆘 비상벨</button></div>
        <div class="muted" style="margin-top:8px;font-size:12px">비상벨: 112 신고 + 가까운 CCTV 관제센터 연결 + 보호자 문자 (데모)</div>
      </div>

      <div class="sec-title"><h2>재난별 행동요령</h2></div>
      <div class="quick" style="grid-template-columns:repeat(4,1fr)">${Object.keys(D.disasters).map((k) =>
        `<button data-act="guide" data-v="${k}"><span class="ico">${{ 한파: "🥶", 폭염: "🥵", 호우: "🌧️", 지진: "🏚️" }[k]}</span>${k}</button>`).join("")}</div>

      <div class="sec-title"><h2>가까운 대피소</h2></div>
      ${seg("shelterType", types.map((t) => [t, t]))}
      ${list.map((s) => `<div class="card" data-focus="shelter-${s.id}"><div class="row"><div class="grow">
          <b>${s.name}</b> <span class="chip ${s.type === live.alert?.shelter && alive(live.alert) ? "red" : "blue"}">${s.type}</span>
          <div class="muted">${fmtDist(dist(s))} · 도보 ${walk(dist(s) * 1.3)} · 수용 ${s.cap.toLocaleString()}명 · ${s.hours}</div></div></div>
        <div class="muted" style="margin-top:4px">${s.note}</div>
        <button class="btn sm" style="margin-top:8px" data-act="shelterRoute" data-id="${s.id}">🧭 대피 경로 보기</button></div>`).join("")}`;
  }

  function shelterRoute(id) {
    const s = D.shelters.find((x) => x.id === id);
    const dx = s.x, dy = s.y, m = Math.abs(dx) + Math.abs(dy);
    const steps = [
      `현재 위치에서 큰길을 따라 ${dx >= 0 ? "동쪽" : "서쪽"}으로 ${Math.abs(dx)}m`,
      `${dy >= 0 ? "남쪽" : "북쪽"} 방향으로 ${Math.abs(dy)}m`,
      `${s.name} 도착 (${s.note})`,
    ];
    openSheet(`<h2>🧭 ${s.name}</h2><div class="muted">${s.type} 대피소 · 약 ${m}m · 도보 ${walk(m)}</div>
      <svg class="map" style="margin-top:12px" viewBox="-460 -200 1060 580">
        <rect x="-460" y="-200" width="1060" height="580" fill="#e9eef5"/>
        <path d="M-460 0 H600 M0 -200 V380 M-460 220 H600 M280 -200 V380 M-300 -200 V380" stroke="#fff" stroke-width="26"/>
        <path d="M0 0 H${dx} V${dy}" fill="none" stroke="#c62f2f" stroke-width="12" stroke-dasharray="26 14" stroke-linecap="round">
          <animate attributeName="stroke-dashoffset" from="80" to="0" dur="1s" repeatCount="indefinite"/></path>
        <circle cx="0" cy="0" r="16" fill="#1f6feb" stroke="#fff" stroke-width="5"/>
        <circle cx="${dx}" cy="${dy}" r="22" fill="#c62f2f" stroke="#fff" stroke-width="5"/><text x="${dx}" y="${dy + 8}" font-size="22" text-anchor="middle" fill="#fff">🏁</text>
      </svg>
      <ol style="line-height:1.8;padding-left:20px">${steps.map((x) => `<li>${x}</li>`).join("")}</ol>
      <div class="row"><button class="btn ghost grow" data-act="toastMsg" data-v="가족 3명에게 대피 위치를 공유했어요 (데모)">가족에게 공유</button>
        <button class="btn grow" data-act="route" data-id="${s.name}">지도 앱으로 안내</button></div>`);
  }

  function guideSheet(k) {
    const g = D.disasters[k];
    openSheet(`<h2>${k} 행동요령</h2><div class="muted">${g.msg}</div>
      <ol style="line-height:1.9;padding-left:20px">${g.guide.map((x) => `<li>${x}</li>`).join("")}</ol>
      <button class="btn block" data-act="shelterType" data-v="${g.shelter}">${g.shelter} 대피소 보기</button>`);
  }

  function docSheet(name) {
    const d = D.civil.docs.find((x) => x.name === name);
    openSheet(`<h2>📄 ${d.name}</h2>
      <div class="list-item"><span>💰</span><span class="grow">수수료: ${d.fee}</span></div>
      <div class="list-item"><span>🪪</span><span class="grow">준비물: ${d.need}</span></div>
      <div class="list-item"><span>🏢</span><span class="grow">발급처: ${d.where.join(", ")}</span></div>
      <button class="btn block" style="margin-top:14px" data-act="toastMsg" data-v="정부24 앱으로 연결합니다 (데모)">온라인으로 발급하기</button>`);
  }

  // ---------- 실시간 갱신 ----------
  function tick() {
    document.querySelectorAll("[data-eta]").forEach((el) => {
      const [sid, no] = el.dataset.eta.split("|");
      const r = busStops().find((b) => b.id === sid)?.routes.find((x) => x.no === no);
      if (!r) return;
      const s = etaSec(r);
      el.textContent = fmtEta(s);
      el.classList.toggle("soon", s < 120);
      const sub = document.querySelector(`[data-eta2="${el.dataset.eta}"]`);
      const n = nextSec(r);
      if (sub) sub.textContent = n == null ? "" : `다음 ${Math.floor(n / 60)}분 후`;
    });
    busStops().forEach((b) => b.routes.forEach((r) => {
      const key = `${b.id}|${r.no}`, a = alarms[key];
      if (!a) return;
      const s = etaSec(r);
      if (s <= 120 && !a.fired) {
        a.fired = true;
        emit({ icon: "🚌", title: `${r.no}번 버스 곧 도착 (${fmtEta(s)})`, body: `${b.name} 정류장 · ${routeDesc(r)} · 도보 ${walk(dist(b))}`,
          cta: "도착 정보 보기", target: { tab: "bus", focus: `bus-${key}` } });
      }
      if (s > 150) a.fired = false;
    }));

    // 민원 처리 완료
    S.reports.forEach((rp) => {
      if (!rp.notified && reportStatus(rp)[0] === "처리완료") {
        rp.notified = true; save();
        emit({ icon: "🏛️", title: "신고하신 민원이 처리됐어요", body: `${rp.type} · ${rp.loc}`, cta: "처리 결과 보기",
          target: { tab: "civil", reset: { civilSeg: "mine" }, focus: `report-${rp.at}` } });
      }
    });

    // 원격 줄서기 입장 차례
    live.waits.forEach((w) => {
      if (!w.ready && Date.now() >= w.due) {
        w.ready = true;
        const r = D.restaurants.find((x) => x.id === w.id);
        emit({ icon: "🍽️", title: `${r.name} 입장 차례예요!`, body: "5분 안에 매장에 도착해 주세요", cta: "가게 보기",
          target: { tab: "food", reset: { foodCat: "전체", openOnly: false }, focus: `rest-${r.id}` } });
      }
    });

    // 타임쿠폰·타임세일 남은 시간
    let expired = false;
    document.querySelectorAll("[data-until]").forEach((el) => {
      const t = +el.dataset.until;
      if (t <= Date.now()) expired = true;
      el.textContent = leftTime(t);
    });
    if (live.alert && !alive(live.alert)) { live.alert = null; expired = true; toast("재난 경보가 해제됐어요"); }
    if (expired && !$("#sheetBg").classList.contains("show")) render();

    // 안심귀가 경과 시간
    const wt = $("#walkTime");
    if (wt && UI.safeWalk) { const s = Math.floor((Date.now() - UI.safeWalk.start) / 1000); wt.textContent = `${Math.floor(s / 60)}분 ${s % 60}초`; }
  }

  // ---------- 실시간 이벤트 엔진 ----------
  // 이벤트가 생기면: 상단 배너 → (자동 이동 ON이고 사용자가 입력 중이 아니면) 몇 초 뒤 해당 화면으로 이동
  // → 해당 항목으로 스크롤 + 깜박임 강조 → 바로 버튼을 눌러 볼 수 있음
  const feed = [];
  let unread = 0, bannerTimer = null, current = null;
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const busy = () => $("#sheetBg").classList.contains("show") || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);

  function emit(ev) {
    ev.at = Date.now();
    feed.unshift(ev);
    if (feed.length > 30) feed.pop();
    unread++; updateBell();
    showBanner(ev);
    notify(ev.title, ev.body);
  }

  function updateBell() {
    const b = $("#bellCount");
    b.hidden = !unread;
    b.textContent = unread;
  }

  // ---------- 효과음 (Web Audio로 합성, 소리 파일 없음) ----------
  // 브라우저는 사용자가 화면을 한 번 누르기 전에는 소리를 막으므로, 첫 터치 때 오디오를 깨워 둔다.
  const SFX = (() => {
    let ctx = null, master = null;
    function get() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        master = ctx.createGain(); master.gain.value = 0.7; master.connect(ctx.destination);
      }
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      return ctx;
    }
    const unlock = () => { try { get(); } catch {} };
    ["pointerdown", "touchstart", "keydown"].forEach((t) => document.addEventListener(t, unlock, { passive: true }));

    function tone(c, { f, f2, type = "sine", t = 0, d = 0.15, v = 0.2 }) {
      const o = c.createOscillator(), g = c.createGain(), st = c.currentTime + t;
      o.type = type;
      o.frequency.setValueAtTime(f, st);
      if (f2) o.frequency.exponentialRampToValueAtTime(f2, st + d);
      g.gain.setValueAtTime(0.0001, st);
      g.gain.exponentialRampToValueAtTime(v, st + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, st + d);
      o.connect(g).connect(master);
      o.start(st); o.stop(st + d + 0.05);
    }
    function noise(c, { t = 0, d = 0.08, v = 0.15, freq = 3000 }) {
      const len = Math.ceil(c.sampleRate * d), buf = c.createBuffer(1, len, c.sampleRate), ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const s = c.createBufferSource(), bp = c.createBiquadFilter(), g = c.createGain(), st = c.currentTime + t;
      bp.type = "bandpass"; bp.frequency.value = freq; bp.Q.value = 0.8;
      g.gain.setValueAtTime(v, st);
      s.buffer = buf; s.connect(bp).connect(g).connect(master); s.start(st);
    }
    const RECIPES = {
      // 팡! + 반짝 화음 (쿠폰·행사·주차 등 일반 이벤트)
      party(c) {
        tone(c, { f: 240, f2: 1100, d: 0.12, v: 0.35 });
        noise(c, { d: 0.07, v: 0.22, freq: 2500 });
        [1047, 1319, 1568, 2093].forEach((f, i) => tone(c, { f, type: "triangle", t: 0.09 + i * 0.075, d: 0.28, v: 0.16 }));
        noise(c, { t: 0.12, d: 0.25, v: 0.05, freq: 8000 });
      },
      // 딩동 (버스 도착, 줄서기 차례, 민원 처리)
      dingdong(c) {
        tone(c, { f: 240, f2: 900, d: 0.1, v: 0.25 });
        tone(c, { f: 1319, t: 0.08, d: 0.55, v: 0.24 });
        tone(c, { f: 2638, t: 0.08, d: 0.3, v: 0.04 });
        tone(c, { f: 1047, t: 0.42, d: 0.8, v: 0.24 });
        tone(c, { f: 2093, t: 0.42, d: 0.4, v: 0.04 });
      },
      // 사이렌 (재난 경보)
      alarm(c) {
        for (let i = 0; i < 6; i++) tone(c, { f: i % 2 ? 660 : 880, type: "square", t: i * 0.22, d: 0.2, v: 0.09 });
      },
      // 이동한 화면의 항목 위에서 한 번 더 팡
      burst(c) {
        tone(c, { f: 500, f2: 1500, d: 0.08, v: 0.2 });
        noise(c, { d: 0.06, v: 0.14, freq: 4000 });
      },
      thud(c) { tone(c, { f: 180, f2: 90, d: 0.18, v: 0.25 }); },
    };
    return {
      play(name) {
        if (!S.sound) return;
        try { const c = get(); if (c && master) RECIPES[name]?.(c); } catch {}
      },
    };
  })();
  const SOUND_OF = { "🚌": "dingdong", "🍽️": "dingdong", "🏛️": "dingdong", "🏟️": "dingdong" };

  // 이벤트 팝업: 팡 하고 튀어나와 5초 동안 유지 → (자동 이동 ON) 해당 화면으로 이동
  const POP_MS = 5000;
  const PARTY = ["#1f6feb", "#ffb020", "#1e9e55", "#ff5d8f", "#7b5cd6", "#35c4e0"];
  const particles = (n, min, max, colors) => Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.3, r = min + Math.random() * (max - min);
    return `<i style="--dx:${(Math.cos(a) * r).toFixed(0)}px;--dy:${(Math.sin(a) * r).toFixed(0)}px;--c:${colors[i % colors.length]};--d:${(Math.random() * 0.15).toFixed(2)}s"></i>`;
  }).join("");

  function showBanner(ev) {
    current = ev;
    clearTimeout(bannerTimer);
    const auto = S.autoJump && !busy();
    const layer = $("#banner");
    layer.innerHTML = `<div class="pop ${ev.danger ? "danger" : ""}">
        <div class="pop-ico"><span class="ring"></span><span class="ring r2"></span><span class="em">${ev.icon}</span>
          ${ev.danger ? "" : `<div class="burst">${particles(18, 70, 130, PARTY)}</div>`}</div>
        <b class="t">${esc(ev.title)}</b><div class="body">${esc(ev.body)}</div>
        <div class="acts"><button class="btn" data-act="bannerGo">${esc(ev.cta || "바로가기")}</button>
          <button class="btn gray" data-act="bannerClose">닫기</button></div>
        <div class="hint">${auto ? "5초 뒤 해당 화면으로 이동해요" : "5초 뒤 닫혀요 · 🔔에서 다시 볼 수 있어요"}</div>
      </div>`;
    // 애니메이션을 처음부터 다시 재생
    layer.classList.remove("show"); void layer.offsetWidth; layer.classList.add("show");
    try { navigator.vibrate?.(ev.danger ? [200, 100, 200, 100, 200] : [40, 60, 40]); } catch {}
    SFX.play(ev.danger ? "alarm" : SOUND_OF[ev.icon] || "party");
    bannerTimer = setTimeout(() => { if (auto && !busy()) jump(ev.target); else hideBanner(); }, POP_MS);
  }
  function hideBanner() { clearTimeout(bannerTimer); $("#banner").classList.remove("show"); current = null; }
  $("#banner").addEventListener("click", (e) => { if (e.target.id === "banner") hideBanner(); });

  // 이동한 화면의 대상 항목 위에서 한 번 더 팡
  function burstAt(el, danger) {
    const phone = $(".phone"), pr = phone.getBoundingClientRect(), er = el.getBoundingClientRect();
    const fx = document.createElement("div");
    fx.className = "burst-fx";
    fx.style.left = `${er.left - pr.left + er.width / 2}px`;
    fx.style.top = `${er.top - pr.top + er.height / 2}px`;
    fx.innerHTML = particles(14, 40, Math.min(150, er.width / 2 + 30), danger ? ["#c62f2f", "#ff8a7a"] : PARTY);
    phone.appendChild(fx);
    setTimeout(() => fx.remove(), 1200);
    SFX.play(danger ? "thud" : "burst");
  }

  function jump(t) {
    hideBanner();
    closeSheet();
    if (t.reset) Object.assign(UI, t.reset);
    if (t.facDate) Object.assign(UI.facDate, t.facDate);
    go(t.tab);
    unread = 0; updateBell();
    if (t.open === "wallet") walletSheet();
    requestAnimationFrame(() => {
      if (t.open) { const m = $("#sheet [data-focus=money]")?.closest(".card"); if (m) { m.classList.remove("flash"); void m.offsetWidth; m.classList.add("flash"); } return; }
      const el = view.querySelector(`[data-focus="${CSS.escape(t.focus)}"]`);
      if (!el) return;
      // 바깥 프레임은 고정한 채 본문 영역만 스크롤
      const er = el.getBoundingClientRect(), vr = view.getBoundingClientRect();
      view.scrollTo({ top: view.scrollTop + er.top - vr.top - (view.clientHeight - er.height) / 2, behavior: "smooth" });
      el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
      setTimeout(() => { if (el.isConnected) burstAt(el, t.tab === "safety"); }, 450); // 스크롤이 끝난 뒤
    });
  }

  // 데모용 이벤트 생성기 (실서비스: 서버 푸시/웹소켓으로 수신)
  const GEN = {
    coupon() {
      const st = pick(allStores());
      const c = { id: "LC" + Date.now(), storeId: st.id, cat: st.cat, live: true, until: today(), left: rand(5, 20),
        title: pick(["전 메뉴 20% 할인", "음료 무료 사이즈업", "2인 방문 시 1인 50%", "지금 방문 시 사은품 증정"]),
        desc: "⚡ 10분 한정 타임쿠폰", expires: Date.now() + 10 * 60e3 };
      live.coupons.unshift(c);
      emit({ icon: "⚡", title: `${st.name} 타임쿠폰 도착`, body: `${c.title} · ${fmtDist(dist(st))} · 10분 한정 ${c.left}장`, cta: "쿠폰 받으러 가기",
        target: { tab: "benefit", reset: { benefitSeg: "coupon", couponCat: "전체" }, focus: `coupon-${c.id}` } });
    },
    parking() {
      const p = pick(D.parking), n = rand(8, 40);
      live.parkBoost[p.id] = { n, until: Date.now() + 3 * 60e3 };
      emit({ icon: "🅿️", title: `${p.name} 자리가 생겼어요`, body: `방금 ${n}면 출차 · 지금 ${parkFree(p)}면 주차 가능 · ${fmtDist(dist(p))}`, cta: "주차장 보기",
        target: { tab: "parking", reset: { parkFilter: "전체" }, focus: `park-${p.id}` } });
    },
    sale() {
      const base = pick(D.events);
      const e = { id: "LE" + Date.now(), place: base.place, x: base.x, y: base.y, tag: "타임세일", live: true,
        title: `타임세일: ${pick(["식품관 30% 할인", "화장품 1+1", "아웃도어 최대 60%", "주방용품 반값"])}`,
        desc: `지금부터 30분간 · 선착순 ${rand(30, 100)}명 (앱 사전예약 시 우선 입장)`, start: today(), end: today(), expires: Date.now() + 30 * 60e3 };
      live.events.unshift(e);
      emit({ icon: "🛍️", title: `${e.place} 타임세일 시작`, body: e.title.replace("타임세일: ", "") + " · 30분 한정", cta: "행사 보기",
        target: { tab: "benefit", reset: { benefitSeg: "event" }, focus: `event-${e.id}` } });
    },
    bus() {
      const stops = busStops().filter((b) => b.routes.length);
      const stop = stops.find((b) => S.favStops.includes(b.id)) || [...stops].sort(byDist)[0];
      if (!stop) return;
      const r = [...stop.routes].sort((a, b) => etaSec(a) - etaSec(b))[0];
      const s = etaSec(r);
      emit({ icon: "🚌", title: s < 60 ? `${r.no}번 버스 곧 도착` : `${r.no}번 ${fmtEta(s)} 후 도착`, body: `${S.favStops.includes(stop.id) ? "즐겨찾는 " : ""}${stop.name} 정류장 · ${routeDesc(r)}${r.crowd ? ` · 혼잡도 ${r.crowd}` : ""}`, cta: "도착 정보 보기",
        target: { tab: "bus", focus: `bus-${stop.id}|${r.no}` } });
    },
  };
  // 재난 경보: 가장 가까운 해당 유형 대피소로 이동해 강조
  GEN.disaster = (kind) => {
    const k = kind || pick(Object.keys(D.disasters)), g = D.disasters[k];
    live.alert = { kind: k, ...g, at: Date.now(), expires: Date.now() + 15 * 60e3 };
    const near = D.shelters.filter((s) => s.type === g.shelter).sort(byDist)[0];
    emit({ icon: "🚨", danger: true, title: `[${g.level}] ${D.user.district} 일대`, body: `${g.msg} 가까운 대피소: ${near.name} (${fmtDist(dist(near))})`,
      cta: "대피소·행동요령 보기", target: { tab: "safety", reset: { shelterType: g.shelter }, focus: `shelter-${near.id}` } });
  };
  // 공공시설 취소표: 알림 등록한 시간 우선, 없으면 마감된 아무 시간
  GEN.cancel = () => {
    const full = [];
    D.facilities.forEach((f) => [0, 1, 2].forEach((o) => f.times.forEach((t) => { if (slotState(f, dayStr(o), t) === "full") full.push(slotKey(f.id, dayStr(o), t)); })));
    const watched = S.watches.filter((k) => full.includes(k));
    const k = pick(watched.length ? watched : full);
    if (!k) return;
    const [fid, d, t] = k.split("_"), f = facOf(fid);
    S.freed.push(k); S.watches = S.watches.filter((x) => x !== k); save();
    emit({ icon: "🏟️", title: `${f.name} 취소표 발생`, body: `${dayLabel(d)} ${t} · ${watched.length ? "알림 등록하신 시간이에요! " : ""}먼저 예약하는 분이 이용할 수 있어요`,
      cta: "바로 예약하기", target: { tab: "civil", reset: { civilSeg: "facility" }, facDate: { [fid]: d }, focus: `slot-${k}` } });
  };
  const ORDER = ["coupon", "disaster", "parking", "cancel", "sale", "bus"];
  let genIdx = 0;
  (function loop(delay) {
    setTimeout(() => {
      if (!document.hidden && !current) GEN[ORDER[genIdx++ % ORDER.length]]();
      loop(rand(30, 50) * 1000);
    }, delay);
  })(12000);

  function feedSheet() {
    unread = 0; updateBell();
    openSheet(`<h2>🔔 실시간 알림</h2><div class="muted">이벤트가 생기면 해당 화면으로 바로 이동해요</div>
      <label class="row card" style="margin-top:12px;cursor:pointer"><span class="grow"><b>자동 이동</b><div class="muted">팝업 5초 후 해당 화면으로 이동 (입력 중에는 이동 안 함)</div></span>
        <input type="checkbox" id="autoJump" ${S.autoJump ? "checked" : ""} style="width:22px;height:22px" /></label>
      <label class="row card" style="cursor:pointer"><span class="grow"><b>효과음</b><div class="muted">팝업이 뜰 때 소리로 알려요 (휴대폰 무음 모드에서는 안 들릴 수 있어요)</div></span>
        <input type="checkbox" id="soundOn" ${S.sound ? "checked" : ""} style="width:22px;height:22px" /></label>
      <div class="demo" style="margin-bottom:4px">
        <button class="btn sm gray" data-act="sfx" data-v="party">🎉 팡 소리</button>
        <button class="btn sm gray" data-act="sfx" data-v="dingdong">🔔 딩동</button>
        <button class="btn sm gray" data-act="sfx" data-v="alarm">🚨 사이렌</button>
      </div>
      <div class="sec-title"><h2>이벤트 바로 발생시키기 (데모)</h2></div>
      <div class="demo">
        <button class="btn sm ghost" data-act="demo" data-v="coupon">⚡ 타임쿠폰</button>
        <button class="btn sm ghost" data-act="demo" data-v="parking">🅿️ 주차 자리</button>
        <button class="btn sm ghost" data-act="demo" data-v="sale">🛍️ 타임세일</button>
        <button class="btn sm ghost" data-act="demo" data-v="bus">🚌 버스 도착</button>
        <button class="btn sm ghost" data-act="demo" data-v="wait">🍽️ 줄서기 차례</button>
        <button class="btn sm ghost" data-act="demo" data-v="report">🏛️ 민원 처리</button>
        <button class="btn sm ghost" data-act="demo" data-v="disaster">🚨 재난 경보</button>
        <button class="btn sm ghost" data-act="demo" data-v="cancel">🏟️ 취소표</button>
        <button class="btn sm ghost" data-act="demo" data-v="lowmoney">💳 잔액 부족</button>
      </div>
      <div class="sec-title"><h2>지난 알림</h2></div>
      <div>${feed.length ? feed.map((f, i) => `<div class="feed-item" data-act="feed" data-id="${i}"><span class="ico">${f.icon}</span>
        <span class="grow"><b>${esc(f.title)}</b><div class="muted">${esc(f.body)}</div><div class="muted" style="font-size:11px">${new Date(f.at).toLocaleTimeString("ko-KR")}</div></span><span class="muted">›</span></div>`).join("")
        : `<div class="empty">아직 알림이 없어요. 잠시 기다리거나 위 데모 버튼을 눌러 보세요.</div>`}</div>`);
  }
  function notify(title, body) {
    try {
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      // 안드로이드 Chrome과 설치된 앱은 서비스 워커를 통해서만 알림을 띄울 수 있음
      if (swReg) swReg.showNotification(title, { body, icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: "smartcity", renotify: true });
      else new Notification(title, { body });
    } catch {}
  }
  setInterval(tick, 1000);
  setInterval(() => { if (UI.tab === "parking" || UI.tab === "home") render(); }, 30000);

  // ---------- 이벤트 위임 ----------
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-act]");
    if (!t) return;
    const { act, id, v, k } = t.dataset;
    if (act !== "tab") e.stopPropagation();
    switch (act) {
      case "tab": closeSheet(); go(v); break;
      case "seg": UI[k] = v; render(); break;
      case "benefitSeg": UI.benefitSeg = v; go("benefit"); break;
      case "stop": stopSheet(id); break;
      case "store": if (id && storeOf(id)) storeSheet(id); break;
      case "park": parkSheet(id); break;
      case "rest": restSheet(id); break;
      case "event": closeSheet(); UI.benefitSeg = "event"; go("benefit"); break;
      case "doc": docSheet(id); break;
      case "favStop":
        S.favStops = S.favStops.includes(id) ? S.favStops.filter((x) => x !== id) : [...S.favStops, id];
        save(); render(); break;
      case "alarm":
        if (alarms[id]) { delete alarms[id]; toast("도착 알림을 껐어요"); }
        else {
          alarms[id] = { fired: false };
          toast("도착 2분 전에 알려드릴게요");
          try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {}); } catch {}
        }
        if ($("#sheetBg").classList.contains("show")) stopSheet(id.split("|")[0]);
        render(); break;
      case "getCoupon": {
        if (couponState(id) !== "none") { useCouponSheet(id); break; }
        const c = couponById(id);
        if (c.left <= 0) { toast("쿠폰이 모두 소진됐어요"); break; }
        c.left--; S.myCoupons.push({ id, used: false, at: Date.now() });
        save(); toast("쿠폰함에 담았어요 🎟️"); refresh(); break;
      }
      case "useCoupon": useCouponSheet(id); break;
      case "confirmUse": {
        const m = S.myCoupons.find((x) => x.id === id);
        if (m) m.used = true;
        save(); closeSheet(); toast("쿠폰 사용이 완료됐어요"); render(); break;
      }
      case "eventFav":
        S.eventFav = S.eventFav.includes(id) ? S.eventFav.filter((x) => x !== id) : [...S.eventFav, id];
        save(); toast(S.eventFav.includes(id) ? "관심 행사로 등록했어요. 시작 전 알려드릴게요" : "관심 행사에서 뺐어요"); render(); break;
      case "reserve": S.reservations.push(id); save(); toast("예약 완료! 쿠폰함에서 확인하세요"); render(); break;
      case "waitlist":
        if (!live.waits.some((w) => w.id === id)) live.waits.push({ id, due: Date.now() + 40000 });
        toast("원격 줄서기 등록 완료. 입장 차례에 알림을 보내드려요"); closeSheet(); render(); break;
      case "bannerGo": if (current) jump(current.target); break;
      case "bannerClose": hideBanner(); break;
      case "feed": jump(feed[+id].target); break;
      case "demo":
        closeSheet();
        if (v === "wait") {
          const r = D.restaurants.find(isOpen) || D.restaurants[0];
          const w = live.waits.find((x) => x.id === r.id);
          if (w) { w.ready = false; w.due = Date.now(); } else live.waits.push({ id: r.id, due: Date.now() });
        } else if (v === "report") {
          if (!S.reports.length) S.reports.unshift({ type: "가로등 고장", loc: `${D.user.district} 시청로 12`, body: "가로등이 깜박거려요", photo: false, at: Date.now() - 5 * 60e3 });
          else { S.reports[0].at = Math.min(S.reports[0].at, Date.now() - 5 * 60e3); S.reports[0].notified = false; }
          save();
        } else if (v === "lowmoney") {
          emit({ icon: "💳", title: `${D.money.name} 잔액이 ${won(S.money)} 남았어요`, body: `지금 충전하면 ${D.money.chargeBonus * 100}% 추가 적립돼요`, cta: "충전하러 가기",
            target: { tab: UI.tab, focus: "none", open: "wallet" } });
        } else GEN[v]();
        tick(); break;
      // 지역화폐
      case "wallet": walletSheet(); break;
      case "charge": {
        const a = +v, bonus = Math.round(a * D.money.chargeBonus);
        S.money += a + bonus; addTx({ type: "charge", title: `충전 (+${won(bonus)} 적립)`, amount: a + bonus });
        save(); walletSheet(); toast(`${won(a)} 충전 + ${won(bonus)} 추가 적립됐어요`); render(); break;
      }
      case "pay": paySheet(id, v); break;
      // 공공시설 예약
      case "civilSeg": UI.civilSeg = v; go("civil"); break;
      case "facDate": UI.facDate[id] = v; render(); break;
      case "facGo": closeSheet(); jump({ tab: "civil", reset: { civilSeg: "facility" }, focus: `fac-${id}` }); break;
      case "slot": slotClick(id); break;
      case "book": book(id); break;
      case "cancelBook": cancelBook(id); break;
      // 안전
      case "shelterRoute": shelterRoute(id); break;
      case "guide": guideSheet(v); break;
      case "shelterType": closeSheet(); UI.shelterType = v; go("safety"); break;
      case "walkStart": UI.safeWalk = { start: Date.now() }; toast("안심귀가를 시작했어요. 보호자에게 위치를 공유합니다"); render(); break;
      case "walkEnd": UI.safeWalk = null; toast("안전하게 도착했어요. 보호자에게 알렸습니다"); render(); break;
      case "sos":
        openSheet(`<div style="text-align:center"><div style="font-size:52px">🆘</div><h2>비상벨을 울릴까요?</h2>
          <div class="muted" style="margin:6px 0 16px">112 신고, 가까운 CCTV 관제센터 연결, 보호자 문자 발송이 동시에 진행돼요 (데모에서는 실제로 신고되지 않아요)</div></div>
          <button class="btn block sos" data-act="sosGo">비상벨 울리기</button><button class="btn block gray" style="margin-top:8px" data-act="close">취소</button>`);
        break;
      case "sosGo": closeSheet(); toast("🚨 관제센터에 연결됐어요. 주변 CCTV가 현재 위치를 비추고 있어요 (데모)"); break;
      case "close": closeSheet(); break;
      case "busSetup": busSetupSheet(); break;
      case "busRefresh": busRefresh(true); break;
      case "busOff":
        S.busLive = { ...S.busLive, key: "" }; save();
        busReset("off");
        closeSheet(); render(); toast("실시간 연결을 끊고 인증키를 지웠어요"); break;
      case "install":
        if (INSTALL.prompt) {
          const p = INSTALL.prompt; INSTALL.prompt = null;
          p.prompt();
          p.userChoice.then((r) => { if (r.outcome !== "accepted") toast("나중에 홈 화면 카드에서 다시 설치할 수 있어요"); render(); }).catch(() => {});
        } else installSheet();
        break;
      case "installHide": S.installHidden = true; save(); render(); toast("설치 안내를 숨겼어요"); break;
      case "sfx": if (!S.sound) toast("효과음이 꺼져 있어요. 위에서 켜 주세요"); SFX.play(v); break;
      case "route": toast(`'${id}' 길찾기를 지도 앱으로 연결합니다 (데모)`); break;
      case "toastMsg": toast(v); break;
      case "report": closeSheet(); UI.civilSeg = "report"; UI.reportType = D.civil.reportTypes.includes(v) ? v : "기타"; UI.reportLoc = t.dataset.loc || ""; go("civil"); break;
      case "myLoc": $("#reportForm [name=loc]").value = `${D.user.district} 현재 위치 (GPS 37.5665, 126.9780)`; break;
    }
  });

  function refresh() { // 시트가 열려있으면 시트 유지, 본문만 갱신
    const open = $("#sheetBg").classList.contains("show");
    render();
    if (open) closeSheet();
  }

  document.addEventListener("input", (e) => {
    if (e.target.id === "q") { UI.query = e.target.value; $("#searchResult").innerHTML = searchResult(UI.query); }
    if (e.target.form?.id === "payForm" && e.target.name === "amount") updatePay(false);
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "openOnly") { UI.openOnly = e.target.checked; render(); }
    if (e.target.form?.id === "payForm") updatePay(e.target.name === "store");
    if (e.target.id === "soundOn") { S.sound = e.target.checked; save(); if (S.sound) SFX.play("burst"); toast(S.sound ? "효과음을 켰어요" : "효과음을 껐어요"); }
    if (e.target.id === "autoJump") { S.autoJump = e.target.checked; save(); toast(S.autoJump ? "자동 이동을 켰어요" : "자동 이동을 껐어요 (배너만 표시)"); }
  });
  document.addEventListener("submit", (e) => {
    if (e.target.id === "payForm") { e.preventDefault(); return doPay(); }
    if (e.target.id === "busForm") {
      e.preventDefault();
      const f = new FormData(e.target);
      S.busLive = { key: String(f.get("key")).trim(), where: f.get("where") }; save();
      busReset("loading");
      closeSheet(); go("bus"); busRefresh(true);
      return;
    }
    if (e.target.id !== "reportForm") return;
    e.preventDefault();
    const f = new FormData(e.target);
    S.reports.unshift({ type: f.get("type"), loc: f.get("loc"), body: f.get("body"), photo: !!(f.get("photo") && f.get("photo").size), at: Date.now() });
    save(); UI.civilSeg = "mine"; UI.reportLoc = ""; toast("신고가 접수됐어요. 처리 상황을 알려드릴게요"); render();
  });

  $("#tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) go(b.dataset.tab); });
  $("#walletBtn").addEventListener("click", walletSheet);
  $("#ownerBtn").addEventListener("click", ownerSheet);
  $("#bellBtn").addEventListener("click", feedSheet);
  // 이미 처리 완료된 예전 신고는 다시 알리지 않음
  S.reports.forEach((rp) => { if (reportStatus(rp)[0] === "처리완료") rp.notified = true; });

  // ---------- 설치형 웹앱(PWA) ----------
  var swReg = null; // notify()에서 사용
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    try { navigator.serviceWorker.register("sw.js").then((r) => { swReg = r; }).catch(() => {}); } catch {}
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    INSTALL.prompt = e;
    if (UI.tab === "home") render();
  });
  window.addEventListener("appinstalled", () => {
    INSTALL.prompt = null; S.installHidden = true; save();
    toast("설치 완료! 홈 화면의 '우리동네' 아이콘으로 열어 보세요");
    if (UI.tab === "home") render();
  });

  // 홈 화면 바로가기(manifest shortcuts)로 열었을 때 해당 탭으로 시작
  const startTab = new URLSearchParams(location.search).get("tab");

  updateWallet();
  go(TITLES[startTab] ? startTab : "home");
  if (liveOn()) busRefresh(true);
})();
