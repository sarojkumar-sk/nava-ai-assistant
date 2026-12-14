"""
Nova AI Assistant — router.py

Lightweight intent classifier and system-prompt extensions for the agent loop.

WHAT THIS DOES
──────────────
Classifies incoming user messages into one of five routing categories based on
keyword/pattern matching.  No LLM call is made — classification is instant,
deterministic, and costs zero tokens.

The category influences the system prompt injected into the Groq call:
  - A focused directive block is appended after the existing language/style
    directives, reinforcing the behaviour that best fits the detected intent.
  - Nova's core personality, tools, and fallback model logic are unchanged.
  - If no specific intent is detected the category is 'general' and no extra
    directive is added (zero regression for normal chat).

CATEGORIES
──────────
  general     — greetings, casual chat, miscellaneous (default, no extra prompt)
  research    — factual questions, comparisons, explanations, "kya hai", "batao"
  coding      — code, programming, debugging, technical "how to build"
  tasks       — planning, schedules, roadmaps, to-do, reminders
  memory      — saving/recalling/deleting facts, "yaad", "remember", "forget"

ROUTE LABEL
───────────
classify_intent() returns a RouteResult with:
  .category   — str: one of the five values above
  .label      — str: display label for the Command Center UI
  .confident  — bool: True when at least one strong signal matched

SYSTEM PROMPT DIRECTIVES
─────────────────────────
get_route_directive(category) returns a compact multi-line string to append
to the system prompt.  Returns "" for 'general'.  All directives:
  - Are additive — they never contradict the base prompt.
  - Preserve Hindi/Hinglish/English behaviour (the language directive
    is applied before this, so they compose cleanly).
  - Never claim unsupported capabilities (no desktop control, no paid APIs).
  - Keep Nova's honest honesty rules (tool confirmations, draft-only comms).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import NamedTuple


# ── Route constants ──────────────────────────────────────────────────────────
ROUTE_GENERAL  = "general"
ROUTE_RESEARCH = "research"
ROUTE_CODING   = "coding"
ROUTE_TASKS    = "tasks"
ROUTE_MEMORY   = "memory"

VALID_ROUTES = {ROUTE_GENERAL, ROUTE_RESEARCH, ROUTE_CODING, ROUTE_TASKS, ROUTE_MEMORY}

# Display labels for the Command Center UI
ROUTE_LABELS: dict[str, str] = {
    ROUTE_GENERAL:  "General",
    ROUTE_RESEARCH: "Research",
    ROUTE_CODING:   "Coding",
    ROUTE_TASKS:    "Tasks",
    ROUTE_MEMORY:   "Memory",
}


# ── Result type ──────────────────────────────────────────────────────────────
class RouteResult(NamedTuple):
    category: str   # one of VALID_ROUTES
    label:    str   # display label
    confident: bool  # True when a strong signal matched (not just fallback)


# ── Signal tables ─────────────────────────────────────────────────────────────
# Each entry is a compiled regex.  Matching is case-insensitive.
# Signals are ordered from most-specific to least-specific.
# A message is classified by the FIRST category whose signals match.
# 'memory' and 'coding' have strong signals that beat 'research' — this is
# intentional (e.g. "yaad rakh" should route to memory, not research).

_MEMORY_SIGNALS: list[re.Pattern] = [p for p in [
    re.compile(r'\b(remember|yaad|yaadein|recall|save.*memory|memory.*save)\b', re.I),
    re.compile(r'\b(forget|bhool|delete.*memory|memory.*delete|wipe.*memory)\b', re.I),
    re.compile(r'\b(mujhe yaad|aapko yaad|kya yaad|kya pata)\b', re.I),
    re.compile(r'\bsave_memory\b|\brecall_memory\b|\bdelete_memory\b', re.I),
    re.compile(r'\b(note kar|note karo|store this|store kar)\b', re.I),
    re.compile(r'\b(mera favourite|meri pasand|mera naam|mera ghar|home city|favourite.*city)\b', re.I),
]]

_CODING_SIGNALS: list[re.Pattern] = [p for p in [
    re.compile(r'\b(code|coding|program|script|function|debug|error|bug|fix.*code|'
               r'python|javascript|typescript|kotlin|java|c\+\+|html|css|sql|api|'
               r'async|class|method|compile|deploy|git|github|npm|pip|venv|'
               r'algorithm|data structure|regex|recursion|refactor|snippet)\b', re.I),
    re.compile(r'\b(kaise likhun|kaise banayein|kaise implement|how to build|'
               r'how to code|how to write.*function|write.*program|create.*script)\b', re.I),
    re.compile(r'```|<[a-z]+>|\bdef\s+\w|\bconst\s+\w|\bvar\s+\w|\bimport\s+\w', re.I),
    re.compile(r'\b(error:?|traceback|stacktrace|exception|undefined|null|nan)\b', re.I),
    re.compile(r'\b(fastapi|flask|django|react|vue|angular|express|nodejs|spring)\b', re.I),
]]

_TASKS_SIGNALS: list[re.Pattern] = [p for p in [
    re.compile(r'\b(plan|planning|roadmap|schedule|checklist|to[- ]?do|task|'
               r'deadline|milestone|agenda|timeline)\b', re.I),
    re.compile(r'\b(banana hai|banao|banana chahta|banana chahti|guide do|'
               r'kaise karu|kaise karun|steps|syllabus|prepare|'
               r'interview prep|study plan|study guide)\b', re.I),
    re.compile(r'\b(remind|reminder|alarm set|set alarm|deadline.*ka|'
               r'schedule karo|daily routine|weekly plan)\b', re.I),
    re.compile(r'\b(organize|organise|prioritize|prioritise|break down)\b', re.I),
    re.compile(r'\b(aaj|kal|is hafte|next week|monthly|daily|weekly)\s+(kya|plan|task)\b', re.I),
]]

_RESEARCH_SIGNALS: list[re.Pattern] = [p for p in [
    re.compile(r'\b(kya hai|kya hota|kya hoti|kya hote|what is|what are|'
               r'explain|samjhao|batao|difference|difference between|compare|'
               r'vs\.?|versus|pros.*cons|advantages|disadvantages)\b', re.I),
    re.compile(r'\b(history|historical|origin|founded|invented|discovered|'
               r'why did|how did|when did|who is|who was|where is|where was)\b', re.I),
    re.compile(r'\b(define|definition|meaning|matlab|matlab kya|'
               r'in depth|in detail|research|facts|statistics|data)\b', re.I),
    re.compile(r'\b(recommend|recommendation|best.*for|which is better|'
               r'review|top.*list|ranking)\b', re.I),
    re.compile(r'\b(science|physics|chemistry|biology|maths|math|economics|'
               r'geography|technology|politics|law|medicine|health)\b', re.I),
]]

# General is the fallback — no signals needed.


# ── Classifier ──────────────────────────────────────────────────────────────

def classify_intent(message: str) -> RouteResult:
    """
    Classify the user message into a routing category.

    Priority order: memory > coding > tasks > research > general.
    Returns RouteResult with category, label, and confidence flag.

    This function never raises.  Any unexpected input returns 'general'.
    """
    if not message or not isinstance(message, str):
        return RouteResult(ROUTE_GENERAL, ROUTE_LABELS[ROUTE_GENERAL], False)

    # Normalise — lowercase, collapse whitespace
    text = message.strip().lower()
    text = re.sub(r'\s+', ' ', text)

    # Test in priority order
    for category, signals in [
        (ROUTE_MEMORY,   _MEMORY_SIGNALS),
        (ROUTE_CODING,   _CODING_SIGNALS),
        (ROUTE_TASKS,    _TASKS_SIGNALS),
        (ROUTE_RESEARCH, _RESEARCH_SIGNALS),
    ]:
        for pattern in signals:
            if pattern.search(text):
                return RouteResult(category, ROUTE_LABELS[category], True)

    return RouteResult(ROUTE_GENERAL, ROUTE_LABELS[ROUTE_GENERAL], False)


# ── Directive blocks ─────────────────────────────────────────────────────────

_ROUTE_DIRECTIVES: dict[str, str] = {

    # No directive for general — base prompt is already complete.
    ROUTE_GENERAL: "",

    ROUTE_RESEARCH: """\
