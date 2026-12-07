# Event Automation

A Google Apps Script web app: paste an event URL, Claude AI extracts the details, and the script creates a Google Calendar event with the flyer saved to Google Drive.

---

## How it works

1. You open the web app URL and paste an event page URL.
2. The script fetches the page, sends the HTML to Claude, and extracts title, date, time, location, description, and image.
3. You review and edit the extracted fields, then confirm.
4. The script saves the flyer image to a Drive folder, creates the Calendar event, and attaches the image.

### Multi-date events

If an event page lists several dates — a book club meeting four Mondays in a
row, say — all of them are extracted. The confirmation screen shows every date
with its own start and end time, each editable and removable, plus an **Add
date** button. A banner above states exactly what will be created:

- **Repeating** — dates that fit a pattern become one repeating calendar event
  (`every week on Monday, 4 occurrences (Aug 10 – Aug 31)`).
- **Repeating with a custom date list** — irregular dates still become a single
  event, using an `RDATE` list rather than a rule.
- **Separate events** — only as a fallback, if creating a repeating event fails.

Because it stays one event, the description and flyer live in one place and a
later edit applies to every date.

Two details worth knowing:

- Series are pinned with `COUNT`, never `UNTIL`, so only the dates found on the
  page are ever created — no stray occurrences past the end.
- If one date starts at a different time from the rest, that occurrence is
  adjusted individually after the series is created, and its row is marked
  `diff` on the confirmation screen.

---

## Prerequisites (one-time setup)

