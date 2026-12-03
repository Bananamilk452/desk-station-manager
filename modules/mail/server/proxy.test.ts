import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultBlockList, fetchRemoteImage, isBlockedAddress, ProxyError } from "./proxy.ts";

// 🔒 원격 이미지 프록시 SSRF 방지 (ADR 024)

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
let server: http.Server;
let port = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/img.png") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(PNG);
    } else if (u.pathname === "/page") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<script>");
    } else if (u.pathname === "/svg") {
      res.writeHead(200, { "content-type": "image/svg+xml" });
      res.end("<svg/>");
    } else if (u.pathname === "/big") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.alloc(6 * 1024 * 1024));
    } else if (u.pathname === "/to-internal") {
      res.writeHead(302, { location: "http://internal.test/img.png" });
      res.end();
    } else if (u.pathname === "/to-literal") {
      res.writeHead(302, { location: "http://127.0.0.1/img.png" });
      res.end();
    } else if (u.pathname === "/to-ok") {
      res.writeHead(302, { location: "/img.png" });
      res.end();
    } else if (u.pathname === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

/** 테스트 서버(127.0.0.1)를 공용 주소처럼 쓰기 위해 127/8만 뺀 차단 목록 */
function testBlockList(): net.BlockList {
  const b = new net.BlockList();
  b.addSubnet("10.0.0.0", 8, "ipv4");
  b.addSubnet("192.168.0.0", 16, "ipv4");
  b.addSubnet("169.254.0.0", 16, "ipv4");
  return b;
}

const lookup = (host: string) => {
  if (host === "img.test") return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  if (host === "internal.test") return Promise.resolve([{ address: "10.0.0.5", family: 4 }]);
  if (host === "mixed.test")
    return Promise.resolve([
      { address: "127.0.0.1", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]);
  return Promise.reject(new Error("ENOTFOUND"));
};
const deps = () => ({ lookup, blockList: testBlockList() });
const url = (path: string, host = "img.test") => `http://${host}:${port}${path}`;

async function status(p: Promise<unknown>): Promise<number> {
  try {
    await p;
    return 200;
  } catch (err) {
    return err instanceof ProxyError ? err.status : -1;
  }
}

describe("차단 대역", () => {
  const list = defaultBlockList();
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "not-an-ip",
  ])("%s 거부", (ip) => {
    expect(isBlockedAddress(ip, list)).toBe(true);
  });
  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("%s 허용", (ip) => {
    expect(isBlockedAddress(ip, list)).toBe(false);
  });
});

describe("fetchRemoteImage", () => {
  it("공용 주소의 이미지를 가져온다", async () => {
    const img = await fetchRemoteImage(url("/img.png"), deps());
    expect(img.contentType).toBe("image/png");
    expect(img.body.equals(PNG)).toBe(true);
  });

  it("같은 호스트 안의 리디렉션은 따라간다", async () => {
    expect((await fetchRemoteImage(url("/to-ok"), deps())).body.equals(PNG)).toBe(true);
  });

  it("사설 주소로 해석되는 호스트는 거부한다 (접속 시점 검사)", async () => {
    expect(await status(fetchRemoteImage(url("/img.png", "internal.test"), deps()))).toBe(403);
    expect(await status(fetchRemoteImage(url("/img.png", "mixed.test"), deps()))).toBe(403);
  });

  it("기본 차단 목록은 루프백 자체를 막는다", async () => {
    expect(await status(fetchRemoteImage(url("/img.png"), { lookup }))).toBe(403);
    expect(await status(fetchRemoteImage(`http://127.0.0.1:${port}/img.png`))).toBe(403);
    expect(await status(fetchRemoteImage(`http://[::1]:${port}/img.png`))).toBe(403);
  });

  it("리디렉션으로 내부망에 가는 것을 막는다", async () => {
    expect(await status(fetchRemoteImage(url("/to-internal"), deps()))).toBe(403);
    expect(await status(fetchRemoteImage(url("/to-literal"), deps()))).toBe(403);
    expect(await status(fetchRemoteImage(url("/loop"), deps()))).toBe(508);
  });

  it("이미지가 아니거나(SVG 포함) 너무 크면 거부한다", async () => {
    expect(await status(fetchRemoteImage(url("/page"), deps()))).toBe(415);
    expect(await status(fetchRemoteImage(url("/svg"), deps()))).toBe(415);
    expect(await status(fetchRemoteImage(url("/big"), deps()))).toBe(413);
  });

  it("http(s)가 아니거나 자격증명/낮은 포트가 있으면 거부한다", async () => {
    expect(await status(fetchRemoteImage("file:///etc/passwd", deps()))).toBe(400);
    expect(await status(fetchRemoteImage("gopher://img.test/", deps()))).toBe(400);
    expect(await status(fetchRemoteImage(`http://u:p@img.test:${port}/img.png`, deps()))).toBe(400);
    expect(await status(fetchRemoteImage("http://img.test:25/x.png", deps()))).toBe(400);
  });
});
