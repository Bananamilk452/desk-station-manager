import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Textarea } from "@desk/ui/components/textarea";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { ContactInput } from "../shared/types.ts";
import { nameOf } from "./api.ts";

// 연락처 편집 (T3.27)

const PHONE_TYPES: Array<[string, string]> = [
  ["cell", "휴대폰"],
  ["home", "집"],
  ["work", "직장"],
  ["fax", "팩스"],
  ["other", "기타"],
];
const EMAIL_TYPES: Array<[string, string]> = [
  ["home", "개인"],
  ["work", "직장"],
  ["other", "기타"],
];

function TypedList({
  label,
  items,
  types,
  placeholder,
  inputType,
  onChange,
}: {
  label: string;
  items: Array<{ value: string; type: string }>;
  types: Array<[string, string]>;
  placeholder: string;
  inputType: string;
  onChange: (items: Array<{ value: string; type: string }>) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {items.map((it, i) => (
        <div key={i} className="flex gap-1.5">
          <Select
            value={types.some(([v]) => v === it.type) ? it.type : "other"}
            onValueChange={(t) => onChange(items.map((x, j) => (j === i ? { ...x, type: t } : x)))}
          >
            <SelectTrigger className="w-24 shrink-0" aria-label={`${label} 종류`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {types.map(([v, l]) => (
                <SelectItem key={v} value={v}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type={inputType}
            aria-label={label}
            value={it.value}
            placeholder={placeholder}
            onChange={(e) =>
              onChange(items.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
            }
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`${label} 지우기`}
            onClick={() => onChange(items.filter((_, j) => j !== i))}
          >
            <XIcon />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        onClick={() => onChange([...items, { value: "", type: types[0]?.[0] ?? "" }])}
      >
        <PlusIcon />
        {label} 추가
      </Button>
    </div>
  );
}

export function ContactForm({
  initial,
  saving,
  onSave,
  onCancel,
}: {
  initial: ContactInput;
  saving: boolean;
  onSave: (c: ContactInput) => void;
  onCancel: () => void;
}) {
  // 표시 이름이 성+이름과 같으면 비워 두고(자동), 다르면 그대로 보여 준다
  const [c, setC] = useState<ContactInput>(() => ({
    ...initial,
    fn: initial.fn === nameOf({ ...initial, fn: "" }) ? "" : initial.fn,
  }));
  const addr = c.addresses[0] ?? {
    type: "home",
    street: "",
    locality: "",
    region: "",
    postalCode: "",
    country: "",
  };
  const setAddr = (patch: Partial<typeof addr>) => {
    const next = { ...addr, ...patch };
    const empty = [next.street, next.locality, next.region, next.postalCode, next.country].every(
      (x) => x.trim() === "",
    );
    setC({ ...c, addresses: empty ? c.addresses.slice(1) : [next, ...c.addresses.slice(1)] });
  };
  const clean = (): ContactInput => ({
    ...c,
    fn: c.fn.trim(),
    emails: c.emails.filter((e) => e.value.trim() !== ""),
    phones: c.phones.filter((p) => p.value.trim() !== ""),
  });
  return (
    <form
      className="grid max-w-xl gap-3"
      data-testid="contact-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(clean());
      }}
    >
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="c-family">성</Label>
          <Input
            id="c-family"
            value={c.n.family}
            onChange={(e) => setC({ ...c, n: { ...c.n, family: e.target.value } })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="c-given">이름</Label>
          <Input
            id="c-given"
            value={c.n.given}
            onChange={(e) => setC({ ...c, n: { ...c.n, given: e.target.value } })}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="c-fn">표시 이름</Label>
        <Input
          id="c-fn"
          value={c.fn}
          placeholder="비우면 성과 이름으로 자동"
          onChange={(e) => setC({ ...c, fn: e.target.value })}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="c-org">회사</Label>
          <Input id="c-org" value={c.org} onChange={(e) => setC({ ...c, org: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="c-title">직함</Label>
          <Input
            id="c-title"
            value={c.title}
            onChange={(e) => setC({ ...c, title: e.target.value })}
          />
        </div>
      </div>
      <TypedList
        label="전화"
        items={c.phones}
        types={PHONE_TYPES}
        placeholder="010-1234-5678"
        inputType="tel"
        onChange={(phones) => setC({ ...c, phones })}
      />
      <TypedList
        label="이메일"
        items={c.emails}
        types={EMAIL_TYPES}
        placeholder="name@example.com"
        inputType="email"
        onChange={(emails) => setC({ ...c, emails })}
      />
      <div className="space-y-1.5">
        <Label htmlFor="c-street">주소</Label>
        <Input
          id="c-street"
          placeholder="도로명 주소"
          value={addr.street}
          onChange={(e) => setAddr({ street: e.target.value })}
        />
        <div className="grid grid-cols-3 gap-1.5">
          <Input
            aria-label="시/군/구"
            placeholder="시/군/구"
            value={addr.locality}
            onChange={(e) => setAddr({ locality: e.target.value })}
          />
          <Input
            aria-label="우편번호"
            placeholder="우편번호"
            value={addr.postalCode}
            onChange={(e) => setAddr({ postalCode: e.target.value })}
          />
          <Input
            aria-label="국가"
            placeholder="국가"
            value={addr.country}
            onChange={(e) => setAddr({ country: e.target.value })}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="c-bday">생일</Label>
        <Input
          id="c-bday"
          type="date"
          className="w-44"
          value={c.birthday !== null && !c.birthday.startsWith("--") ? c.birthday : ""}
          onChange={(e) => setC({ ...c, birthday: e.target.value === "" ? null : e.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="c-note">메모</Label>
        <Textarea
          id="c-note"
          rows={3}
          value={c.note}
          onChange={(e) => setC({ ...c, note: e.target.value })}
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>
          저장
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          취소
        </Button>
      </div>
    </form>
  );
}