1. **Node.js** — https://nodejs.org
2. **clasp** (Google's CLI for Apps Script):
   ```bash
   npm install -g @google/clasp
   ```
3. **Log in to clasp** with the Google account that owns the target calendar:
   ```bash
   clasp login
   ```
4. **Enable the Apps Script API** at https://script.google.com/home/usersettings — toggle "Google Apps Script API" ON.

---

## Script Properties

In the Apps Script editor, go to **Project Settings → Script Properties** and add:

| Key | Value |
|-----|-------|
| `CLAUDE_API_KEY` | Your Anthropic API key |
| `CALENDAR_ID` | The Google Calendar ID to create events on (find it in Calendar Settings → Integrate calendar) |
| `DRIVE_FOLDER_ID` | The Google Drive folder ID where flyer images are saved (the ID at the end of the folder's URL) |
| `TOCKIFY_EMAIL` | The Tockify account email |
| `TOCKIFY_PASSWORD` | The Tockify account password |

---

## Facebook events

Public Facebook event URLs work with no login and no app credentials.

Facebook server-renders the whole event into the page HTML for logged-out
visitors — the "See more on Facebook" dialog is only a client-side overlay
drawn on top of content that is already there. The script fetches the page with
an `Accept: text/html` header (without it Facebook returns a JavaScript shell
containing no event data) and reads the title, exact start/end timestamps,
location, cover photo, and full description out of the embedded JSON.

Two details worth knowing:

- The description is copied **verbatim**. It is never passed through the
  language model to be rewritten, summarised, or shortened.
- Links keep their real destinations rather than Facebook's `l.facebook.com`
  redirect wrapper, whose signed token expires — so they still work from the
  calendar event. Facebook reports link positions as offsets in Unicode
  codepoints while JavaScript indexes strings in UTF-16 units, so
  `fbLinkify_()` indexes a codepoint array; otherwise any emoji earlier in the
  description shifts every href and corrupts it.

If Facebook changes its page format, the app falls back to asking you to paste
the event text in by hand.

---

## Instagram posts

Public Instagram post, reel and IGTV URLs work with no login.

The post URL itself gives us nothing: a plain fetch returns a JavaScript shell,
and the `og:` tags a crawler gets carry a **square 640×640 crop** of the flyer.
The crop cannot be undone by editing the URL — the `stp=` crop specification is
covered by the signed `oh=` token, so a rewritten URL is answered with HTTP 403.

So the script reads `/p/<shortcode>/embed/captioned/` instead, which
server-renders the whole post: the full caption, and the **uncropped original**
image. `/p/`, `/reel/` and `/tv/` all resolve the same shortcode, so every form
is normalised to `/p/`.

The "Never miss a post from …" dialog never comes into it. Like Facebook's "See
more on Facebook" dialog, it is a client-side overlay drawn over content the
server has already sent — and there is no browser in the loop to draw it.

### Reading the flyer

An Instagram caption is usually chatter rather than a listing: "this Saturday,
August 22nd" with no year, a venue named only by `@handle`. The flyer it is
posted with normally states all of it outright.

So extraction runs in two passes. The first reads the caption alone, under
instructions to report only what the caption says and return null for the rest —
a guessed end time is indistinguishable from a stated one afterwards, and would
keep the image closed. If title, date, start time, end time or location came
back empty, a second pass sends the full image to Claude with the caption
beside it and the flyer named as authoritative. A caption that stated
everything never pays for that call.

The image goes to Claude as inline bytes rather than as a URL to fetch:
Instagram's CDN URLs are signed, short-lived and served from a region-specific
host that need not answer someone else's request.

Two details worth knowing:

- The caption becomes the description **verbatim** — never passed through the
  model to be rewritten, the same rule Facebook events follow.
- Instagram writes `@handle` and `#hashtag` links site-relative with a
  `utm_source=ig_embed` tracker. Both are rewritten to absolute, tracker-free
  URLs, so they still work from the calendar event.

If Instagram changes its embed format, the app falls back to asking you to paste
the post text in by hand.

---

## Image flyers

Paste the URL of a flyer image and get an event out of it: the details read off
the picture, the event link decoded from a QR code, and a schedule like
"every 2nd and 4th Saturday every month" created as one repeating event.

The URL is recognised by **content type, not file extension**. The generic path
used to call `getContentText()` straight after fetching, which returns binary
garbage for a PNG; it now checks `blob.getContentType()` first. Sniffing the
response means a CDN URL with no `.png` on the end still works, and it costs
nothing — the bytes are already in hand for both the QR decode and Claude.

The flyer goes to Claude as inline bytes under the usual extraction prompt plus
a preamble naming it a flyer. The description is **transcribed verbatim** from
the text the flyer prints, the same rule Facebook and Instagram events follow —
the source is just pixels this time.

### Reading the QR codes

A flyer usually writes no URL out in text. The one this was built for carries
three QR codes labelled Instagram, Website and Facebook, and nothing else.

Decoding happens server-side through `api.qrserver.com/v1/read-qr-code/`
(goqr.me), which reads all three in one call. The **bytes are POSTed** rather
than the URL handed over as `fileurl=`: measured 2026-09-15, goqr.me's own
fetcher could not reach the Hostinger CDN the flyer sits on, answering
`download error (could not establish connection)`.

**The response shape is the trap worth remembering.** Every code comes back
inside a *single* `symbol[0].data` string, newline-separated, with each code
after the first prefixed `QR-Code:`:

```json
[{"type":"qrcode","symbol":[{"seq":0,"data":
  "https://www.instagram.com/thepeoplesanctuary?igsh=…&utm_source=qr
QR-Code:https://www.facebook.com/profile.php?id=61592091920619
QR-Code:https://peoplesanctuary.org","error":null}]}]
```

Reading `symbol[0].data` verbatim — the obvious thing — gives one unusable
three-line "URL". `parseQrResponse_` splits on newlines and strips the prefix.

### Which code becomes the link

`chooseEventLink` keeps only `http(s)` payloads — QR codes also carry vCards and
wifi credentials — and ranks by host: a ticketing platform (Eventbrite, Luma,
Meetup) first, then any other website, then social. Ties break on order of
appearance, and only on ties: on the test flyer the social codes come **first**
in reading order and the website comes last, so position alone would pick
exactly the wrong one.

The winner replaces the pasted URL as the event's source link. For a flyer the
pasted URL is the image itself, and a "See Website for details" link that opens
a bare PNG is worse than no link at all. A social URL that wins by default has
its tracking parameters (`igsh`, `utm_source=qr`, `fbclid`) stripped first, the
same treatment the Instagram and Facebook paths already give their links.

### The browser fallback

goqr.me is a free service with no SLA, so a second decoder backs it up: when the
server decode comes back empty the page gets `qr_pending` and the image as a
base64 `data:` URI, and decodes it with `@zxing/library`.

It arrives as a `data:` URI rather than by URL because reading pixels back from
a canvas that loaded a cross-origin image throws unless the host sends
`Access-Control-Allow-Origin`, which flyer CDNs generally do not. A `data:` URI
is same-origin by definition.

Two things about that decoder are worth knowing, because both fail *silently*:

- **Its UMD build has no multiple-barcode reader.** `MultiFormatReader` means
  multiple *formats*, not multiple codes, and `GenericMultipleBarcodeReader` is
  absent. Whole-image decoding of the test flyer finds **nothing**, so the page
  tiles the image itself — two scales, each stepped by half a tile — which finds
  two of its three codes in about 150 decodes and half a second.
- **`RGBLuminanceSource` reads a `Uint8ClampedArray` as one byte per pixel.**
  Handing it `getImageData`'s RGBA buffer reads it four times too wide and finds
  nothing at all. The page builds a luminance plane first.

The code it misses is the stylised Instagram one — teal, rounded modules, logo
inset — which zxing routinely cannot read. That is the right way round: social
ranks last, so the fallback loses the code it would have discarded anyway.

If both decoders fail the event still extracts, simply with no source link,
reported through the existing "Could not find:" warning.

### Recurrence stated as a rule

A flyer that says "every 2nd and 4th Saturday every month" states a rule and
states no last date. That collides with the `COUNT`-always invariant above, and
the invariant loses — but only here.

The reasoning is the same one the invariant serves. `COUNT` exists so no date is
created that the source never stated; here an endless rule *is* what the source
stated, and picking a horizon would be the invention. A series expanded to a
year of dates also dies silently when it runs out, with nothing to prompt a
renewal. So extraction returns `recurrence_rule` — an RRULE body with no `COUNT`
and no `UNTIL` — and exactly one date in `occurrences[]`.

A rule fitted from a list of dates is unchanged and still always carries
`COUNT`: it must never outrun the list it was fitted to.

Four details worth knowing:

- **The first date is computed, not extracted.** `nextOccurrences_` walks forward
  from today, so the series starts on the next date the rule actually produces.
  Claude supplies the time; arithmetic supplies the date.
- **A cap is still expressed as `COUNT`.** The confirmation screen offers
  *Ends: Never / After N / On date*, and the "on date" case is converted by
  expanding the rule and counting — so `UNTIL` is still never emitted and there
  is no DST or timezone ambiguity about where a series stops.
- **`plan.dates` holds only the start date** for an open-ended series.
  `findDuplicateDates`, the Drive filename and `tockifyStartMillis_` all read it,
  and none of them should see a date the calendar has not been told about; a
  separate `previewDates` feeds the banner.
- **Editing the start date validates weekday and ordinal, not interval
  alignment.** The rule carries no anchor, so `DTSTART` *is* the anchor and any
  2nd-or-4th Saturday is a legitimate phase. Validating `INTERVAL` too would mean
  inventing an anchor that does not exist. A date that does not fit is refused
  with the reason — "Oct 3 is the first Saturday; this repeats every month on the
  second and fourth Saturday".

While a rule is active the date list is one row and **Add date** is hidden, since
a rule and a hand-built list are contradictory sources of truth. *Use a date list
instead* clears the rule and restores the normal multi-date UI — which is also
the escape hatch if a pattern gets read off a flyer that does not have one.

One bug this work turned up in passing: `/BYDAY=(\d*)([A-Z]{2})/` captures a
single weekday, so `BYDAY=2SA,4SA` was read as `2SA` — both `expandRule_` and
`describeCadence_` silently dropped every 4th Saturday. `parseByDay_` now parses
the list.

---

## Sites that build their pages in the browser

`peoplesanctuary.org` answers a plain fetch with 7,944 bytes of Vite/React
bootstrap: an empty `<div id="root">`, an empty `<title>`, no `og:` tags, no
JSON-LD, and **zero visible characters**. Every word of the event lives in
`/assets/index-*.js`. It is the shape the Instagram section already describes —
"a plain fetch returns a JavaScript shell" — just without a private embed
endpoint to fall back to.

Measured 2026-09-15:

| Page | Visible text | `og:` | JSON-LD | `<title>` |
|---|---|---|---|---|
| peoplesanctuary.org/spooky-saturday | **0** | 0 | no | empty |
| peoplesanctuary.org/events | **0** | 0 | no | empty |
| meetup.com/vegaustin/events | 701 | 6 | yes | present |
| lu.ma/discover | 2,669 | 9 | no | present |

`pageHasNoContent_` requires all four signals to be absent together. Any one of
them means there is something worth sending to Claude, and a page with real text
is never rerouted however sparse its markup.

Such a page is refetched through `r.jina.ai`, which renders it and returns
markdown — 943 bytes in about 4 seconds for the test URL, carrying the title,
the date, both times, the venue **and** the street address.

Reading the JavaScript bundle was the obvious alternative and is the worse one.
It was measured too: 1MB per extraction, every route's text interleaved so the
right event has to be disambiguated by path, extraction coupled to Vite's exact
output shape — and it yields *less*, because some strings sit inside nested
`children` arrays that a `children:"…"` pattern never sees. The street address
and the 4:30 PM start time are both among them.

The proxy is a free service with no SLA, so a rate-limited or failed render is
expected rather than exceptional: it returns null and the app falls back to
pasting.

### Parseable is not successful

The deeper bug this exposed: Claude does not fail on a contentless page. It
returns well-formed JSON with a placeholder title, today's date and `00:00`,
and explains itself in `end_time_note` — for the page above, "the page is a
client-side rendered app with no server-rendered content".

Because that JSON parsed, `extractEventData` reported **success**. The
confirmation screen filled with an event called "Unknown" dated today, and the
paste fallback that Facebook and Instagram offer never fired. `extractionIsEmpty_`
now catches a result with no title, a placeholder title, or no date, whatever
its JSON said.

Only title and date are required. Location, description and image are genuinely
optional and the confirmation screen already warns about them; demanding them
would send real events to the paste flow.

One known gap: the rendered markdown carries no usable image URL, so a flyer on
such a page has to be pasted into the Image URL box by hand.

---

## Description line breaks

The description travels as HTML — `<br>` for a break, `<ul>`/`<li>` for a list.
Claude also pretty-prints it, putting a real newline between the tags, and a
hand edit in the textarea adds more. A browser treats those newlines as
insignificant whitespace; **Tockify's importer renders each one as a break
anyway**. So every `<br>\n` pair arrived on the public calendar as two breaks,
and every newline inside a `<ul>` arrived as an empty bullet:

```
How this meetup works:


  *
  * We'll gather at 6:30 PM and grab tables together.
  *
  * Please order individually at the counter.
```

`normalizeDescriptionHtml_` (`src/Utilities.gs`) drops a newline that sits next
to a `<br>` or a list tag as the duplicate it is, and turns one between two runs
of text into the `<br>` it was standing in for. Runs of `<br>` are otherwise
left alone: the description is copied verbatim, so a blank line the author wrote
is theirs to keep.

It runs in `submitEvent`, at the one point the description reaches the calendar,
rather than back at extraction. The description spends the confirmation screen
in a textarea, and pretty-printed HTML is a great deal easier to read and edit
there than one unbroken line — so the newlines stay until they stop being
useful. Normalizing last also catches the ones a hand edit adds, which an
extraction-time pass never would.

Same reasoning puts `<br><br>` between the description and the source link
`submitEvent` appends, where a `\n\n` used to go: a bare newline reaches Tockify
as a break too, so writing one there would leave that seam looking different
from every paragraph break above it.

---

## Tockify

Events reach Tockify by Google Calendar sync, which carries no image. The script
closes that gap: submitting an event queues a job, and a trigger running every
five minutes sets the flyer as the featured image on the matching Tockify event.
An event Austin Vegan Association hosts is tagged in the same pass.

The image goes over as the **original source URL**, not the Drive copy. Tockify
downloads and keeps its own copy, so the link only has to survive a single
fetch — and `saveImageToDrive` returns a Drive *viewer* page, which would give
Tockify HTML rather than an image.

Matching is on title **and** exact start time. Title alone is not enough, since
repeating events share one. A multi-date event syncs to Tockify as a single
repeating record, so there is one image to set no matter how many dates it has.

The tag is `Austin-Vegan-Association`, and an event earns it when the URL you
submitted is a Meetup event under the `vegaustin` group. That link rides along in
the queued job, so the host is decided from what was pasted rather than from
anything Tockify holds.

`tockifyAvaHost_` (`src/TockifyUtil.gs`) answers `yes`, `no` or `unknown` —
three states rather than a boolean because a canonical
`meetup.com/vegaustin/events/<id>` URL is free to classify, while a `meetu.ps`
share link or a `meetup.com/ls/click` tracking link costs an HTTP round trip.
The `unknown` case is resolved in the background job by following one redirect
hop, so submitting an event never waits on Meetup. A link still not classifiable
after that is reported as an error rather than treated as a `no`: an event that
goes untagged with no signal is the failure this path exists to prevent.

The slug is matched on the URL **path**, for the same reason the Meetup notifier
matches its IDs there. A real entry on this calendar reads:

```
meetup.com/vegaustin/events/313891224/?slug=vegaustin&eventId=307154188
```

so a plain substring test for `vegaustin` also fires on another group's event
that merely carries that query string, tagging events AVA does not host. Two
further rules fall out of the same trap: the match needs an event ID after
`/events/`, so a group's listing page is not read as an event, and the *first*
`/events/` segment decides, so a URL sitting inside a query string cannot win.

Because the tag has nothing to do with the flyer, an event is queued when it has
an image **or** its host group is anything other than a definite `no` — an
AVA event submitted without a flyer still gets tagged, and such a job does only
the tag write. An `unknown` link is queued under the same rule and simply finds
nothing to do once it resolves to another group.

The queue itself is one JSON string in one script property, capped at 9KB. A job
runs from about 180 bytes with no image up to around 630 with both URLs long, so
the ceiling is anywhere between roughly 50 pending jobs and about 14 — assume the
low end. The image URL is the lever there, not the source URL: a Facebook CDN
link carries some 330 characters of signed parameters, where the difference
between a canonical Meetup link and a tracked one is about 120.

Past the cap the job is not stored and the submission warns rather than failing,
because the calendar event, the Drive file and the attachment have all landed by
then and only the Tockify follow-up is missed; the warning tells you to set the
image and tag by hand. That ceiling is far above what a hand-driven tool reaches
in a day, but it is real and it does not correct itself — nothing prunes the
queue, and a sustained Tockify login outage stops it draining at all.

Four details worth knowing:

- Tockify issues no API token. Auth is a session cookie obtained by logging in
  with `TOCKIFY_EMAIL` / `TOCKIFY_PASSWORD`. Enabling MFA on the Tockify account
  breaks this and there is no fallback.
- Cropping is skipped deliberately. Tockify applies crops at display time as CDN
  URL operations, and its cropper defaults to the whole image — so skipping the
  step produces exactly what accepting the default by hand produces.
- `imageIdNg` is the field that sets the image. Writing `imageSets` directly
  returns HTTP 200 and is silently ignored, so the code re-reads the response
  and treats an empty `imageSets` as a failure.
- Tags are a flat top-level array of strings on that same record —
  `tags: ["Austin-Vegan-Association"]`. The public `ngevent` API nests the same
  data at `content.tagset.tags.default`, and copying that shape back is the same
  trap as `imageSets`: an unrecognised field is answered with a silent 200, so it
  would look saved and change nothing. The tag write is verified against the
  saved record for exactly that reason.

If an event has not appeared in Tockify within two hours, the job is dropped and
you get an email saying so. Any other failure drops it on the spot and emails
every problem the job hit rather than only the first. Each of those lines carries
a prefix, and the prefixes come in two kinds that must not be read alike:

- `image:`, `host group:` and `write:` name a stage that failed, whether it
  returned an error or threw. A stage with no line ran and worked — absence is
  the success signal, which is why nothing separately reports what was applied —
  so a lone `host group:` line means the flyer landed and only the tag did not.
  The same rule holds inside the `write:` stage, which sets the image and the tag
  in one request: it names each field that failed to stick, one per line, so an
  unnamed field in that write landed.
- `find:` and `aborted:` mean the job stopped there: the Tockify event lookup
  failed, or an exception outside the image stage cut the run short. Stages
  missing after one of these never ran, so nothing can be assumed about them
  either way.

None of these endpoints are documented or contractual, so failures are loud by
design.

Run `installTockifyTrigger` once from the editor to install the trigger.

---

## Meetup new-event alerts

Meetup has no usable "new event" notification, and events reach the calendar by
hand through this web app — so a newly published event can sit unnoticed for
days. An hourly job watches a list of Meetup groups and emails
`MEETUP_NOTIFY_EMAIL` when one of them has published an event that is not yet on
the calendar.

### Managing the watched groups

The **Manage event alerts** link under the URL box opens `?page=alerts`
(`src/Alerts.html`), where groups are added and removed without touching code.
The page lists each group by its own name (Meetup's feed title), tagged with its
platform; the name links to the group.

The list is platform-neutral (`src/WatchList.gs`). People paste a link to the
group's page, and `WATCH_PLATFORMS` decides which platform it is on:

| Platform  | Recognised | Monitored | Stored id example |
|-----------|------------|-----------|-------------------|
| Meetup    | yes        | yes       | `austin-vegans-v2` |
| Instagram | yes        | not yet   | `atxveg` |
| Facebook  | yes        | not yet   | `groups/austinvegans`, a page name, or `profile.php?id=…` |

A link on a platform that isn't monitored yet is refused with a "coming soon"
message rather than saved, and links to other sites are refused outright. A
Meetup group is only saved once Meetup serves its event feed, so a typo can't
sit in the list looking watched. To switch on a new platform: write its monitor,
add its branch to `watchVerify_` (and `watchForget_` if it keeps per-group
state), and set `monitored: true`. The page needs no change.

- `vegaustin` (`MEETUP_PRIMARY_GROUP`) is always watched and can't be removed
  there. It is also the only group whose events get the Tockify
  `Austin-Vegan-Association` tag — that check lives in `TockifyUtil.gs` and is
  deliberately independent of this list.
- Every other group lives in the `WATCHED_GROUPS` script property, a JSON array
  of `{platform, id, name}`. Until the page first saves it, the older
  `MEETUP_EXTRA_GROUPS` list is read if present, else `WATCH_DEFAULT_GROUPS`.

**A newly added group never floods the inbox.** On the first hourly run that
fetches it, its current upcoming events are recorded as already announced, and
only events published after that are emailed. Groups that have had that
first pass are kept in `MEETUP_BASELINED_GROUPS`; removing a group drops it from
there too, so re-adding it later takes a fresh baseline instead of emailing
everything it published in the meantime.

Events come from Meetup's public iCal feed, `meetup.com/<slug>/events/ical/`,
which needs no auth and no API key. That is why this doesn't scrape the group
page through Claude or hold OAuth credentials for Meetup's GraphQL API.

The "Add it here" link in the mail carries the event URL as `?url=`, so the web
app opens with it already in the box — the mail exists to hand over one URL, and
making you copy it back out defeats the point. `MEETUP_WEBAPP_URL` is the
bookmarked `/exec` URL, hard-coded because `ScriptApp.getService().getUrl()`
only returns a usable value inside `doGet`, never from a time-driven trigger.
Keep it in step with the deployment ID in `deploy.sh`.

### Deciding what counts as "new"

An event is new when it is in the feed but matches nothing on the calendar.
Matching runs two rules, either of which is enough:

1. **The RSVP link.** `submitEvent` appends a source link to every event it
   creates, so most calendar entries carry their Meetup URL. The numeric event
   ID in that URL is an exact identity.
2. **Identical title and start time**, as a fallback for entries created
   directly in Google Calendar with no link at all.

Rule 1 reads the ID from the URL **path**, never the query string. A real entry
on this calendar reads:

```
meetup.com/vegaustin/events/313891224/?slug=vegaustin&eventId=307154188
```

where the query string names a *different* event. Matching on a bare number, on
"the last number", or on `eventId=` silently pairs the wrong events.

Two link shapes on the calendar yield no ID at all — Meetup's `/ls/click`
tracking redirects, and group-level `/events/` URLs. Those fall through to rule
2, and failing that cost one stray email, once.

### Repeat suppression

Notified event IDs are kept in the `MEETUP_NOTIFIED_IDS` script property, so an
event you are slow to add to the calendar is announced once, not every hour.

That set is pruned to the IDs still in the feed — Meetup doesn't reuse event
IDs, so an event that has rolled off can't come back. The prune only runs for
groups that actually fetched: otherwise a single Meetup outage would empty the
set and the next healthy run would re-announce everything.

### Before installing the trigger

Run `previewMeetupCheck` from the editor. It runs the whole pipeline and logs
what it *would* send, sending nothing and storing nothing, so you can confirm it
stays quiet on events already on the calendar. Then run `installMeetupTrigger`
once, **as the account that owns the script** — a time-driven trigger runs as
whoever installed it.

If Meetup ever moves the feed, the job emails you rather than failing silently,
at most once a day.

---

## Deploy

The web app entry point is declared in `src/appsscript.json` (the `webapp`
block: execute as the deploying user, access open to anyone signed in with an
atxveg.org Google account, so board members can use it — everything they do
runs as the owner's account). The
stable `/exec` URL is tied to a fixed **deployment ID** — to keep that URL (and
any bookmarks) stable, always **redeploy that same
deployment** rather than creating a new one.

Use the deploy script:

```bash
./deploy.sh "optional description"
```

It runs `clasp push`, cuts a new immutable version, and redeploys the pinned
deployment to it. The bookmarked URL never changes:

```
https://script.google.com/a/macros/atxveg.org/s/AKfycbx_zs0uCLGSxxB3btHhF3ehvdM_3CL2BHK_P0SuCYyRh2FJ61dv21snaSwisHDCb7Fe/exec
```

> The `/a/macros/atxveg.org/` segment forces the correct Google account
> (an atxveg.org one). With `access: DOMAIN`, opening the plain `/macros/` URL
> while signed into a non-atxveg.org account returns a misleading "file does not
> exist" error.

> ⚠️ Do **not** run `clasp deploy` — it mints a *new* deployment ID and breaks
> the bookmarked URL. For quick testing without versioning, `clasp push` updates
> the `/dev` URL immediately (latest saved code, owner login required).

If you ever need to change *who* can access the app, edit the `access` value in
`src/appsscript.json` and run `./deploy.sh`.

---

## Test

### Locally (fast, no deploy)

Pure logic runs under Node without touching Google at all:

```bash
node tests/run.js FacebookService.gs Extraction.gs RecurrenceService.gs Utilities.gs   # 27 tests
node tests/run.js MeetupService.gs MeetupJob.gs WatchList.gs                          # 17 tests
node tests/run.js TockifyUtil.gs                                                       # 1 test
node tests/calendar.test.js                                                            # 5 tests
node tests/index.test.js                                                               # 6 tests
```

`tests/run.js` loads `.gs` files into a Node `vm` context with `Logger`/`Session`
shims and runs their `test_*` functions, skipping anything named `*_live`.
`tests/calendar.test.js` covers `CalendarService.gs` against a stub that filters
instances by `timeMin`/`timeMax` the way the real API does — a permissive stub
once hid a timezone bug that only appeared against live Google Calendar.

`tests/index.test.js` runs the page's real `showResult` against the shapes
`submitEvent` returns, with the DOM stubbed. It exists because a message gated on
`occurrenceCount > 1` was unreachable for an open-ended series, which carries
exactly one date — the page called an endless series "Event created
successfully!" like any single event. Anything gated on `occurrenceCount` or
`openEnded` belongs there.

`tests/` sits outside clasp's `rootDir`, so none of it is ever pushed.

Don't load `CalendarService.gs` into `tests/run.js`: its
`test_createAndDeleteEvent` and `test_duplicateDetection` are editor-only but
carry no `_live` suffix, so the runner picks them up and they fail on
`PropertiesService is not defined`. `tests/calendar.test.js` is how that file is
covered locally.

### Locally, against the real services

`tests/run-live.js` runs the `*_live` tests under `tests/gas-shim.js`, which
provides `UrlFetchApp`, `Utilities`, `PropertiesService` and `Session` backed by
`curl`:

```bash
node tests/run-live.js Utilities.gs RecurrenceService.gs QrService.gs \
  FacebookService.gs InstagramService.gs Extraction.gs
```

This exists because **`clasp run` cannot reach this project**. It calls an *API
Executable* deployment, and `appsscript.json` publishes only a webapp; producing
one means attaching the script to a standard GCP project and re-running OAuth,
which is not worth risking a deployment whose bookmarked URL is pinned to one ID.

`curl` is what makes the shim possible at all: `UrlFetchApp.fetch` is
**synchronous** and Node's `fetch` is not, so `execFileSync('curl')` is the only
way to keep a `.gs` function's shape intact.

The Claude API key is read from `CLAUDE_API_KEY`, or from
`~/.config/event-automation/claude_api_key` if that is unset. To fill that file
without the key passing through shell history, copy it from Script Properties
and run:

```bash
mkdir -p ~/.config/event-automation && (umask 077; pbpaste > ~/.config/event-automation/claude_api_key)
```

`Calendar` and `DriveApp` are **not** shimmed — anything touching those is still
editor-only.

### In the Apps Script editor (anything touching Google)

Google Apps Script doesn't have a test runner. Each test is a named function you run manually:

1. If you get an `invalid_grant` auth error, re-authenticate first: `clasp login`
2. Run `clasp open-script` to open the Apps Script editor.
3. Select a test function from the function dropdown (top toolbar).
4. Click **Run**.
5. Check results in **View → Executions** (the execution log).

Available test functions:

| Function | File | What it tests |
|----------|------|---------------|
| `test_parseClaudeResponse` | Extraction.gs | JSON parsing logic |
| `test_extractEventData_live` | Extraction.gs | Full extraction against a real URL (edit the URL in the function first) |
| `test_extractFlyerImage_live` | Extraction.gs | A flyer image end to end — runs locally under `run-live.js` |
| `test_fetchRenderedPage_live` | Extraction.gs | The rendering proxy returns a browser-built page — runs locally |
| `test_extractSpaPage_live` | Extraction.gs | A client-side-rendered event page end to end — runs locally |
| `test_decodeQrCodes_live` | QrService.gs | QR decoding against goqr.me — runs locally under `run-live.js` |
| `test_createAndDeleteEvent` | CalendarService.gs | Calendar event creation and cleanup |
| `test_duplicateDetection` | CalendarService.gs | Duplicate event check |
| `test_createRecurringEvent_live` | CalendarService.gs | A repeating series produces exactly the expected instances |
| `test_createRecurringWithException_live` | CalendarService.gs | An occurrence with a different time is patched individually |
| `test_createIrregularSeries_live` | CalendarService.gs | The `RDATE` path materializes on irregular dates |
| `test_processEventUrl_badUrl` | Code.gs | Error handling for unreachable URLs |
| `test_tockifyLogin_live` | TockifyService.gs | Logging in returns a `TKFSession` cookie |
| `test_tockifyUploadImage_live` | TockifyService.gs | An image URL uploads and comes back with a uuid |
| `test_tockifyAvaTagEndToEnd_live` | TockifyService.gs | The AVA tag reaches a real event record. **Drains the whole live queue, and needs a tag cleared by hand first — see below** |
| `test_tockifyIsAvaEvent_live` | TockifyService.gs | Host-group classification, including a real short link resolved over the network |
| `test_tockifyEventGroupShape_live` | TockifyService.gs | Read-only probe reporting where tags live on an authenticated event group |

The CalendarService `*_live` tests create `[TEST]` events and delete them in a
`finally` block.

`test_tockifyAvaTagEndToEnd_live` is the one to read before you run it. It calls
`processTockifyQueue_()`, so it drains the **entire** live queue, not just the job
it added: every other pending job is applied or dropped and emailed in the same
pass. And it has a manual precondition — open the fixture event in the Tockify UI
and remove its `Austin-Vegan-Association` tag first. With the tag already there
the merge is a no-op, the PUT changes nothing, and the check passes on a tag that
predates the run, proving nothing about whether the field is writable. The test
refuses to run rather than pass that way, so `PRECONDITION FAILED` in the log
means exactly that. Its fixture event is already tagged again, so re-point the
four constants at another AVA event before re-running.

To test a live extraction, edit `test_extractEventData_live` in Extraction.gs, replace the URL with a real event URL, push with `clasp push`, then run it from the editor and inspect the execution log output.
