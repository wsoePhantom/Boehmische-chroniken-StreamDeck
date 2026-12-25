import test from "node:test";
import assert from "node:assert/strict";
import { parseDetail, parseListing, fetchPlayerCount } from "../dist/local-stats-test.mjs";

const address = "boehmische-chroniken.de:7777";
function row(addr = address, count = "14/2000") {
  return `<tr data-server><td>Server</td><td>${count}</td><td><code data-field="address">${addr}</code><button>Copy</button></td></tr>`;
}
function detail(count = "14 / 2000", addr = address) {
  return `<dl><div><dt>Level</dt><dd>Kuttenberg</dd></div><div><dt>Players</dt><dd>${count}</dd></div></dl><code>${addr}</code>`;
}
test("reads exact hostname from current list markup, with another server and Copy button", () => {
  assert.deepEqual(parseListing(row("other.example:7777", "99/100") + row(address, '<span data-field="players">14</span>/<span data-field="maxPlayers">2000</span>')), { players: 14, maximum: 2000 });
});
test("rejects old IP, lookalike address and description-only mention", () => {
  for (const addr of ["45.132.88.78:7777", "fake-" + address, address + "0", "other.example:7777"]) {
    assert.equal(parseListing(row(addr) + `<tr><td>${address}</td><td>99/100</td></tr>`), null);
  }
});
test("rejects duplicates, invalid counts and ambiguous count cells", () => {
  assert.equal(parseListing(row() + row()), null);
  for (const count of ["201/200", "not available", "1/0"]) assert.equal(parseListing(row(address, count)), null);
  assert.equal(parseListing(row().replace("</tr>", "<td>5/50</td></tr>")), null);
});
test("detail parser reads the dedicated page even when omitted from list", () => {
  assert.deepEqual(parseDetail(detail()), { players: 14, maximum: 2000 });
  assert.deepEqual(parseDetail(detail("0 / 2000")), { players: 0, maximum: 2000 });
});
test("detail parser refuses wrong address, offline page, duplicates or invalid counts", () => {
  assert.equal(parseDetail(detail("14/2000", "other.example:7777")), null);
  assert.equal(parseDetail(`<code>${address}</code><p>Server not listed</p>`), null);
  for (const count of ["201/200", "not available", "1/0"]) assert.equal(parseDetail(detail(count)), null);
  assert.equal(parseDetail(detail() + "<dt>Players</dt><dd>1/2</dd>"), null);
});
test("fetch uses detail page first and falls back to the exact list row, never invents zero", async (t) => {
  let calls = [];
  let mode = "detail";
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    if (url.includes("/join/")) return new Response(mode === "detail" ? detail("0/2000") : `<code>${address}</code>`);
    return new Response(mode === "fallback" ? row() : row("other.example:7777"));
  });
  assert.deepEqual(await fetchPlayerCount(), { players: 0, maximum: 2000 });
  assert.deepEqual(calls, ["https://kcd-mp.com/join/" + address]);
  mode = "fallback"; calls = [];
  assert.deepEqual(await fetchPlayerCount(), { players: 14, maximum: 2000 });
  assert.deepEqual(calls, ["https://kcd-mp.com/join/" + address, "https://kcd-mp.com/server-list"]);
  mode = "missing";
  await assert.rejects(fetchPlayerCount(), /Server not found/);
});
