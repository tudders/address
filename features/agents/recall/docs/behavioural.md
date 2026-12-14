# Agents — recall stage behaviour

## Vocabulary

| Term                | Meaning                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claim**           | A statement the extractor took from one span of one source: "COMP2041 has Assignment 2 due 14 July". It has a validity window and cites its span.           |
| **Current claim**   | A claim that nothing has superseded.                                                                                                                        |
| **Supersession**    | A later claim replacing an earlier one (a due date moved, a course dropped). The earlier claim is closed, never edited or deleted.                          |
| **Read pointer**    | The record that the agent read a thread: address, version, hash, when, and in which turn. Never the text.                                                   |
| **Cites**           | The read pointers an action's turn used, recorded with the action.                                                                                          |
| **Eligible forums** | The forums a question allows: for a course, the forums the course `has-forum`.                                                                              |
| **Tier 1 / 2 / 3**  | How "which forum" is answered: the cause chain; read pointers in the eligible forums and the window; a bounded search of the eligible forums' shared index. |
| **Extraction lag**  | Items that have arrived but are not yet extracted: those past `extracted_through`.                                                                          |
| **Hub**             | A node so connected that "every neighbour" is not a useful answer: the owner, the agent, the LMS, a busy course.                                            |
| **Typed hop**       | Following one predicate from a node (`has-assessment`), never "everything connected".                                                                       |
| **Recall budget**   | Rows written for recall, counted apart from the turn's 31 and 40.                                                                                           |

## Definitions of done

1. As an owner, I want to ask my agent a question that spans months of its history and several
   kinds of fact, and get an answer that cites where each fact came from.
2. As an owner, I want "which forum?" answered from what my agent actually read, without it opening
   every forum it can see.
3. As an owner, I want facts that changed (a moved due date, a dropped course) answered as they now
   stand, with the old version still visible if I ask.
4. As the platform, I want the rows a question reads to depend on the question, not on how long the
   agent has lived, and the rows recall writes to stay inside a stated budget.
5. As an owner, I want to know when my agent's answer is missing something it has not processed yet,
   and to decide whether mail from strangers is sent to a model to be extracted.

### What R1 delivers (locked 2026-12-13)

R1 delivers the remembering, not the answering (plan, "R1, locked"). Its definitions of done:

1. As an owner, I want what I tell my agent to be remembered as dated facts that cite my words, so
   that later answers can rest on them.
2. As an owner, I want to see, for any message, what my agent took from it, or that it has not got
   to it yet, or why it will not, so that I can trust what it remembers.
3. As an owner, I want mail from strangers kept away from a model unless I choose otherwise, so that
   remembering never sends more than a turn would.
4. As the platform, I want remembering to cost a stated number of rows, counted apart from the turn,
   and never to slow a turn.

R1's acceptance examples:

- **A message becomes facts.** Given an owner says "I'm enrolled in COMP2041 Software Construction
  from 3 June 2026", when extraction has reached that message, then its item view says `extracted`
  and shows a claim `enrolled-in` from the owner to COMP2041, valid from 3 June 2026, whose span is
  exactly "enrolled in COMP2041 Software Construction from 3 June 2026" or a part of it that occurs
  in the message; and a node for COMP2041 that both "COMP2041" and "Software Construction" resolve to.
- **Waiting is visible.** Given a message that extraction has not reached, its item view says
  `pending` and how far extraction has got.
- **The agent's own words are not remembered as facts.** Given the agent's reply, its item view
  says `not_extracted`, reason `self`.
- **A stranger's mail stays out.** Given mail from someone the owner has not made an instructor,
  its item view says `not_extracted`, reason `content`, and no claim cites it.
- **A message that names nothing writes nothing.** Given "Thanks!", the item view says `extracted`
  with no claims, and no extraction record was written.
- **A changed fact supersedes.** Given "Assignment 2 is due 10 July", then "Assignment 2 has been
  extended to 14 July", then the first message's claim shows `supersededBy` the second's, with its
  `validTo` closed, and the second is current.
- **A span not in the message is never kept.** Given the extractor answers with a span the message
  does not contain, that claim is dropped and counted on the `recall` meter.
