/**
 * Hourly watch on the watched Meetup groups (meetupWatchedGroups_). Emails MEETUP_NOTIFY_EMAIL
 * when a group has published an event that is not yet on the Google Calendar.
 *
 * Meetup has no usable "new event" notification, and events reach the calendar
 * by hand through the web app, so without this a new post can sit unnoticed for
 * days.
 */

var MEETUP_NOTIFIED_KEY = 'MEETUP_NOTIFIED_IDS';
var MEETUP_ERROR_STAMP_KEY = 'MEETUP_ERROR_LAST_SENT';
var MEETUP_ERROR_THROTTLE_MS = 24 * 60 * 60 * 1000;
var MEETUP_BASELINED_KEY = 'MEETUP_BASELINED_GROUPS';

/**
 * Trigger entry point. Installed hourly by installMeetupTrigger().
 */
function checkMeetupForNewEvents() {
  meetupRun_(false);
}

/**
 * Dry run: reports what would be emailed without sending anything and without
 * touching stored state. Run this from the editor before installing the
 * trigger — it is how "the first run stays silent" gets verified rather than
 * assumed.
 * @returns {string} The same summary written to the log.
 */
function previewMeetupCheck() {
  var summary = meetupRun_(true);
  Logger.log(summary);
  return summary;
}

/**
 * One pass over every configured group.
 * @param {boolean} dryRun - When true, send no mail and persist no state.
 * @returns {string} Human-readable summary.
 */
function meetupRun_(dryRun) {
  var lines = [];
  var allEvents = [];
  var seenBySlug = {};
  var failedSlugs = [];
  var groups = meetupWatchedGroups_();
  var baselined = meetupBaselinedLoad_();
  var notified = meetupNotifiedLoad_();
  var newlyBaselined = [];

  // 1. Fetch every group. A group that fails is recorded, not fatal — another
  //    group's events should still be reported.
  for (var i = 0; i < groups.length; i++) {
    var slug = groups[i];
    var result = meetupFetchGroupEvents_(slug);

    if (result.error) {
      failedSlugs.push(slug);
      lines.push('ERROR ' + slug + ': ' + result.error);
      if (!dryRun) meetupNotifyError_('feed:' + slug, result.error);
      continue;
    }

    seenBySlug[slug] = {};

    // A group seen for the first time (just added on the alerts page) has its
    // current events recorded as already announced, not emailed: "new" means
    // published after the group was added, not every event it already had.
    if (baselined.indexOf(slug) === -1) {
      for (var b = 0; b < result.events.length; b++) {
        notified[result.events[b].id] = slug;
        seenBySlug[slug][result.events[b].id] = true;
      }
      newlyBaselined.push(slug);
      lines.push(slug + ': first check, ' + result.events.length +
        ' existing event(s) recorded without emailing');
      continue;
    }

    for (var j = 0; j < result.events.length; j++) {
      var ev = result.events[j];
      ev.slug = slug;
      allEvents.push(ev);
      seenBySlug[slug][ev.id] = true;
    }
    lines.push(slug + ': ' + result.events.length + ' upcoming event(s) in the feed');
  }

  // Saved before anything below can return early, so a baseline is never
  // forgotten and re-taken as a burst of email.
  if (!dryRun && newlyBaselined.length) {
    meetupNotifiedSave_(notified);
    meetupBaselinedAdd_(newlyBaselined);
  }

  if (!allEvents.length) {
    // Nothing fetched successfully, or genuinely no upcoming events. Either way
    // there is nothing to compare and pruning here would be destructive.
    lines.push('No events to check; leaving stored state untouched.');
    return lines.join('\n');
  }

  // 2. Read the calendar across the span the feed covers.
  var calEntries;
  try {
    calEntries = meetupLoadCalendarEntries_(allEvents);
  } catch (e) {
    var msg = 'could not read the calendar: ' + e.message;
    lines.push('ERROR ' + msg);
    if (!dryRun) meetupNotifyError_('calendar', msg);
    return lines.join('\n'); // newness is undecidable — email nothing, prune nothing
  }
  lines.push('calendar: ' + calEntries.length + ' event(s) in range');

  // 3. Decide, and notify.
  var newCount = 0;

  for (var k = 0; k < allEvents.length; k++) {
    var event = allEvents[k];

    if (notified[event.id]) continue;
    if (meetupIsOnCalendar_(event, calEntries, meetupFormatLocal_)) continue;

    newCount++;
    lines.push('NEW  ' + event.title + '  ' + event.url);

    if (dryRun) continue;

    // Record only after the send succeeds; marking first would let a transient
    // mail failure suppress this event permanently.
    if (meetupSendNewEventEmail_(event)) {
      notified[event.id] = event.slug;
    }
  }

  if (!newCount) lines.push('No new events.');

  // 4. Prune, then save. Meetup never reuses event IDs, so once an event drops
  //    out of the upcoming feed its ID is dead weight. Only groups that fetched
  //    successfully are pruned — otherwise one Meetup outage would wipe the set
  //    and the next good run would re-email everything.
  if (!dryRun) {
    meetupNotifiedSave_(meetupPruneNotified_(notified, seenBySlug, failedSlugs));
  }

  return lines.join('\n');
}

