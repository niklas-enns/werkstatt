# How werkstatt evolved

Stories from building and using werkstatt: what happened, and what changed in werkstatt
because of it. Newest at the bottom.

---

## The reviewer forgot to say whether the change passed

**2026-11-02** · `daf12b2`, `0516609`

**What happened:** The first version asked the reviewer to end its free-text review with a
verdict line. In the first real run, it simply left that line out – the orchestrator had
nothing to evaluate.

**What changed:** The review became structured output with a fixed schema (verdict,
findings with a `blocking` flag, open questions). The first attempt still returned
nothing: an agent's tool list is an allowlist, and `StructuredOutput` wasn't on it.

**Lesson:** Anything the orchestrator decides on must come as data, not as prose the model
is asked to format.

---

## The verify gate trapped the implementer

**2026-11-03** · `9fe5d37`

**What happened:** The Stop hook refused to let the implementer finish while `verify` was
red. When the implementer couldn't go on without a decision by the user, it couldn't stop
either – the session ran until the context was used up.

**What changed:** The hook gives in after three rejections; the orchestrator checks
`verify` itself anyway. `--max-turns` got a default of 150.

**Lesson:** A guardrail needs an exit. "Stop and explain" has to stay possible.

---

## An agent could have deleted the locks

**2026-11-03** · `515e005`

**What happened:** The orchestrator trusted the lock manifest in `.werkstatt/locks/` to
detect changed tests. An agent that deleted the manifest – or the tests – would have gone
unnoticed.

**What changed:** After the test phase the orchestrator keeps its own copy of the tests in
memory and compares against it after every round. Partial tests from an aborted
test-writer are discarded, so they can't be locked by accident.

**Lesson:** Don't let the thing you guard against hold the evidence.

---

## Mixed-language specs

**2026-11-08** · `104dc5e`, `410d7d8`

**What happened:** werkstatt followed the user's language. The result were specs with
English format keywords around German prose – and in the end-to-end run, implementer and
reviewer answered in English anyway.

**What changed:** werkstatt works in English throughout: interview, specs, tests, reviews.

---

## Two worlds, then one

**2026-11-10** · `d181f90`, `ddf2d93`

**What happened:** In 0.1, project setup and the spec interview were Claude Code skills;
everything after them ran through the orchestrator. Two entry points, a plugin, and a
Python hook script.

**What changed:** `werkstatt init` and `werkstatt spec` became agents run by the
orchestrator in the terminal. The plugin was dropped; the hooks became in-process SDK
callbacks. Node and git are the only requirements.

---

## "Why don't I just use Claude?"

**2026-11-15** · `a6c14dc`

**What happened:** Presenting 0.1 to colleagues, one was surprised that the user doesn't
work in Claude Code but runs a CLI that delegates to agents.

**What changed:** Nothing in the design – the inversion is the point: the guardrails only
hold if the model doesn't control the process. The README got a section "Why a CLI and
not Claude Code?" that says so, and names the price (a plainer interface).

---

## "Which standard is the spec format?"

**2026-11-15** · `a6c14dc`

**What happened:** The second question from the same presentation. Honest answer: none –
the format was werkstatt's own from the first commit, without a recorded decision. We
weighed Gherkin (`Feature` / `Rule` / `Scenario`, a parser for deterministic checks) and
EARS for the rules.

**What changed:** The format stays. The README explains where it comes from: Given / When /
Then from BDD, not Gherkin, because the test-writer writes tests in the project's own
framework – the spec has to be unambiguous, not executable.

---

## The 435-line spec

**2026-11-29** · no change yet

**What happened:** `werkstatt spec` produced a 435-line spec with 42 acceptance criteria
for a single MCP tool. Reviewing it in detail was annoying. The content was good; roughly
half the length came from form: every fact stated in Rules, the Errors table and again in
the criteria; one criterion per variant instead of a table; implementation details (class
names, test hooks).

**What changed:** Deliberately nothing yet – noted, to be acted on if it happens again.

**Why it matters:** werkstatt moves the human review from code to spec. That only pays off
if the spec is much shorter than the code.

---

## Tests that couldn't compile

**2026-11-29** · `f4a5974`

**What happened:** A spec required architecture tests with ArchUnit and left adding the
dependency to the implementation. The test-writer may not change build files, so its tests
couldn't compile – it aborted the run, correctly, with a proposal.

