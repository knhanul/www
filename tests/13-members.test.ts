// 사용자 관리: 권한, 조회, 처리 뒤 포탈 로그인 끊기, 누니 ID 가 거절하거나 연결되지 않은 경우
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { USERS } from "../dev/fake-nuni-id.ts";
import { startTestApp } from "./support/harness.ts";

const t = await startTestApp();
const api = t.id.members;
const admin = t.browser();
await admin.login("admin");
const at = (who: keyof typeof USERS, rest = "") => `/admin/users/${USERS[who]!.sub}${rest}`;
const posts = () => api.requests.filter((r) => r.method === "POST");
beforeEach(() => {
  api.requests.length = 0;
  api.failWith = null;
});

describe("사용자 관리", () => {
  it("전체 관리자만 쓸 수 있고, 다른 사람의 요청은 누니 ID 로 가지 않는다", async () => {
    assert.equal((await t.browser().req("/admin/users")).status, 303);
    for (const who of ["brand", "writer", "member"] as const) {
      const b = t.browser();
      await b.login(who);
      for (const p of ["/admin/users", "/admin/users/stats", at("member")]) assert.equal((await b.req(p)).status, 403, `${who} ${p}`);
      for (const p of ["/suspend", "/unsuspend", "/logout", "/role"]) assert.equal((await b.post(at("member2", p), { reason: "x" })).status, 403, `${who} ${p}`);
    }
    assert.equal((await admin.post(at("member", "/suspend"), { reason: "x" }, { csrf: "wrong" })).status, 403);
    assert.deepEqual(api.requests, []);
  });
  it("찾은 조건을 넘기고 목록, 상세, 현황을 보여 준다", async () => {
    const list = await admin.text("/admin/users?q=산책&status=active&app=client:nuni-www-web");
    assert.match(list, /누니 ID 회원 1명/);
    assert.match(list, /산책하는사람/);
    assert.match(list, /<option value="active" selected>/);
    assert.equal(new URLSearchParams(api.requests[0]!.path.split("?")[1]).get("q"), "산책");
    const detail = await admin.text(at("writer"));
    assert.match(detail, /글쓴이/);
    assert.match(detail, /누니 ID 2개, 포탈 1개/);
    assert.match(detail, /글 0개, 댓글 0개/);
    assert.match(await admin.text("/admin/users/stats"), /30일 동안 가입/);
    assert.equal((await admin.req("/admin/users/not-a-uuid")).status, 404);
    assert.equal((await admin.req("/admin/users/00000000-0000-7000-8000-00000000ffff")).status, 404);
  });
  it("정지하면 포탈에서도 바로 로그아웃되고 기록이 남는다", async () => {
    const b = t.browser();
    await b.login("member");
    assert.equal((await b.req("/together/new")).status, 200);
    assert.equal((await admin.post(at("member", "/suspend"), { reason: "광고 도배" })).status, 303);
    assert.deepEqual(posts(), [{ method: "POST", path: `/users/${USERS.member!.sub}/suspend`, form: { reason: "광고 도배" } }]);
    assert.equal((await b.req("/together/new")).status, 303);
    const html = await admin.text(at("member"));
    assert.match(html, /정지 풀기/);
    assert.match(html, /광고 도배/);
    assert.match(await admin.text("/admin/users"), /회원 정지/);
    assert.equal((await admin.post(at("member", "/unsuspend"), { reason: "해제" })).status, 303);
    assert.match(await admin.text(at("member")), /정지하기/);
  });
  it("포탈 브랜드의 역할을 바꾸면 다시 로그인하게 하고, 다른 브랜드는 그대로 둔다", async () => {
    const b = t.browser();
    await b.login("member2");
    const form = { role: "staff", status: "active", reason: "글 작성" };
    assert.equal((await admin.post(at("member2", "/role"), { ...form, brand_id: "nuni-weather" })).status, 303);
    assert.match(await b.text("/about"), /로그아웃/);
    assert.equal((await admin.post(at("member2", "/role"), { ...form, brand_id: "nuni" })).status, 303);
    assert.deepEqual(posts().at(-1)!.form, { ...form, brand_id: "nuni" });
    assert.doesNotMatch(await b.text("/about"), /로그아웃/);
  });
  it("모든 기기에서 로그아웃시킨다", async () => {
    const b = t.browser();
    await b.login("writer2");
    assert.equal((await admin.post(at("writer2", "/logout"))).status, 303);
    assert.doesNotMatch(await b.text("/about"), /로그아웃/);
  });
  it("내 계정에는 아무것도 할 수 없다", async () => {
    assert.doesNotMatch(await admin.text(at("admin")), /정지하기|name="role"/);
    api.requests.length = 0;
    for (const p of ["/suspend", "/logout", "/role"]) assert.equal((await admin.post(at("admin", p), { reason: "x" })).status, 409, p);
    assert.deepEqual(posts(), []);
  });
  it("누니 ID 가 거절하면 이유를 보여 주고 포탈 로그인은 그대로 둔다", async () => {
    const b = t.browser();
    await b.login("brand");
    const r = await admin.post(at("brand", "/suspend"), { reason: " " });
    assert.equal(r.status, 409);
    assert.match(await r.text(), /사유를 적어 주세요/);
    assert.match(await b.text("/about"), /로그아웃/);
    api.failWith = { status: 401, error: "login_required" };
    const ended = await admin.req(at("brand"));
    assert.equal(ended.status, 409);
    assert.match(await ended.text(), /로그아웃한 뒤 다시 로그인/);
  });
  it("연결이 꺼져 있거나 누니 ID 가 멈춰도 포탈에 로그인한 사람과 기록은 보인다", async () => {
    api.failWith = { status: 404, error: "not_enabled" };
    const off = await admin.text("/admin/users");
    assert.match(off, /아직 켜지지 않았습니다/);
    assert.match(off, /포탈에 로그인한 사람/);
    assert.match(off, /최근 작업 기록/);
    await t.id.close();
    assert.match(await admin.text("/admin/users"), /응답하지 않습니다/);
    assert.equal((await admin.req(at("member"))).status, 503);
  });
});
