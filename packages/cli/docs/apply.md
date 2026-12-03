# Apply

`kalup apply <plan-file> [--yes | --approve <writesHash>]` applies a plan saved by `kalup plan --out` to the target it names. `kalup apply [--target <name>] [--take config <selector>] [--yes]` plans the target now and applies that plan through the same checks: at a terminal it prints the whole plan first, as `plan` does, then asks. Apply writes custom objects, property groups, properties, pipelines, stages and associations.

This page is the reference. For the walk-through with examples, see [kalup apply](https://kalup.dev/docs/commands/apply) on the website.

## Approval

A plan with any effect (a write, adoption, release, delete or state-only update) needs one approval:

- **A person at a terminal**: stdin and stderr are terminals, no `--json`, `CI` unset. Apply prints the target, portal, account type, protection, each step in words from its data (never the plan's titles, with a differing portal name) and the counts, then asks for the target name and, for deletes and takeover option removals, the number of destructive steps. A wrong answer or the end of input is `E_CANCELLED`.
- **`--yes`**: an unprotected target, no step Kalup derives as risky or destructive, at most the target's `yesLimit` (default 25; `0` turns `--yes` off) writes, adoptions and releases. It trusts the file once its digest matches, never past the risk or delete rules.
- **`--approve <writesHash>`**: a reviewed CI job. The digest must equal the file's recomputed `writesHash` (`E_APPROVE_MISMATCH`), and the target must name its own `credentials.write`, read from the process environment, with no `.env` defining it (`E_APPROVE_CREDENTIAL`). It covers protected targets and risky steps, and shows only that the writes equal a reviewed digest, not that a review happened. A write key exported in a workstation shell satisfies it too, so keep that key only in CI. Agents never pass it.

Every delete, and every option removal takeover asks for, needs the person at a terminal. Otherwise apply stops with `E_APPROVAL_REQUIRED`, exit 4, printing the command, and, when `--yes` would cover the plan, the saved-plan route below. Without a plan file, a protected target applies only for the person at a terminal; with no terminal apply stops after the portal guard, before it plans (`E_PROTECTED_SAVED_PLAN`, exit 4). In CI, save the plan with `kalup plan --out` and apply that file after review.

The terminal question stops an over-eager agent, not a hostile one: anything with a shell on the machine can read its keys.

## What apply checks

Before any write, in order:

1. The file is `plan/1` from this release line (`E_PLAN_VERSION`, `E_PLAN_INVALID`), and `writesHash` and `planId` recomputed from it match (`E_PLAN_DIGEST`). A plan with nothing to apply exits 0 with no request.
2. `kalup.config.ts`: the target is declared and pins the plan's portal (`E_PLAN_DESTINATION`). Later config edits change nothing it writes.
3. The write key (`credentials.write`, else the read key) passes the portal guard. Every request, reads included, uses it.
4. The policy equals the plan's: `protected`, `drift`, `adopt`, `allowDestroy`, `yesLimit` and the objects in takeover (`E_POLICY_CHANGED`); each step's API version is current and unexpired, and the normalizer versions match (`E_PLAN_VERSION`).
5. Every step but a release is on an object `kalup.config.ts` declares, the name bindings match the target's name overrides, and no two steps but releases resolve to one portal resource (`E_BINDING_CHANGED`).
6. Each delete has a `destroy` tombstone in `hubspot/removed.ts` or takeover's leave (takeover mode, in the pull scope, not excluded), a delete labelled `takeover` has takeover's leave whatever `hubspot/removed.ts` says, is gone from config, and no address in config names its portal resource, read as data (`E_PLAN_DELETE`). The object files also tell takeover's option removals from config's own.
7. Approval, then the portal lock (`E_LOCKED`).
8. State: a plan already applied with outcome `done` exits 0 ("Already applied"); otherwise lineage and serial equal the plan's (`E_STATE_CHANGED`).
9. A fresh read of each object the plan changes, its pipelines when a step touches one, and of the schemas list for a custom object (`E_INCOMPLETE` on a 403, `E_BINDING_CHANGED` for another type ID). Every `expect` must hold (`E_PLAN_STALE`), a delete's covering each field its base holds. Kalup derives each step's risk, labels and blocked status again (`E_PLAN_RISK` when the plan states less); a takeover removal needs `allowDestroy`, and never takes a HubSpot-defined property; a delete labelled `takeover` is a property or group on an object in takeover mode that `hubspot/removed.ts` neither names nor covers, never a custom object, pipeline, stage or association; a custom object's display fields name only properties HubSpot gives every custom object, the read found, or the plan creates.
10. Three calls per write plus the reads use at most half of HubSpot's daily remainder (`E_BUDGET`).

## Running the steps

Apply records `lastApply.outcome: running`, then runs the steps one at a time: custom object creates, groups, properties, the display fields of new custom objects, custom object updates, pipeline creates, stage creates and updates (those that close a stage first, so a ticket pipeline keeps a closed stage), pipeline updates, plain association creates, label creates, label updates, releases, then deletes: association labels, plain associations, properties, groups, stages, pipelines, custom objects. Each write reads the resource again and compares it with `expect`, builds the request from that read, sends it once, and reads it back for up to 60 seconds, saying so on stderr after a few seconds.

- A property update sends the approved fields with the live `type` and `fieldType`; options go as the full live list with the approved changes, new ones last.
- A pipeline create sends its stages with it. A stage update sends only the approved fields. A stage order change moves each stage that is out of place onto the slot of the stage it follows, one request each, reading the pipeline before each move: HubSpot renumbers the pipeline when a stage lands on a taken slot. If a move waits out a rate limit, the step stops stale; plan again to see what is left. Kalup never sends a pipeline PUT, which deletes every stage it does not name.
- A new custom object is created with its name, labels and description, and its primary display property when HubSpot gives every custom object that property, else `hs_object_id`. Its groups and properties follow, created on the type ID HubSpot returned. HubSpot makes the group `<name>_information` with the object, so when the object file lists that group, apply gives it config's label instead of creating it, and records it adopted. Once they have run, one schema update sets the display, required and searchable properties, since HubSpot refuses a field naming a property it does not hold. Apply derives that update from the create step and reports it inside the create's report as `display` (`outcome`, and `units`, `issue` when present), on an indented line under the create in the text. The create's own `outcome` stays the create's, and the run's outcome and exit code count the update too. When a property it names did not finish, it is `not-run`; the create stays `done`, and the next plan sets the fields as an update. A create HubSpot answers with a custom object a read in the run listed, or one the schemas list shows made before the answer, made nothing: it is `uncertain`, and nothing on the object runs.
- A custom object update sends every field of the schema, from a read made right before it, with the approved changes: HubSpot can set fields left out of a partial update back to older values. Custom objects are read from the schemas list, never the single read, which lags. A custom object delete archives it: HubSpot refuses while the object holds records, and Kalup never purges it.
- An association is read from both labels lists of its pair, by the name the schema read gives, else by the type IDs state records or the create answered with: HubSpot's schema read lists a new name only minutes after the create. A label update sends both labels with the type ID of its direction. A delete is done when neither list holds the association. State records each association's two type IDs.
- A pipeline or stage is read back with a GET of its pipeline. A stage delete is done only when that read lacks the stage: HubSpot answers 204 to a delete of any stage, one that does not exist included.
- A 429, 423 or 477 is waited out three times, reading again before each resend. A daily 429 stops the run.
- A timeout, network failure or 5xx is `uncertain` and never resent: HubSpot documents no idempotency keys. Only reading back the approved values settles it (`E_UNCERTAIN_WRITE`).
- A value HubSpot stores differently is `W_UNVERIFIED`: state records both, and the next plan notes it instead of writing again.
- A delete runs only once every earlier step verified. HubSpot keeps an archived property restorable in its UI for 90 days, and an archived custom object in its archive until someone purges it; a deleted pipeline, stage or association is gone for good.

State is saved after each step that changes an entry, then the outcome: `done`, `partial` or `uncertain`. Each request is journaled in `.kalup/journal/portal-<id>/`, never with a key or body. SIGINT or SIGTERM stops before the next request and saves state. A second one exits at once, unless it comes within a second (npx passes one Ctrl-C on twice).

## Outcomes and exit codes

Each step in `data.steps` is `done`, `unverified`, `uncertain`, `rejected`, `stale`, `not-run` or `blocked`; a blocked one carries the plan's `reason`. The text ends every run, `Nothing to apply` included, with `N blocked, not run:` and each blocked address, reason and detail, and with `N values differ between config and HubSpot ... held, not written:` and the `kalup plan` command that shows them and how to settle them.

| Exit | When |
|---|---|
| 0 | Every effect verified, nothing to apply, or already applied |
| 1 | A check refused, or no write could have landed and no state entry changed |
| 3 | Config invalid |
| 4 | The portal guard, `E_APPROVAL_REQUIRED`, `E_APPROVE_CREDENTIAL` |
| 5 | A write landed or may have, or a state entry changed, and not every effect verified |

## Recovery

There is no resume and no rollback. After a run that did not finish, run `kalup plan --target <name>`: it compares the portal with the kept state. A property an interrupted create made shows as an adopt, never a second create.

## Limits

A read and the write after it are not atomic: an edit in HubSpot between the two is overwritten for that field. The lock keeps apart one user's commands on one machine only; in CI, one workflow per portal applies, in a concurrency group. A delete checks no use first; HubSpot refuses to archive a property a workflow, list, form or calculation uses, and apply names each use.

## Applying when an agent prepares the plan

An agent such as Claude Code can prepare an apply but should not approve it: its shell is not a terminal, so `apply` stops with `E_APPROVAL_REQUIRED`, and a person running `apply --target <name> --yes` approves a new plan made at that moment, not the one they reviewed. Use the saved plan instead:

1. The agent runs `kalup plan --target <name> --out` and shows the plan.
2. The person reviews it and runs `kalup apply .kalup/plans/<target>-<planId>.json --yes`. Apply checks the file's digest, so exactly the reviewed plan is applied, or nothing.

`kalup apply --target <name> --yes` prints the plan ID and `writesHash` of the plan it made on stderr before any write, for example `Applying plan pl_3f9a1c2b7d4e, writesHash sha256:..., approved by --yes`. The plan ID is the start of the digest, which covers the target, its policy, the state serial and every write, so a plan made from the same config against the same portal and state gets the same ID: a person can compare it with the plan shown earlier. The writes start right after the line, so it is a check, not a gate: when the IDs differ, what ran was not the plan reviewed, and `kalup plan --target <name>` shows where the portal now stands. The saved-plan route above is the gate. The line is not printed under `--json`.

