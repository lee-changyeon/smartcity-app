/* 실시간 버스 도착 정보: 국토교통부 TAGO 오픈API (공공데이터포털 apis.data.go.kr)
 * - 버스정류소정보: 좌표 기반 근접 정류소 목록 (getCrdntPrxmtSttnList)
 * - 버스도착정보: 정류소별 도착 예정 정보 목록 (getSttnAcctoArvlPrearngeInfoList)
 * 브라우저에서 직접 호출 가능 (공공데이터포털이 CORS 허용).
 * 인증키는 코드에 넣지 않고, 이용자가 앱 설정에서 입력해 그 기기에만 저장한다.
 * 참고: 서울특별시는 TAGO가 아닌 서울시 자체 API로 제공되어 이 방식으로는 조회되지 않을 수 있다.
 */
(() => {
  const BASE = "https://apis.data.go.kr/1613000";

  // 공공데이터포털 오류 코드 → 이용자용 안내
  const ERR = {
    "01": "공공데이터포털 서버 오류예요. 잠시 후 다시 시도해 주세요.",
    "04": "공공데이터포털 서버 오류예요. 잠시 후 다시 시도해 주세요.",
    10: "요청 값이 잘못됐어요.",
    12: "해당 오픈API 서비스가 없거나 폐기됐어요.",
    20: "이 인증키로 해당 서비스 사용이 허가되지 않았어요. 활용신청을 확인해 주세요.",
    22: "오늘 호출 가능 횟수를 모두 썼어요. 내일 다시 시도하거나 운영계정을 신청해 주세요.",
    30: "등록되지 않은 인증키예요. 키를 다시 확인해 주세요. (발급 직후라면 1~2시간 뒤 사용 가능)",
    31: "기한이 만료된 인증키예요.",
    32: "등록되지 않은 도메인/IP예요.",
  };

  class TagoError extends Error {
    constructor(msg, code) { super(msg); this.code = code; }
  }

  // 인코딩 키(%2B 등 포함)를 붙여 넣어도 동작하도록 정규화
  function normKey(key) {
    const k = String(key || "").trim();
    if (!k) throw new TagoError("인증키가 없어요.", "nokey");
    try { return k.includes("%") ? decodeURIComponent(k) : k; } catch { return k; }
  }

  async function call(path, params, key) {
    const q = new URLSearchParams({ ...params, _type: "json" });
    const url = `${BASE}/${path}?serviceKey=${encodeURIComponent(normKey(key))}&${q}`;
    let res, text;
    try {
      res = await fetch(url, { cache: "no-store" });
      text = await res.text();
    } catch {
      throw new TagoError("인터넷 연결을 확인해 주세요.", "network");
    }
    // 오류는 JSON 또는 XML로 올 수 있음
    if (text.trim().startsWith("<")) {
      const doc = new DOMParser().parseFromString(text, "text/xml");
      const code = doc.querySelector("returnReasonCode, resultCode")?.textContent?.trim();
      const msg = doc.querySelector("returnAuthMsg, resultMsg")?.textContent?.trim();
      if (code && code !== "00") throw new TagoError(ERR[code] || msg || "알 수 없는 오류", code);
    }
    let json;
    try { json = JSON.parse(text); } catch { throw new TagoError("응답을 읽을 수 없어요.", "parse"); }
    const svc = json.OpenAPI_ServiceResponse?.cmmMsgHeader;
    if (svc) throw new TagoError(ERR[svc.returnReasonCode] || svc.returnAuthMsg || "알 수 없는 오류", svc.returnReasonCode);
    const head = json.response?.header;
    if (head && head.resultCode !== "00") throw new TagoError(ERR[head.resultCode] || head.resultMsg, head.resultCode);
    const items = json.response?.body?.items;
    if (!items || !items.item) return []; // 결과 없음: items가 빈 문자열로 옴
    return Array.isArray(items.item) ? items.item : [items.item];
  }

  // 두 좌표 사이 거리(m)
  function meters(lat1, lng1, lat2, lng2) {
    const R = 6371000, r = Math.PI / 180;
    const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
    return Math.round(2 * R * Math.asin(Math.sqrt(a)));
  }

  // routetp 문자열 → 앱의 노선 색 구분
  function routeType(tp = "") {
    if (/간선/.test(tp)) return "간선";
    if (/지선/.test(tp)) return "지선";
    if (/광역|좌석|직행|급행/.test(tp)) return "광역";
    if (/마을/.test(tp)) return "마을";
    if (/심야/.test(tp)) return "심야";
    return "일반";
  }

  async function nearbyStops(key, lat, lng) {
    const items = await call("BusSttnInfoInqireService/getCrdntPrxmtSttnList",
      { gpsLati: lat, gpsLong: lng, numOfRows: 30, pageNo: 1 }, key);
    return items.map((s) => ({
      id: String(s.nodeid),
      cityCode: String(s.citycode),
      name: String(s.nodenm),
      code: s.nodeno != null && s.nodeno !== "" ? String(s.nodeno) : "",
      lat: +s.gpslati,
      lng: +s.gpslong,
      meters: meters(lat, lng, +s.gpslati, +s.gpslong),
    })).sort((a, b) => a.meters - b.meters);
  }

  // 같은 노선의 여러 차량을 묶어 이번 차·다음 차로 정리
  async function arrivals(key, cityCode, nodeId) {
    const items = await call("ArvlInfoInqireService/getSttnAcctoArvlPrearngeInfoList",
      { cityCode, nodeId, numOfRows: 100, pageNo: 1 }, key);
    const byRoute = new Map();
    for (const it of items) {
      const rid = String(it.routeid ?? it.routeno);
      if (!byRoute.has(rid)) byRoute.set(rid, []);
      byRoute.get(rid).push(it);
    }
    const now = Date.now();
    return [...byRoute.values()].map((list) => {
      list.sort((a, b) => +a.arrtime - +b.arrtime);
      const [a, b] = list;
      return {
        id: String(a.routeid ?? a.routeno),
        no: String(a.routeno),
        type: routeType(String(a.routetp || "")),
        typeLabel: String(a.routetp || "버스"),
        lowFloor: /저상/.test(String(a.vehicletp || "")),
        left: +a.arrprevstationcnt || 0,
        eta: +a.arrtime || 0,
        nextEta: b ? +b.arrtime : null,
        at: now,
        live: true,
      };
    }).sort((x, y) => x.eta - y.eta);
  }

  window.TagoBus = { nearbyStops, arrivals, meters, TagoError };
})();
