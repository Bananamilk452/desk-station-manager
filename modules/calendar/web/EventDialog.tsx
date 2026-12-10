import { useHost } from "@desk/module-sdk/web";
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
import { RadioGroup, RadioGroupItem } from "@desk/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Switch } from "@desk/ui/components/switch";
import { Textarea } from "@desk/ui/components/textarea";
import { useMutation } from "@tanstack/react-query";
import { MapPinIcon, RepeatIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type { CalendarInfo, Occurrence } from "../shared/types.ts";
import { addDaysStr, browserTz, calendarApi } from "./api.ts";
import { errorMessage } from "./util.ts";

// 일정 만들기/고치기 (T3.22). 반복 일정은 "이 일정만 / 모든 반복"을 고른다.

export interface Draft {
  /** 새 일정이면 null */
  occ: Occurrence | null;
  calendarId: string;
  allDay: boolean;
  start: string;
  end: string;
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const REMINDERS: Array<[string, string]> = [
  ["none", "알림 없음"],
  ["0", "시작할 때"],
  ["5", "5분 전"],
  ["10", "10분 전"],
  ["15", "15분 전"],
  ["30", "30분 전"],
  ["60", "1시간 전"],
  ["1440", "1일 전"],
];

function presets(startDate: string): Array<[string, string]> {
  const [y, m, d] = startDate.split("-").map(Number);
  const wd = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay();
  return [
    ["none", "반복 안 함"],
    ["FREQ=DAILY", "매일"],
    [`FREQ=WEEKLY;BYDAY=${WEEKDAYS[wd] ?? "MO"}`, "매주"],
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "평일마다"],
    [`FREQ=MONTHLY;BYMONTHDAY=${d ?? 1}`, "매월"],
    ["FREQ=YEARLY", "매년"],
  ];
}

export function EventDialog({
  draft,
  calendars,
  defaultReminder,
  onClose,
  onDone,
}: {
  draft: Draft;
  calendars: CalendarInfo[];
  defaultReminder: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const host = useHost();
  const occ = draft.occ;
  const writable = calendars.filter((c) => !c.readOnly);
  const cal = calendars.find((c) => c.id === draft.calendarId);
  const readOnly = cal?.readOnly === true;
  const tz = occ?.tz ?? browserTz();

  const [title, setTitle] = useState(occ?.title ?? "");
  const [calendarId, setCalendarId] = useState(draft.calendarId);
  const [allDay, setAllDay] = useState(draft.allDay);
  const [startDate, setStartDate] = useState(draft.start.slice(0, 10));
  const [startTime, setStartTime] = useState(draft.allDay ? "09:00" : draft.start.slice(11, 16));
  const [endDate, setEndDate] = useState(
    draft.allDay ? addDaysStr(draft.end.slice(0, 10), -1) : draft.end.slice(0, 10),
  );
  const [endTime, setEndTime] = useState(draft.allDay ? "10:00" : draft.end.slice(11, 16));
  const [rrule, setRrule] = useState(occ?.rrule ?? "none");
  const [reminder, setReminder] = useState(
    occ === null
      ? String(defaultReminder)
      : occ.reminders[0] === undefined
        ? "none"
        : String(occ.reminders[0]),
  );
  const [location, setLocation] = useState(occ?.location ?? "");
  const [description, setDescription] = useState(occ?.description ?? "");
  const [scope, setScope] = useState<"occurrence" | "series">("occurrence");

  const options = presets(startDate);
  if (rrule !== "none" && !options.some(([v]) => v === rrule))
    options.push([rrule, `사용자 지정 (${rrule})`]);
  const reminderOptions: Array<[string, string]> = REMINDERS.some(([v]) => v === reminder)
    ? REMINDERS
    : [...REMINDERS, [reminder, `${reminder}분 전`]];

  const values = () => {
    const start = allDay ? startDate : `${startDate}T${startTime}`;
    const end = allDay
      ? addDaysStr(endDate < startDate ? startDate : endDate, 1)
      : `${endDate}T${endTime}`;
    return {
      title: title.trim(),
      description,
      location,
      allDay,
      start,
      end,
      tz,
      rrule: rrule === "none" ? null : rrule,
      reminders: reminder === "none" ? [] : [Number(reminder)],
    };
  };

  const save = useMutation({
    mutationFn: async () => {
      const v = values();
      if (occ === null) return calendarApi.create({ calendarId, ...v });
      if (occ.recurring && scope === "occurrence")
        return calendarApi.update(occ.calendarId, occ.uid, {
          scope: "occurrence",
          recurrenceId: occ.recurrenceId,
          title: v.title,
          description: v.description,
          location: v.location,
          start: v.start,
          end: v.end,
        });
      return calendarApi.update(occ.calendarId, occ.uid, {
        ...v,
        scope: "series",
        recurrenceId: null,
        ...(calendarId === occ.calendarId ? {} : { calendarId }),
      });
    },
    onSuccess: () => {
      host.toast({
        title: occ === null ? "일정을 만들었습니다" : "일정을 고쳤습니다",
        severity: "success",
      });
      onDone();
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: () => {
      if (occ === null) return Promise.resolve();
      const s = occ.recurring ? scope : "series";
      return calendarApi.remove(
        occ.calendarId,
        occ.uid,
        s,
        s === "occurrence" ? occ.recurrenceId : null,
      );
    },
    onSuccess: () => {
      host.toast({ title: "일정을 지웠습니다" });
      onDone();
    },
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const invalid = !allDay && `${endDate}T${endTime}` < `${startDate}T${startTime}`;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
        data-testid="event-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {occ === null ? "새 일정" : readOnly ? occ.title : "일정 고치기"}
          </DialogTitle>
          <DialogDescription>
            {(calendars.find((x) => x.id === calendarId) ?? cal)?.name ?? ""}
            {tz !== browserTz() && ` · 시간대 ${tz}`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 grid-cols-1 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!readOnly && !invalid) save.mutate();
          }}
        >
          <Input
            aria-label="제목"
            placeholder="제목"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={readOnly}
            autoFocus
            className="text-base"
          />
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
            <Select
              value={calendarId}
              onValueChange={setCalendarId}
              disabled={readOnly || (occ?.recurring === true && scope === "occurrence")}
            >
              <SelectTrigger aria-label="캘린더" className="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(readOnly && cal !== undefined ? [cal] : writable).map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    <span
                      className="mr-1.5 inline-block size-2.5 rounded-full"
                      style={{ background: c.color }}
                    />
                    <span className="truncate">{c.name}</span>
                    <span className="truncate text-xs text-muted-foreground">· {c.sourceName}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <Switch
                id="ev-allday"
                checked={allDay}
                onCheckedChange={setAllDay}
                disabled={readOnly}
              />
              <Label htmlFor="ev-allday">종일</Label>
            </div>
          </div>
          <div className="grid gap-2">
            <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-2">
              <Label htmlFor="ev-start">시작</Label>
              <div className="contents">
                <Input
                  id="ev-start"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  disabled={readOnly}
                />
                {!allDay && (
                  <Input
                    aria-label="시작 시각"
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    disabled={readOnly}
                    className="w-36"
                  />
                )}
              </div>
            </div>
            <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-2">
              <Label htmlFor="ev-end">끝</Label>
              <div className="contents">
                <Input
                  id="ev-end"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  disabled={readOnly}
                />
                {!allDay && (
                  <Input
                    aria-label="끝 시각"
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    disabled={readOnly}
                    className="w-36"
                  />
                )}
              </div>
            </div>
          </div>
          {invalid && <p className="text-xs text-destructive">끝 시각이 시작보다 빠릅니다</p>}
          <div className="grid grid-cols-2 gap-2">
            <Select
              value={rrule}
              onValueChange={setRrule}
              disabled={readOnly || (occ?.recurring === true && scope === "occurrence")}
            >
              <SelectTrigger aria-label="반복" className="w-full">
                <RepeatIcon />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={reminder}
              onValueChange={setReminder}
              disabled={readOnly || (occ?.recurring === true && scope === "occurrence")}
            >
              <SelectTrigger aria-label="알림" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {reminderOptions.map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="relative">
            <MapPinIcon className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              aria-label="장소"
              placeholder="장소"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              disabled={readOnly}
              className="pl-8"
            />
          </div>
          <Textarea
            aria-label="설명"
            placeholder="설명"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={readOnly}
            rows={3}
          />
          {occ?.recurring === true && !readOnly && (
            <RadioGroup
              value={scope}
              onValueChange={(v) => setScope(v === "series" ? "series" : "occurrence")}
              className="flex gap-4"
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem value="occurrence" id="scope-one" />
                <Label htmlFor="scope-one">이 일정만</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="series" id="scope-all" />
                <Label htmlFor="scope-all">모든 반복 일정</Label>
              </div>
            </RadioGroup>
          )}
          <DialogFooter className="sm:justify-between">
            <div>
              {occ !== null && !readOnly && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => remove.mutate()}
                  disabled={remove.isPending}
                >
                  <Trash2Icon />
                  지우기
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                닫기
              </Button>
              {!readOnly && (
                <Button type="submit" disabled={save.isPending || invalid || writable.length === 0}>
                  저장
                </Button>
              )}
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
