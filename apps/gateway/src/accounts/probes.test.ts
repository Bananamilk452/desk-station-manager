import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { imapQuote, probeDav, probeImap, probeSmtp, xoauth2 } from "./probes.ts";

// 연결 테스트 (T3.6): 가짜 IMAP/SMTP 서버로 로그인 성공/실패를 확인한다.

const servers: net.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

function listen(onLine: (line: string, write: (s: string) => void) => void, greeting: string) {
  return new Promise<number>((resolve) => {
    const srv = net.createServer((sock) => {
      sock.setEncoding("utf8");
      const write = (s: string) => sock.write(`${s}\r\n`);
      write(greeting);
      let buf = "";
      sock.on("data", (d: string) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf("\r\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          onLine(line, write);
        }
      });
      sock.on("error", () => undefined);
    });
    servers.push(srv);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      resolve(typeof a === "object" && a !== null ? a.port : 0);
    });
  });
}

function fakeImap(password: string) {
  const seen: string[] = [];
  const port = listen((line, write) => {
    seen.push(line);
    const [tag, cmd] = line.split(" ");
    if (cmd === "LOGIN") {
      write(
        line.endsWith(imapQuote(password))
          ? `${tag} OK LOGIN completed`
          : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`,
      );
    } else if (cmd === "LOGOUT") write(`${tag} OK bye`);
  }, "* OK IMAP4rev1 ready");
  return { port, seen };
}

describe("probeImap", () => {
  it("로그인 성공", async () => {
    const s = fakeImap('p"a\\ss');
    const r = await probeImap(
      { host: "127.0.0.1", port: await s.port, security: "none" },
      { username: "me@example.com", password: 'p"a\\ss' },
    );
    expect(r).toEqual({ ok: true, message: null });
  });

  it("로그인 실패 메시지에 패스워드가 없다", async () => {
    const s = fakeImap("right");
    const r = await probeImap(
      { host: "127.0.0.1", port: await s.port, security: "none" },
      { username: "me", password: "wrong-secret-value" },
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain("로그인 실패");
    expect(r.message).not.toContain("wrong-secret-value");
  });

  it("연결이 안 되면 실패", async () => {
    const r = await probeImap(
      { host: "127.0.0.1", port: 1, security: "none" },
      { username: "a", password: "b" },
    );
    expect(r.ok).toBe(false);
  });

  it("줄바꿈이 든 자격증명은 보내지 않는다 (명령 주입 방지)", () => {
    expect(() => imapQuote("a\r\nA2 DELETE INBOX")).toThrow("줄바꿈");
    expect(imapQuote('a"b\\c')).toBe('"a\\"b\\\\c"');
  });
});

function fakeSmtp(user: string, pass: string) {
  const expected = Buffer.from(`\0${user}\0${pass}`).toString("base64");
  return listen((line, write) => {
    if (line.startsWith("EHLO")) {
      write("250-smtp.example.com");
      write("250-AUTH PLAIN LOGIN");
      write("250 8BITMIME");
    } else if (line.startsWith("AUTH PLAIN")) {
      write(
        line === `AUTH PLAIN ${expected}`
          ? "235 2.7.0 Authentication successful"
          : "535 5.7.8 bad credentials",
      );
    } else if (line === "QUIT") write("221 bye");
  }, "220 smtp.example.com ESMTP");
}

describe("probeSmtp", () => {
  it("여러 줄 EHLO 응답과 AUTH PLAIN", async () => {
    const port = await fakeSmtp("me", "pw");
    expect(
      await probeSmtp(
        { host: "127.0.0.1", port, security: "none" },
        { username: "me", password: "pw" },
      ),
    ).toEqual({ ok: true, message: null });
  });

  it("인증 실패", async () => {
    const port = await fakeSmtp("me", "pw");
    const r = await probeSmtp(
      { host: "127.0.0.1", port, security: "none" },
      { username: "me", password: "nope" },
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain("535");
  });
});

describe("probeDav", () => {
  it("207이면 성공, 401이면 실패", async () => {
    let auth = "";
    const ok = await probeDav(
      (_u, init) => {
        auth = new Headers(init?.headers).get("authorization") ?? "";
        return Promise.resolve(new Response("<multistatus/>", { status: 207 }));
      },
      "https://dav.example.com/",
      "u",
      "p",
    );
    expect(ok.ok).toBe(true);
    expect(auth).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`);
    const bad = await probeDav(
      () => Promise.resolve(new Response("", { status: 401 })),
      "https://d/",
      "u",
      "p",
    );
    expect(bad.ok).toBe(false);
  });
});

it("xoauth2 형식", () => {
  expect(Buffer.from(xoauth2("a@b.c", "tok"), "base64").toString()).toBe(
    "user=a@b.c\x01auth=Bearer tok\x01\x01",
  );
});