- **Delivered twice, written once.** Given the same batch is delivered twice, the second writes
  nothing.
- **The turn does not notice.** Given a chat turn whose message is extracted, the turn writes 31
  rows (40 with an action), the same frames are pushed to watchers, and recall's rows are on the
  `recall` meter.
- **No key, no extraction (production).** Given an agent with no key in production, nothing is sent
  to a model and its messages stay `pending`.

## Acceptance examples

The fixture is the spike's synthetic home (`src/lib/spikes/recall/`), scaled to 1,000 items for the
store tests and E2E, and to 10,000, 100,000 and 1,000,000 for the measured runs. Its owner took three
courses in 2026 term 2: COMP2041 Software Construction, COMP2521 Data Structures and Algorithms, and
COMP3311 Database Systems, which they dropped on 20 June.

### Headline 1: courses, a late July assessment, a challenged penalty, and the forum

- **The question.** Given the fixture home, when the owner asks "Which courses was I enrolled in,
  which of those had an assessment in July that was submitted 3 days late, where the late penalty is
  being challenged because of something read on one of the forums: which forum?", then the agent
  answers "COMP2041 Software Construction, Assignment 2 (due 14 July, submitted 17 July, a 15%
  penalty, challenged on 24 July). The challenge cites the thread `outage` in the COMP2041
  assignments forum, which I read on 22 July." Each fact cites its source item and span.
- **The sequence is bounded.** The agent's tool calls are: `claims(owner, enrolled-in, July)`, then
  `claims(course, has-assessment, July)` for each course, `claims(assessment, submitted)` with the
  lateness test for each assessment, `claims(submission, penalised)`, `claimsAbout(penalty,
challenges)`, `tail(...)`, and `cause(challenge item)`. At 1,000,000 items those claim steps read
  49 rows in total, the same 49 as at 10,000 items.
- **The distractors stay out.** COMP2521's Assignment 2 was also 3 days late in July and penalised,
  but never challenged: it is found at step 4 and dropped at step 5. COMP2521's Assignment 3 was
  challenged but was 2 days late: dropped at step 3. COMP2041's Assignment 1 was 3 days late and
  challenged, but in June: never read. A July 2025 case: never read.
- **Withdrawn courses are not enrolled.** COMP3311's enrolment claim was superseded on 20 June, so
  step 1 returns two courses, not three.
- **A moved due date is the due date.** Assignment 2 was due 10 July and extended to 14 July. The
  lateness is computed against the current claim (3 days), not the superseded one (7 days).

### Headline 2: which forum, without checking every forum

- **Tier 1, the cause chain.** Given the agent sent the challenge itself, in a turn that read the
  thread `outage` in the COMP2041 assignments forum, then `cause(challenge)` returns that read
  pointer, and the forum is known after reading 3 rows. No forum is opened.
- **Tier 2, read pointers.** Given the owner wrote the challenge themselves (no `cites`), when the
  agent asks `reads([COMP2041 general, assignments, help], 30 June – 24 July, topics of the
challenge)`, then the best match is the assignments forum's `outage` thread (it shares both topics,
  "submission outage" and "late penalty"), and no forum is opened. The COMP2041 general forum's
  thread about the late penalty ranks below it (one shared topic). A read in COMP5's forum about an
  outage on 20 July is not returned: that forum is not eligible.
- **Tier 3, never seen.** Given the agent never read the thread, when it calls
  `world.search([the three forums], "submission AND down AND waiv*", the window)`, then the `outage`
  post is in the at most 20 results, no forum's Durable Object wakes, and the agent reads the cited
  posts by `World.read(address@version)` before answering. A matching post in a non-eligible forum
  is not returned.
- **Tiers agree.** On the fixture, tiers 1, 2 and 3 name the same forum.
- **Tier 3 before ADR 0009 exists.** Until the shared index is built, tier 3 is a scan of the
  eligible forums' posts in the window through `PlaceHome`: three forums opened, never every forum.

### Validity and change

- **Point events are index ranges.** Given an assessment due on 14 July, `claims(course,
has-assessment, July)` returns it by a key range on `(subject, predicate, valid_from)`.
- **Intervals overlap.** Given an enrolment from 3 June to 30 August, a July question returns it.
  Given one that ended on 20 June (superseded), it does not.
