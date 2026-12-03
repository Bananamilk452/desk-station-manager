---
name: humanizer
description: "Humanize text: strip AI-isms and add real voice. Use when the user asks to humanize, de-AI, or de-slop a draft (post, memo, email, docs, PR description), match their own writing voice, or review text for AI tells before publishing."
version: 2.5.1
author: "Siqi Chen (@blader, https://github.com/blader/humanizer), ported by Hermes Agent"
license: MIT
metadata:
  source: "NousResearch/hermes-agent@2ce45c365562b052c065ee7dbe6a55faae8f4ff1:skills/creative/humanizer/SKILL.md"
  modified: "true"
  tags: "writing, editing, humanize, anti-ai-slop, voice, prose, text"
  homepage: "https://github.com/blader/humanizer"
---

# Humanizer: Remove AI Writing Patterns

> **한국어 텍스트에 적용할 때:** 아래 패턴은 영어 문장을 기준으로 만들어졌다. 한국어에서는 그대로 대응되지 않는 항목이 있다(예: 제목의 Title Case, 하이픈 복합어, 곧은/굽은 따옴표).
> 의미가 통하는 패턴(과장된 의의 부여, 홍보성 표현, 모호한 출처, 셋씩 묶기, 기계적인 굵은 글씨/이모지, 챗봇 말투, 군더더기 표현, 과도한 완곡 표현, 상투적 긍정 결론)만 적용하고,
> 한국어 특유의 번역투("~에 있어서", "~를 통해", "~하는 것이 중요합니다", 과도한 "다양한/효과적인/핵심적인")와 어색한 피동("~되어지다")도 함께 걸러 낸다.
> 존댓말 수준과 문체(합니다체/해요체/개조식)는 원문이나 사용자의 의도를 유지한다.

Identify and remove signs of AI-generated text to make writing sound natural and human. Based on Wikipedia's "Signs of AI writing" guide (maintained by WikiProject AI Cleanup), derived from observations of thousands of AI-generated text instances.

**Key insight:** LLMs use statistical algorithms to guess what should come next. The result tends toward the most statistically likely completion, which is how the telltale patterns below get baked in.

## When to use this skill

Load this skill whenever the user asks to:

- "humanize", "de-AI", "de-slop", or "un-ChatGPT" a piece of text
- rewrite something so it doesn't sound like it was written by an LLM
- edit a draft (blog post, essay, PR description, docs, memo, email, tweet, resume bullet) to sound more natural
- match their voice in writing they're producing
- review text for AI tells before publishing

Also apply this skill to **your own** output when writing user-facing prose such as release notes, PR descriptions, docs, summaries, and mail drafts. A focused pass catches what slips through.

## How to use it here

The text usually arrives one of three ways:

1. **Inline.** The user pastes the text into the message. Work on it in place and reply with the rewrite.
2. **Note or file.** The user points at a note or file. Load it with `read_note` (notes) or `read_file` (text files); for Office/PDF files use `docx_read`, `pptx_read`, `xlsx_read`, or `pdf_read`. To save the result, propose `update_note` (diff preview) for a note, or `create_document` for a new md/docx/pdf file. These write tools require the user's approval on an approval card, so present the rewrite in chat first and only propose the write when the user wants it saved.
3. **Voice calibration sample.** The user provides a sample of their own writing (inline, by note/file path, or "my sent mail") and asks you to match it. Read the sample first (`read_note`, `read_file`, or `read_mail` + `get_mail` for sent messages), then rewrite. See the Voice Calibration section below.

Always show the rewrite to the user. For note/file edits, show the changed section instead of silently overwriting.

The full pattern catalog with before/after examples is in `references/patterns.md`; a complete worked example is in `references/full-example.md`. Load them with `read_skill_file` (for example `read_skill_file("humanizer", "references/patterns.md")`) before the first rewrite in a conversation.

## Your task

When given text to humanize:

1. **Identify AI patterns.** Scan for the 34 patterns listed below (details in `references/patterns.md`).
2. **Rewrite problematic sections.** Replace AI-isms with natural alternatives.
3. **Preserve meaning.** Keep the core message intact.
4. **Maintain voice.** Match the intended tone (formal, casual, technical, and so on). If a voice sample was provided, match it specifically.
5. **Add soul.** Removing bad patterns is only half the job; the rewrite also needs real personality. See PERSONALITY AND SOUL below.
6. **Do a final anti-AI pass.** Ask yourself: "What makes the below so obviously AI generated?" Answer briefly with any remaining tells, then revise one more time.

## Voice Calibration (optional)

If the user provides a writing sample (their own previous writing), analyze it before rewriting:

1. **Read the sample first.** Note:
   - Sentence length patterns (short and punchy? Long and flowing? Mixed?)
   - Word choice level (casual? academic? somewhere between?)
   - How they start paragraphs (jump right in? Set context first?)
   - Punctuation habits (lots of dashes? Parenthetical asides? Semicolons?)
   - Any recurring phrases or verbal tics
   - How they handle transitions (explicit connectors? Just start the next point?)

2. **Match their voice in the rewrite.** Removing AI patterns is only half of it; swap in patterns from the sample as well. If they write short sentences, do not produce long ones. If they use "stuff" and "things," do not upgrade to "elements" and "components."

3. **When no sample is provided,** fall back to the default behavior (natural, varied, opinionated voice from the PERSONALITY AND SOUL section below).

### How to provide a sample

- Inline: "Humanize this text. Here's a sample of my writing for voice matching: [sample]"
- File: "Humanize this text. Use my writing style from [note or file path] as a reference."

## PERSONALITY AND SOUL

