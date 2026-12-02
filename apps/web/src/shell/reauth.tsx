import { apiRequest } from "@desk/module-sdk/web";
import { reauthMethodsSchema } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { useQuery } from "@tanstack/react-query";
import { FingerprintIcon, ShieldCheckIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { create } from "zustand";
import { authenticatePasskey, describeError } from "../lib/webauthn.ts";

// 재인증(step-up) 다이얼로그 (T1.20). 패스키가 있으면 패스키 우선, 아니면 패스워드.

interface ReauthStore {
  pending: Array<(ok: boolean) => void>;
  request: () => Promise<boolean>;
  settle: (ok: boolean) => void;
}

export const useReauthStore = create<ReauthStore>((set, get) => ({
  pending: [],
  request: () =>
    new Promise<boolean>((resolve) => {
      set((s) => ({ pending: [...s.pending, resolve] }));
    }),
  settle: (ok) => {
    for (const r of get().pending) r(ok);
    set({ pending: [] });
  },
}));

const reauthResult = z.object({ reauthValidUntil: z.string() });

export function ReauthDialog() {
  const open = useReauthStore((s) => s.pending.length > 0);
  const settle = useReauthStore((s) => s.settle);
  const methods = useQuery({
    queryKey: ["auth", "reauth-methods"],
    queryFn: () => apiRequest("/api/auth/reauth/methods", { schema: reauthMethodsSchema }),
    enabled: open,
  });
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = (ok: boolean) => {
    setPassword("");
    setError(null);
    settle(ok);
  };

  const withPasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      await authenticatePasskey("/api/auth/reauth/passkey", reauthResult);
      close(true);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const withPassword = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/api/auth/reauth/password", {
        method: "POST",
        body: { password },
        schema: reauthResult,
      });
      close(true);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close(false)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheckIcon className="size-5 text-primary" />
            본인 확인
          </DialogTitle>
          <DialogDescription>
            보안에 민감한 작업입니다. 계속하려면 다시 확인해 주세요. 확인은{" "}
            {Math.round((methods.data?.validForSec ?? 300) / 60)}분 동안 유지됩니다.
          </DialogDescription>
        </DialogHeader>
        {methods.data?.passkey === true && (
          <Button size="lg" onClick={() => void withPasskey()} disabled={busy}>
            <FingerprintIcon />
            패스키로 확인
          </Button>
        )}
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void withPassword();
          }}
        >
          <Label htmlFor="reauth-password">
            {methods.data?.passkey === true ? "또는 패스워드" : "패스워드"}
          </Label>
          <Input
            id="reauth-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus={methods.data?.passkey !== true}
          />
          {error !== null && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => close(false)}>
              취소
            </Button>
            <Button
              type="submit"
              variant={methods.data?.passkey === true ? "outline" : "default"}
              disabled={busy || password === ""}
            >
              확인
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