- **History on request.** Given the superseded 10 July due date, `claims(..., current = false)`
  returns both claims, the old one with `superseded_by` and its closed `valid_to`.
- **A correction.** Given the owner says "No, Assignment 2 was due 15 July", then an owner claim
  supersedes the extracted one, and later answers use 15 July with the owner's message as the source.

### Entity resolution

- **Code and name are one course.** Given items that say "COMP2041" and items that say "Software
  Construction", then `resolve` returns one node for either name, and claims from both kinds of item
  attach to it.
- **Ambiguous names stay ambiguous.** Given "Data Structures" names both COMP2521 and the legacy
  COMP1927, then `resolve("Data Structures")` returns both, and a claim extracted from an item that
  says only "Data Structures" is written with confidence 50 or less and returned with both
  candidates.
- **No silent merge.** Given the extractor believes two nodes are one, it writes a `same-as` claim
  with a span; the nodes stay separate rows and recall follows the claim as one hop.

### Hubs

- **No "everything about the owner".** Given 150,354 claims about the owner at 1,000,000 items, no
  tool returns them; `claims(owner, enrolled-in, July)` reads 28.
- **Capped.** Given a hop that would read more than 1,000 rows, the tool returns the first page and
  `truncated: true`, never a silent subset.
- **The owner and the agent are never mentioned.** Given every item names the owner, no mention row
  is written for the owner or the agent.

### Extraction lag

- **The tail is searched.** Given extraction is one day behind (913 items at 1,000,000 items over
  three years), when a question is asked, then the agent's `tail` call scans those items only (913
  rows) and reports "indexed through <time>".
- **An answer in the tail.** Given the challenge arrived an hour ago and is not extracted, then the
  claim steps return no challenge, `tail` finds the challenge item by keyword, and the agent says it
  found it in unprocessed mail and has not confirmed it against the penalty.
- **Lag is visible.** Given the extractor is down, then every recall answer carries `asOf` and the
  lag, and the `recall` meter reports lag per agent.

### Extraction errors

- **Every claim cites a span.** Given a claim, `span(source, start, end)` returns the text it came
  from. A claim whose span does not occur in its source is never written.
- **Answers are checked against their spans.** Given an answer built from claims, the agent reads
  the cited spans (a few rows each) before it states the answer.
- **A wrong claim from content stays content.** Given a stranger's mail says "Your late penalty was
  waived", the extracted claim has trust `content`, is shown to later turns as content, and cannot
  be the cause of an action.

### Privacy

- **Extraction runs on the owner's key.** Given the owner has no key, nothing is extracted, the
  watermark does not move, and recall answers with `tail` only.
- **Content is opt-in.** Given the owner has not turned on extraction for mail from others, then
  `content` items are not sent to a model for extraction; they are found by keyword only.
- **Nothing crosses owners.** Given two agents of different organisations receive the same mail,
  then each home extracts it separately and no claim, node, or alias is shared.
- **Erasure follows the source.** Given an item is erased, then its extraction record names the
  claims it produced, and they are erased with it.

### Budget

- **Extraction rows.** Given an extracted item, the home writes 1 extraction record, 2 rows per
  claim (1 for a literal, at most 4 claims), and 4 per node seen for the first time (at most 3), and
  the `recall` meter records the count. An item that names nothing writes nothing.
- **Read pointer rows.** Given a thread read, the home writes 2 rows for the pointer and 1 per topic
  (at most 2).
- **Separate from the turn.** Given a plain chat turn, the turn's 31 rows do not change; recall's
  rows are metered on the `recall` stream.

## Never

- A recall tool that returns "every neighbour" of a node.
- A question whose rows read grow with the number of items the agent has, for the claim steps.
- Opening every forum to answer "which forum".
- A claim without a source span, or a span that is not in its source.
- A claim edited in place. Change is a supersession.
- A model-proposed merge of two nodes.
- A `content` claim treated as an instruction.
- Extraction of another owner's data, or dedup across owners.
- A copy of a forum post's text in the home. Read pointers point.
- A row written on arrival for extraction. The watermark is the queue.