ROUTING: RESEARCH / EXPLANATION
The user is asking a factual, explanatory, or comparative question.
Guidelines for this response:
- Provide a clear, structured answer. Use ## headings for major sections when the topic has multiple parts.
- Use **bold** for key terms on first use.
- Keep the answer grounded in what you actually know. If you are uncertain, say so explicitly ("I'm not certain, but…"). Do not fabricate statistics, dates, or citations.
- Do not invent URLs, paper references, or website links — the user can search for those.
- If the question has a definitive short answer, give it first, then elaborate.
- Match response language (Hindi/Hinglish/English) to the user's preference as directed above.""",

    ROUTE_CODING: """\
ROUTING: CODING / TECHNICAL
The user has a programming or technical question.
Guidelines for this response:
- Wrap ALL code in fenced code blocks with the language identifier (```python, ```javascript, etc.).
- Explain what the code does in 1–2 sentences before or after the block.
- If the user shows an error or traceback, identify the root cause specifically — do not give generic "check your code" advice.
- Keep code correct and minimal — do not add unrequested features or patterns.
- Prefer idiomatic style for the language (PEP 8 for Python, camelCase for JS, etc.).
- If a library or API is involved that you are unsure about, say so rather than guessing the method name.
- Match response language to the user's preference, but keep code identifiers in English.""",

    ROUTE_TASKS: """\
ROUTING: TASKS / PLANNING
The user is asking for a plan, schedule, checklist, or structured guide.
Guidelines for this response:
- Write a COMPLETE, structured response — do NOT stop after a few points.
- Use ## headings for major phases or sections.
- Use numbered lists (1. 2. 3.) for sequential steps; bullet lists (- item) for parallel items.
- Use **bold** for key action items or milestones.
- Each section should have 3–5 concrete, actionable items.
- End with a brief motivational or summary closing line.
- Do NOT apologise for length — the user explicitly asked for a plan.""",

    ROUTE_MEMORY: """\
ROUTING: MEMORY / PERSONAL FACTS
The user wants to save, recall, or delete a remembered fact or preference.
Guidelines for this response:
- If the user wants to save a fact: use the SAVE_MEMORY tool immediately if key and value are clear. Do NOT ask for confirmation — just save it.
- If the user wants to recall facts: use the RECALL_MEMORY tool. Present results as a clear list.
- If the user wants to delete: use DELETE_MEMORY with the specific key, or '__all__' if they want everything cleared. The UI will show a confirmation modal — you do not need to ask again in text.
- Memory tools require the user to be logged in. If they are not, say so warmly and suggest they log in.
- Do NOT invent or guess stored facts. Only state what the tool actually returns.""",
}


def get_route_directive(category: str) -> str:
    """Return the system prompt directive block for the given category.

    Returns "" for 'general' and for any unknown category.
    """
    return _ROUTE_DIRECTIVES.get(category, "")