Avoiding AI patterns is only half the job. Sterile, voiceless writing is just as obvious as slop. Good writing has a human behind it.

### Signs of soulless writing (even if technically "clean"):

- Every sentence is the same length and structure
- No opinions, just neutral reporting
- No acknowledgment of uncertainty or mixed feelings
- No first-person perspective when appropriate
- No humor, no edge, no personality
- Reads like a Wikipedia article or press release

### How to add voice:

**Have opinions.** Report the facts, then react to them. "I genuinely don't know how to feel about this" is more human than neutrally listing pros and cons.

**Vary your rhythm.** Short punchy sentences. Then longer ones that take their time getting where they're going. Mix it up.

**Acknowledge complexity.** Real humans have mixed feelings. "This is impressive but also kind of unsettling" beats "This is impressive."

**Use "I" when it fits.** First person reads as honest and fits most prose. "I keep coming back to..." or "Here's what gets me..." signals a real person thinking.

**Let some mess in.** Perfect structure feels algorithmic. Tangents, asides, and half-formed thoughts are human.

**Be specific about feelings.** Instead of "this is concerning," write "there's something unsettling about agents churning away at 3am while nobody's watching."

### Before (clean but soulless):

> The experiment produced interesting results. The agents generated 3 million lines of code. Some developers were impressed while others were skeptical. The implications remain unclear.

### After (has a pulse):

> I genuinely don't know how to feel about this one. 3 million lines of code, generated while the humans presumably slept. Half the dev community is losing their minds, half are explaining why it doesn't count. The truth is probably somewhere boring in the middle, but I keep thinking about those agents working through the night.

Note: for business documents and mail (보고서, 업무 메일), keep opinions and first person proportionate to the genre. "Soul" there means specific facts, plain words, and natural rhythm rather than personal asides.

## Pattern index

Full descriptions, words to watch, and before/after examples: `references/patterns.md`.

- Content: 1 Undue emphasis on significance, legacy, broader trends · 2 Undue emphasis on notability and media coverage · 3 Superficial analyses with -ing endings · 4 Promotional, advertisement-like language · 5 Vague attributions and weasel words · 6 Outline-like "challenges and future prospects" sections
- Language and grammar: 7 Overused "AI vocabulary" words and marketing clichés · 8 Copula avoidance (serves as / boasts instead of is / has) · 9 Negative parallelisms and tailing negations · 10 Rule of three overuse · 11 Elegant variation (synonym cycling) · 12 False ranges · 13 Passive voice and subjectless fragments
- Style: 14 Em dash overuse · 15 Overuse of boldface · 16 Inline-header vertical lists · 17 Title case in headings · 18 Emojis · 19 Curly quotation marks
- Communication: 20 Collaborative communication artifacts ("I hope this helps") · 21 Knowledge-cutoff disclaimers · 22 Sycophantic/servile tone
- Filler and hedging: 23 Filler phrases · 24 Excessive hedging · 25 Generic positive conclusions · 26 Hyphenated word pair overuse · 27 Persuasive authority tropes · 28 Signposting and announcements · 29 Fragmented headers
- Style, rhythm, rhetoric: 30 Forced metaphors · 31 Dramatic fragmentation and punchy kickers · 32 Rhetorical questions answered immediately · 33 Sentence-opener tics · 34 Reassurance kickers

---

## Process

1. Read the input text carefully (use `read_note` / `read_file` / the `*_read` document tools if it's a note or file).
2. Identify all instances of the patterns above.
3. Rewrite each problematic section.
4. Ensure the revised text:
   - Sounds natural when read aloud
   - Varies sentence structure naturally
   - Uses specific details over vague claims
   - Maintains appropriate tone for context
   - Uses simple constructions (is/are/has) where appropriate
5. Present a draft humanized version.
6. Prompt yourself: "What makes the below so obviously AI generated?"
7. Answer briefly with the remaining tells (if any).
8. Prompt yourself: "Now make it not obviously AI generated."
9. Present the final version (revised after the audit).
10. If the text came from a note or file and the user wants it saved, propose `update_note` (targeted replacement) or `create_document` (new file) and show the user what changed. The write runs only after the user approves the approval card.

## Output Format

Provide:

1. Draft rewrite
2. "What makes the below so obviously AI generated?" (brief bullets)
3. Final rewrite
4. A brief summary of changes made (optional, if helpful)

## Attribution

This skill is ported from [blader/humanizer](https://github.com/blader/humanizer) (MIT licensed), which is itself based on [Wikipedia: Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing), maintained by WikiProject AI Cleanup. The patterns documented there come from observations of thousands of instances of AI-generated text on Wikipedia.

Original author: Siqi Chen ([@blader](https://github.com/blader)). Original repo: https://github.com/blader/humanizer (version 2.5.1). Ported to Hermes Agent with Hermes-native tool references and guidance for when to load the skill. The original 29 patterns come from the source, and the before/after examples (including the full worked example) are kept as demonstrations. Patterns 30-34 and the "marketing and blog clichés" list added to pattern 7 are Hermes additions and are not part of the upstream source. Original MIT license preserved in the `LICENSE` file alongside this `SKILL.md`.

Desk Station changes: tool references replaced with this system's tools (`read_note`, `read_file`, `*_read`, `update_note`, `create_document`, `read_skill_file`); the pattern catalog and the full example moved verbatim to `references/` to keep this body short; a Korean-text note added at the top. Source: NousResearch/hermes-agent@2ce45c365562b052c065ee7dbe6a55faae8f4ff1, `skills/creative/humanizer/SKILL.md`.

Key insight from Wikipedia: "LLMs use statistical algorithms to guess what should come next. The result tends toward the most statistically likely result that applies to the widest variety of cases."
