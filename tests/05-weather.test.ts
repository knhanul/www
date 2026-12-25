// 04단계: 홈의 날씨 요약. 날씨 서비스에 문제가 있어도 홈은 정상으로 열린다
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { sampleNow, startFakeWeather } from "../dev/fake-weather.ts";
import { loadConfig } from "../src/config.ts";
import { createWeather, readWeather } from "../src/content/weather.ts";
import { weatherScene } from "../src/views/scenes.ts";
import { startTestApp } from "./support/harness.ts";

const weather = await startFakeWeather();
after(() => weather.close());
const t = await startTestApp({ env: { WEATHER_API_URL: weather.url } });
const guest = t.browser();
const block = (html: string) => /<h2>오늘의 날씨와 시장<\/h2>[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
const NOON = Date.parse("2026-12-25T12:20:00+09:00");

describe("홈의 날씨 요약", () => {
  it("관측 시각과 출처를 함께 보여 주고, 다시 열 때 매번 물어보지 않는다", async () => {
    const html = block(await guest.text("/"));
    assert.match(html, /서울 · 눈날림<\/p>\s*<p class="temp">−3\.2°/);
    assert.match(html, /scenes\/weather-snow\.svg/);
    assert.match(html, /최근 10년 이맘때 평균보다 2\.4° 낮습니다/);
    assert.match(html, /오늘 예보 <\/span><span>최저 −7\.0°<\/span><span>최고 1\.0°/);
    assert.match(html, /\d{2}:00 관측/);
    assert.match(html, /기상청/);
    // 스톡은 공개 자료가 없으므로 바로가기만 있다
    assert.match(html, /이야기가 있는 스톡/);
    await guest.text("/");
    assert.deepEqual(weather.requests.filter((u) => u.includes("/rt/")).sort(), ["/api/rt/now?station=108", "/api/rt/similar?station=108&day=today", "/api/rt/stories?station=108"]);
  });
  it("운영자가 지점을 바꾼다", async () => {
    const admin = t.browser();
    await admin.login("admin");
    await admin.post("/admin/home", { block: "today", on: "today", station: "184" });
    assert.match(block(await guest.text("/")), /제주/);
    await admin.post("/admin/home", { block: "today", on: "today", station: "../x" });
    assert.match(block(await guest.text("/")), /서울/);
  });
});

describe("날씨를 믿을 수 없을 때", () => {
  const bad: Record<string, (b: any) => void> = {
    "늦어진 관측": (b) => (b.current.freshness.state = "stale"),
    "관측 없음": (b) => (b.current = { freshness: { state: "none" }, values: null }),
    "두 시간 넘은 관측": (b) => (b.current.time = "2026-12-25 10:00:00"),
    "어제 관측": (b) => (b.current.time = "2026-12-24 12:00:00"),
    "예보값": (b) => (b.current.kind = "fcst"),
    "기온 없음": (b) => (b.current.values.ta = null),
    "말이 안 되는 기온": (b) => (b.current.values.ta = 999),
    "다른 지점": (b) => (b.station.id = "159"),
    "실패 응답": (b) => (b.ok = false),
  };
  for (const [name, change] of Object.entries(bad)) {
    it(`${name}은 지금 날씨로 쓰지 않는다`, () => {
      const b = sampleNow("108", "서울", NOON);
      assert.equal(readWeather(b, "108", NOON)?.temp, -3.2);
      change(b);
      assert.equal(readWeather(b, "108", NOON), null);
    });
  }
  it("일부 값이 없으면 그 부분만 뺀다", () => {
    const b = sampleNow("108", "서울", NOON);
    Object.assign(b.current, { compare: { ta: null } });
    b.day.min.value = null;
    b.current.values.pty = "<b>비</b>";
    assert.deepEqual({ ...readWeather(b, "108", NOON), at: 0 }, { station: "서울", at: 0, temp: -3.2, rain: null, max: 1, min: null, diff: null });
    assert.equal(readWeather(null, "108", NOON), null);
  });
  const failures: Record<string, NonNullable<typeof weather.respond>> = {
    "오류 응답": (_q, r) => r.writeHead(500).end("x"),
    "JSON 이 아님": (_q, r) => r.writeHead(200).end("<html>"),
    "다른 곳으로 보냄": (_q, r) => r.writeHead(302, { location: "http://127.0.0.1:1/" }).end(),
    "응답 없음": () => {},
  };
  for (const [name, respond] of Object.entries(failures)) {
    it(`${name}: 홈은 바로가기만 남기고 바로 열린다`, async () => {
      weather.respond = respond;
      t.ctx.weather = createWeather(weather.url);
      const start = Date.now();
      const html = await guest.text("/");
      assert.ok(Date.now() - start < 2500, `${Date.now() - start}ms`);
      assert.match(block(html), /이야기가 있는 날씨/);
      assert.doesNotMatch(block(html), /관측<|°/);
      const again = Date.now();
      await guest.text("/");
      assert.ok(Date.now() - again < 500);
    });
  }
  it("주소 설정이 틀리면 시작하지 않고, off 면 요청하지 않는다", async () => {
    assert.throws(() => loadConfig({ DATABASE_URL: "x", WEATHER_API_URL: "ftp://x" }), /WEATHER_API_URL/);
    assert.equal(loadConfig({ DATABASE_URL: "x", WEATHER_API_URL: "off" }).weatherUrl, null);
    assert.equal(await createWeather(null).get("108"), null);
  });
});

describe("날씨 그림", () => {
  it("비와 눈은 관측에 있을 때만 그리고, 관측이 없으면 낮과 밤만 나눈다", () => {
    const w = (rain: string | null) => ({ station: "서울", at: new Date(NOON), temp: 1, rain, max: null, min: null, diff: null });
    const night = new Date("2026-12-25T21:00:00+09:00");
    assert.equal(weatherScene(w("비/눈"), night), "weather-snow");
    assert.equal(weatherScene(w("빗방울"), night), "weather-rain");
    assert.equal(weatherScene(w(null), new Date(NOON)), "weather-day");
    assert.equal(weatherScene(null, night), "weather-night");
  });
});