**What changed:** The interviewer checks whether the project has the test libraries the
criteria need and lists missing ones under "Test dependencies" in the spec. The
test-writer may add exactly those, in test scope. The decision stays with the user, at
approval.

**Lesson:** A gap that only the last agent in the chain can notice should be caught by the
first one.

---

## Implemented, tried – and it doesn't fit

**2026-11-29** · `dcd5ff1`

**What happened:** A feature was implemented, verified and reviewed. Trying it by hand
showed it was wrong: the tool took Kimai project and activity IDs, which nobody knows by
heart. werkstatt had no way to change an implemented spec: by hand, the spec had to be
edited, all its tests unlocked and deleted (or the test-writer is skipped), and the run
started again. It happened twice in one day.

**What changed:**
- `werkstatt revise <spec> "<what doesn't fit>"` – the interviewer changes that spec in
  place, records the reason under "Decisions", and the spec goes back to draft.
- `run` remembers which version of the spec the tests were derived from
  (`.werkstatt/locks/specs.json`). If the approved spec has changed, it derives the tests
  again and has the implementer adapt the existing code, with the spec's diff as context.
- Specs are now locked for agents in `run` sessions – before, the implementer could have
  edited the spec.

**Lesson:** Acceptance tests prove the code matches the spec, not that the spec matches
what the user wants. Trying it out stays a human step, so changing course has to be cheap.

---

## New spec or revision?

**2026-12-01** · `9251fe1`

**What happened:** Two days after `werkstatt revise` existed, the first real case: the
tool for creating timesheet entries only accepted dates in the current month, and at the
start of a month, entries at the end of the previous month should be possible too. The
user's question: how do I know whether that's a revision of the existing spec or a new
spec? The answer had a hard technical reason behind it: the existing spec rejected
previous-month dates in a rule, an acceptance criterion, an error message and under "Out
of scope". A new spec would contradict the old spec's locked tests – the implementer
can't touch those, so the run could only fail.

**What changed:** The user shouldn't have to make that call. When `werkstatt spec` reads
the existing specs, the interviewer now checks whether the idea changes one of their rules,
criteria, error messages or out-of-scope points. If so, it writes nothing and points to
`werkstatt revise <id>`, naming the parts it touches. As a deterministic backstop, the
orchestrator denies `werkstatt spec` any change to an approved spec.

**Lesson:** A new command creates a new decision for the user. If werkstatt can tell
which one is right, it should make that decision – or at least name it.

**The bigger picture:** This is a general problem of spec-driven development – what happens
to a spec after it has been implemented? Birgitta Böckeler distinguishes *spec-first*
(the spec drives the implementation and is then left behind), *spec-anchored* (the spec is
kept and changed along with the feature) and *spec-as-source* (only the spec is edited).
As soon as specs live on, "new spec or change the old one?" needs an answer. Tools answer
it differently: GitHub Spec Kit writes one spec per feature and checks consistency only
within a feature, so contradictions between feature specs go unnoticed. OpenSpec keeps the
current behaviour in one place and makes every change a delta (added, modified, removed
requirements). BDD's living documentation shows a contradiction as a failing scenario.

werkstatt started out spec-first with one spec per feature; `werkstatt revise` makes it
spec-anchored. What it adds: because the old spec's acceptance tests stay locked, a
contradiction between specs becomes a hard failure instead of silent drift. That's what
forced the question here – annoying, but it's the mechanism that keeps specs and code from
drifting apart. What's still missing is a single place describing how the system behaves
as a whole, as OpenSpec has; and spotting the contradiction is up to the interviewer, a
model.

---

## Smaller lessons

- **The interview pointed to the wrong next step** (`b7793f1`): the agent recommended a
  skill on its own. Next steps are now fixed text from the orchestrator.
- **Rework with nothing to do** (`c183d33`): a `NEEDS_WORK` review without blocking
  findings sent the implementer an empty list.
- **Docs that described the wrong rule** (`d62469f`): the agent instructions claimed
  chained shell commands are denied; in the real run, Claude Code allowed them when each
  part was allowed.
- **A path with a space** (`0d1f256`): `URL.pathname` keeps percent-encoding, so a checkout
  under "Mein Projekt" couldn't find its own files.
- **A leftover file** (2026-11-29): the implementer left an empty `Probe.java` in the
  production code; the reviewer only noted it as non-blocking. No change yet.