/**
 * Loads calendar events spanning the feed, reduced to what matching needs.
 *
 * The window is padded by a day on each side so it does not depend on timezone
 * arithmetic — it only has to be wide enough to contain the candidates.
 *
 * @param {Array<Object>} meetupEvents
 * @returns {Array<{meetupIds: Array<string>, title: string, start: Date}>}
 */
function meetupLoadCalendarEntries_(meetupEvents) {
  var DAY = 24 * 60 * 60 * 1000;
  var latest = 0;
  meetupEvents.forEach(function (e) {
    var t = meetupApproxInstant_(e.startLocal);
    if (t > latest) latest = t;
  });

  var calendarId = PropertiesService.getScriptProperties().getProperty('CALENDAR_ID');
  if (!calendarId) throw new Error('CALENDAR_ID script property is not set');

  var events = CalendarApp.getCalendarById(calendarId)
    .getEvents(new Date(Date.now() - DAY), new Date(latest + 2 * DAY));

  return events.map(function (e) {
    var desc = '';
    try { desc = e.getDescription() || ''; } catch (err) { desc = ''; }
    return {
      meetupIds: meetupIdsInText_(desc),
      title: e.getTitle(),
      start: e.getStartTime()
    };
  });
}

/**
 * The Apps Script half of the comparison injected into meetupIsOnCalendar_.
 * @param {Date} date
 * @param {string} tzid
 * @returns {string} 'yyyyMMddTHHmmss' in tzid
 */
function meetupFormatLocal_(date, tzid) {
  return Utilities.formatDate(date, tzid, "yyyyMMdd'T'HHmmss");
}

/**
 * Sends one "new event" email.
 * @param {Object} event
 * @returns {boolean} true when the send succeeded
 */
function meetupSendNewEventEmail_(event) {
  var when = Utilities.formatDate(
    new Date(meetupApproxInstant_(event.startLocal)), 'UTC', 'EEEE, MMMM d, yyyy'
  ) + ' at ' + meetupPrettyTime_(event.startLocal);

  var body =
    event.title + '\n' +
    when + '\n\n' +
    event.url + '\n\n' +
    'This is on meetup.com/' + event.slug + ' but not yet on the calendar.\n' +
    'Add it here: ' + meetupWebAppLink_(event.url) + '\n';

  try {
    MailApp.sendEmail(MEETUP_NOTIFY_EMAIL, '[Event Automation] New Meetup event: ' + event.title, body);
    return true;
  } catch (e) {
    Logger.log('Meetup email failed for ' + event.id + ': ' + e.message);
    return false;
  }
}

/**
 * Emails about a broken run, at most once per 24h per key.
 *
 * Loud on purpose: if Meetup moves the feed URL, a job that only logged would
 * leave months of events unannounced while looking healthy. Throttled so a
 * sustained outage costs one email a day rather than twenty-four.
 *
 * @param {string} key - distinguishes error sources, e.g. 'feed:vegaustin'
 * @param {string} message
 */
function meetupNotifyError_(key, message) {
  var props = PropertiesService.getScriptProperties();
  var stamps = {};
  try { stamps = JSON.parse(props.getProperty(MEETUP_ERROR_STAMP_KEY) || '{}'); } catch (e) { stamps = {}; }

  var now = Date.now();
  if (stamps[key] && now - stamps[key] < MEETUP_ERROR_THROTTLE_MS) return;

  try {
    MailApp.sendEmail(
      MEETUP_NOTIFY_EMAIL,
      '[Event Automation] Meetup check failed',
      'The hourly Meetup check could not complete.\n\n' + message +
      '\n\nNo new-event emails can be sent until this is fixed. ' +
      'This notice repeats at most once a day.\n'
    );
    stamps[key] = now;
    props.setProperty(MEETUP_ERROR_STAMP_KEY, JSON.stringify(stamps));
  } catch (e) {
    Logger.log('Meetup error notice failed: ' + e.message);
  }
}

/**
 * Reads the notified-ID map.
 * @returns {Object} id -> slug
 */
function meetupNotifiedLoad_() {
  var raw = PropertiesService.getScriptProperties().getProperty(MEETUP_NOTIFIED_KEY);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { return {}; }
}

/**
 * Writes the notified-ID map.
 * @param {Object} map - id -> slug
 */
function meetupNotifiedSave_(map) {
  PropertiesService.getScriptProperties()
    .setProperty(MEETUP_NOTIFIED_KEY, JSON.stringify(map));
}

/**
 * Installs the hourly trigger. Run once from the editor, as the account that
 * owns the script. Safe to re-run — it removes any existing trigger for this
 * handler first.
 */
function installMeetupTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === 'checkMeetupForNewEvents') {
      ScriptApp.deleteTrigger(existing[i]);
    }
  }
  ScriptApp.newTrigger('checkMeetupForNewEvents').timeBased().everyHours(1).create();
  Logger.log('Meetup hourly trigger installed');
}

// ---------------------------------------------------------------------------
// Watched-group list, backed by script properties.
// ---------------------------------------------------------------------------

/**
 * Every group the hourly job checks: the primary group first, then the list
 * managed on the alerts page.
 * @returns {Array<string>}
 */
function meetupWatchedGroups_() {
  return [MEETUP_PRIMARY_GROUP].concat(meetupExtraGroupsLoad_());
}

/** @returns {Array<string>} */
function meetupExtraGroupsLoad_() {
  return meetupParseExtraGroups_(
    PropertiesService.getScriptProperties().getProperty(MEETUP_EXTRA_GROUPS_KEY)
  );
}

/** @param {Array<string>} list */
function meetupExtraGroupsSave_(list) {
  PropertiesService.getScriptProperties()
    .setProperty(MEETUP_EXTRA_GROUPS_KEY, JSON.stringify(meetupCleanExtraGroups_(list)));
}

/**
 * Groups whose existing events have already been recorded (see meetupRun_).
 * The primary group was watched before baselining existed, so it counts as
 * done — otherwise the first run after deploy would swallow its newest event.
 * @returns {Array<string>}
 */
function meetupBaselinedLoad_() {
  var raw = PropertiesService.getScriptProperties().getProperty(MEETUP_BASELINED_KEY);
  var list = [];
  try { list = JSON.parse(raw || '[]') || []; } catch (e) { list = []; }
  if (list.indexOf(MEETUP_PRIMARY_GROUP) === -1) list.push(MEETUP_PRIMARY_GROUP);
  return list;
}

/**
 * Adds slugs to the baselined set. Re-reads first rather than writing back a
 * copy loaded at the start of the run, so a group removed on the page while the
 * run was fetching is not put back.
 * @param {Array<string>} slugs
 */
function meetupBaselinedAdd_(slugs) {
  var list = meetupBaselinedLoad_();
  slugs.forEach(function (s) { if (list.indexOf(s) === -1) list.push(s); });
  PropertiesService.getScriptProperties().setProperty(MEETUP_BASELINED_KEY, JSON.stringify(list));
}

/** @param {string} slug */
function meetupBaselinedRemove_(slug) {
  var list = meetupBaselinedLoad_().filter(function (s) { return s !== slug; });
  PropertiesService.getScriptProperties().setProperty(MEETUP_BASELINED_KEY, JSON.stringify(list));
}

// ---------------------------------------------------------------------------
// Called by the alerts page (Alerts.html) through google.script.run.
// ---------------------------------------------------------------------------

/**
 * @returns {{primary: string, groups: Array<string>}}
 */
function getMeetupAlertGroups() {
  return { primary: MEETUP_PRIMARY_GROUP, groups: meetupExtraGroupsLoad_() };
}

/**
 * Adds a group after confirming Meetup serves its event feed — a typo would
 * otherwise sit in the list looking watched while the job emails a daily error.
 * @param {string} input - slug or any meetup.com URL in the group
 * @returns {{primary: string, groups: Array<string>, added: string}|{error: string}}
 */
function addMeetupAlertGroup(input) {
  var slug = meetupNormalizeSlug_(input);
  if (!slug) {
    return { error: 'That doesn’t look like a Meetup group. Paste the group’s meetup.com link or its name from the link, e.g. austin-vegans-v2.' };
  }
  if (slug === MEETUP_PRIMARY_GROUP) return { error: slug + ' is always watched.' };

  var feed = meetupFetchGroupEvents_(slug);
  if (feed.error) {
    return { error: 'Couldn’t read events for meetup.com/' + slug + ' — check the spelling. (' + feed.error + ')' };
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var groups = meetupExtraGroupsLoad_();
    if (groups.indexOf(slug) !== -1) return { error: slug + ' is already watched.' };
    groups.push(slug);
    meetupExtraGroupsSave_(groups);
    // Forget any earlier baseline so the next run takes a fresh one, rather
    // than emailing everything published while the group was off the list.
    meetupBaselinedRemove_(slug);
    return { primary: MEETUP_PRIMARY_GROUP, groups: groups, added: slug };
  } finally {
    lock.releaseLock();
  }
}

/**
 * @param {string} slug
 * @returns {{primary: string, groups: Array<string>}|{error: string}}
 */
function removeMeetupAlertGroup(slug) {
  slug = meetupNormalizeSlug_(slug);
  if (slug === MEETUP_PRIMARY_GROUP) return { error: slug + ' can’t be removed.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var groups = meetupExtraGroupsLoad_().filter(function (g) { return g !== slug; });
    meetupExtraGroupsSave_(groups);
    meetupBaselinedRemove_(slug);
    return { primary: MEETUP_PRIMARY_GROUP, groups: groups };
  } finally {
    lock.releaseLock();
  }
}
