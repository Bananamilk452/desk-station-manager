---
name: weekly-review-planning
description: "Weekly reset: commitments, stalled work, next-week plan. Use when the user asks to run a weekly review, see what they committed to and what is slipping, plan next week from calendar, notes, and mail, or find stale projects and waiting items."
version: 0.1.0
author: Ben Barclay (benbarclay), Hermes Agent
license: MIT
metadata:
  source: "NousResearch/hermes-agent@2ce45c365562b052c065ee7dbe6a55faae8f4ff1:skills/productivity/weekly-review-planning/SKILL.md"
  modified: "true"
  tags: "Weekly-Review, Planning, Tasks, Calendar, Productivity"
  related_skills: "email-inbox-triage, meeting-action-items"
---

# Weekly Review and Planning

Run a bounded weekly reset across the user's calendar, notes, files, and mail. This is a concrete recurring task, not a generic productivity methodology.

## When to Use

- "Run my weekly review."
- "What did I commit to and what is slipping?"
- "Plan next week from my calendar, tasks, and notes."
- "Find stale projects and waiting items."

Don't use for: single-inbox triage (`email-inbox-triage`).

## Procedure

### 1. Set systems and window

Confirm timezone, review period, planning horizon, authoritative task/project store (usually a note or folder of notes), calendars, inboxes, and allowed writes. Use `recall_memory` for previously stated preferences (e.g. where the user keeps their task list, working hours). Default to recommendations/drafts, not mutations. Done when source-of-truth conflicts have a declared winner.

### 2. Review calendar evidence

Use `list_events` to inspect the completed week for meetings and commitments, then the next 1-2 weeks for deadlines, travel, preparation, and capacity. Capture follow-ups implied by past events and conflicts ahead. Done when both retrospective and horizon are covered.

### 3. Clear capture inboxes

Review the task note(s) and recent notes (`search`, `read_note`, `list_files`), unanswered or important mail (`read_mail`; `email-inbox-triage` owns thread-level triage), and other declared capture points. Convert each item to next action, project, waiting, scheduled, someday, reference, archive, or delete proposal. Do not mutate until scope is approved. Done when remaining unprocessed items are counted and stated.

### 4. Reconcile active projects

For each project identify desired outcome, next action, owner, deadline, blocker, last meaningful activity, and source link. Flag projects with no next action, missed dates, duplicate records, or contradictory status. Done when every active project is actionable or explicitly paused.

### 5. Review waiting and commitments

Find promises made by the user (sent mail via `read_mail` / `get_mail`, meeting notes) and items owed by others. Propose follow-ups with dates and channels. Do not infer that silence means completion. Done when each waiting item has an owner and next review/follow-up date.

### 6. Build a capacity-aware plan

Estimate fixed calendar load and select a small set of weekly outcomes plus near-term next actions. Rank by consequence, deadline, dependency, and effort; do not fill every free hour. Done when the plan fits actual capacity and names deferred work.

### 7. Apply approved updates

Update the task note (`update_note`, diff preview), save the review (`create_note` or `create_document`), create calendar holds (`create_event` / `update_event`), and draft follow-ups (`draft_mail`) only as approved. Each write shows an approval card and runs only after the user approves; `delete_event` is destructive and needs explicit confirmation. Never send mail unless the user explicitly asks (`send_mail` requires approval + re-auth). Read every changed record back (`read_note`, `list_events`). Done when verified writes match the review summary.

## Output Shape

1. Wins and completed commitments
2. Overdue or at risk
3. Waiting/follow-ups
4. Stalled or ambiguous projects
5. Next week's outcomes and calendar constraints
6. Proposed updates awaiting approval
7. Coverage gaps

## Pitfalls

- Planning from tasks without calendar capacity.
- Carrying every unfinished item forward as high priority.
- Marking projects active with no next action.
- Silently deleting or rescheduling personal commitments.
- Treating silence from others as completion.

## Verification

- [ ] Both the completed week and the planning horizon were covered, or gaps are stated.
- [ ] Every stalled/waiting flag traces to a specific record, event, or thread.
- [ ] No note, event, or mail was changed without approval; approved writes were read back.
- [ ] The plan names what was deferred, not just what was chosen.
