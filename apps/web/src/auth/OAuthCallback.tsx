import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import { accountInfoSchema } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Spinner } from "@desk/ui/components/spinner";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { AuthLayout } from "./AuthLayout.tsx";

// OAuth 리디렉션 도착 페이지 (T3.3, ADR 018). Google/Microsoft에서 돌아오는 최상위 이동에는 SameSite=Strict 세션 쿠키가
// 붙지 않지만, 이 페이지가 보내는 같은 출처 요청에는 붙는다. code/state를 그대로 서버로 넘기고 결과를 원래 창에 알린다.

const MESSAGE = "desk-oauth";

function isWindowLike(o: unknown): o is Window {
  return typeof o === "object" && o !== null && "postMessage" in o;
}

function openerWindow(): Window | null {
  const o: unknown = window.opener;
  return isWindowLike(o) ? o : null;
}

type State = { kind: "working" } | { kind: "ok"; text: string } | { kind: "error"; text: string };

export function OAuthCallback() {
  const [state, setState] = useState<State>({ kind: "working" });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const q = new URLSearchParams(location.search);
    // 주소 표시줄과 기록에서 code를 지운다
    history.replaceState(null, "", "/oauth/callback");
    const notify = (ok: boolean, text: string) => {
      setState(ok ? { kind: "ok", text } : { kind: "error", text });
      // 셸은 COOP same-origin이라 Google을 다녀온 팝업은 opener가 끊긴다. 같은 출처 BroadcastChannel로 알린다.
      if (typeof BroadcastChannel !== "undefined") {
        const ch = new BroadcastChannel(MESSAGE);
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel은 같은 출처에만 보내고 targetOrigin 인자가 없다
        ch.postMessage({ type: MESSAGE, ok, message: text });
        // 바로 닫으면 Chromium이 아직 보내지 않은 메시지를 버릴 수 있다
        setTimeout(() => ch.close(), 1000);
      }
      if (ok) setTimeout(() => window.close(), 1500);
      const opener = openerWindow();
      if (opener !== null) {
        try {
          opener.postMessage({ type: MESSAGE, ok, message: text }, location.origin);
        } catch {
          // 다른 출처의 opener면 무시
        }
      }
    };
    const error = q.get("error");
    if (error !== null) {
      notify(
        false,
        error === "access_denied" ? "동의를 취소했습니다" : `인증 오류: ${error.slice(0, 100)}`,
      );
      return;
    }
    const code = q.get("code");
    const st = q.get("state");
    if (code === null || st === null) {
      notify(false, "인증 응답에 code/state가 없습니다");
      return;
    }
    apiRequest("/api/accounts/oauth/complete", {
      method: "POST",
      body: { code, state: st },
      schema: z.object({ account: accountInfoSchema, reconnected: z.boolean() }),
    })
      .then((res) =>
        notify(
          true,
          `${res.account.identity ?? res.account.label} ${res.reconnected ? "다시 연결됨" : "연결됨"}`,
        ),
      )
      .catch((err: unknown) => {
        const text =
          err instanceof ApiRequestError && err.code === "UNAUTHORIZED"
            ? "로그인이 필요합니다. 같은 브라우저에서 로그인한 뒤 다시 시도하세요."
            : err instanceof Error
              ? err.message
              : "연결하지 못했습니다";
        notify(false, text);
      });
  }, []);

  return (
    <AuthLayout>
      <Card data-testid="oauth-callback" data-state={state.kind}>
        <CardHeader>
          <CardTitle>
            {state.kind === "working"
              ? "계정 연결 중…"
              : state.kind === "ok"
                ? "계정을 연결했습니다"
                : "연결하지 못했습니다"}
          </CardTitle>
          <CardDescription>
            {state.kind === "working" ? "잠시만 기다리세요" : state.text}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center gap-3">
          {state.kind === "working" ? (
            <Spinner />
          ) : (
            <>
              <Button
                onClick={() =>
                  openerWindow() === null ? location.assign("/app/accounts") : window.close()
                }
              >
                {openerWindow() === null ? "연결된 계정으로" : "창 닫기"}
              </Button>
            </>
          )}
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
