function test_processEventUrl_badUrl() {
  var result = processEventUrl('https://this-domain-definitely-does-not-exist-xyz.com/event');
  if (!result.error) throw new Error('Expected error for unreachable URL');
  Logger.log('test_processEventUrl_badUrl: PASSED — ' + result.error);
}

/**
 * GAS Web App entry point — serves the HTML UI.
 * Uses createTemplateFromFile so the web app URL can be reliably embedded
 * into the page at serve time (ScriptApp.getService().getUrl() only works
 * in doGet context, not when called via google.script.run).
 *
 * `?url=` pre-fills the event URL box. That is how the "new Meetup event" mail
 * links here (meetupWebAppLink_) — the point of the mail is to hand over one
 * URL, so making the reader copy it back out defeats it.
 */
function doGet(e) {
  var webAppUrl = ScriptApp.getService().getUrl();
  var page = e && e.parameter && e.parameter.page;

  // ?page=alerts is the "Manage event alerts" page (Alerts.html).
  var t = HtmlService.createTemplateFromFile(page === 'alerts' ? 'Alerts' : 'Index');
  t.webAppUrl = webAppUrl;
  t.prefillUrl = safePrefillUrl_(e && e.parameter && e.parameter.url);
  // Apps Script serves this HTML inside a sandboxed iframe, so the viewport
  // meta tag in Index.html applies only to the inner document. Without a tag
  // on the *outer* page, mobile browsers lay it out at a ~980px virtual width
  // and scale everything down. addMetaTag() is what reaches the outer page.
  return t.evaluate()
    .setTitle(page === 'alerts' ? 'Event Alerts' : 'Event Automation')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * The `?url=` query parameter, or '' if it is not an event URL we would fetch.
 *
 * Anyone can put anything in a query string, and this value is printed into the
 * page, so it is whitelisted rather than escaped: an http(s) URL with no quote,
 * angle bracket, backslash or whitespace in it. `processEventUrl` would reject
 * anything else anyway — pre-filling the box with it would only look like the
 * app had accepted it.
 *
 * @param {string|undefined} raw
 * @returns {string}
 */
function safePrefillUrl_(raw) {
  if (!raw) return '';
  return /^https?:\/\/[^\s"'<>\\]+$/.test(raw) ? raw : '';
}

/**
 * Called by the UI: fetches a URL and returns extracted event data for preview.
 * @param {string} url
 * @returns {{data: Object}|{error: string, allowPaste?: true, originalUrl?: string}}
 */
function processEventUrl(url) {
  if (!url || !url.startsWith('http')) {
    return { error: 'Please enter a valid URL starting with http.' };
  }
  return extractEventData(url);
}

/**
 * Called by the UI when automatic extraction fails and the user pastes the
 * event text in by hand. Passes the text to Claude.
 * @param {string} text - Pasted post/page content
 * @param {string} sourceUrl - Original URL for context
 * @returns {{data: Object}|{error: string}}
 */
function processEventText(text, sourceUrl) {
  if (!text || text.trim().length < 20) {
    return { error: 'Please paste more content — not enough text to extract from.' };
  }
  var content = '=== PASTED EVENT CONTENT ===\nSource URL: ' + (sourceUrl || '') + '\n\n' + text.trim() + '\n=== END PASTED CONTENT ===';
  var result = callClaude_(content, false);
  if (result === null) result = callClaude_(content, true);
  if (result === null) return { error: 'Could not extract event data from the pasted text. Try including more of the post.' };
  return { data: result };
}

/**
 * Called by the UI after the user confirms: creates Drive file, Calendar event, attaches image.
 * @param {Object} eventData - Confirmed, user-edited event fields + imageUrl + sourceUrl.
 *   Carries occurrences[] for multi-date events.
 * @returns {{success: true, calendarUrl: string, driveUrl: string}|{error: string, partial: Object}}
 */
function submitEvent(eventData) {
  var driveResult = null;

  var occurrences = (eventData.occurrences && eventData.occurrences.length)
    ? eventData.occurrences
    : [{ date: eventData.date, start_time: eventData.start_time, end_time: eventData.end_time }];

  // Re-plan server-side. The UI's banner is only a preview; this is what runs.
  var plan = planRecurrence_(occurrences, Session.getScriptTimeZone(),
                             eventData.recurrence_rule || null, eventData.recurrence_ends || null);
  if (plan.method === 'none') return { error: 'Please provide at least one valid date.' };
  if (plan.method === 'invalid') return { error: plan.summary };

  var dates = plan.dates.map(function (o) { return o.date; });

  // 1. Which of these dates already have this event?
  var duplicateDates = findDuplicateDates(eventData.title, dates);

  // 2. Save image to Drive (non-blocking), named for the first occurrence
  if (eventData.image_url) {
    driveResult = saveImageToDrive(eventData.image_url, eventData.title, dates[0]);
    if (driveResult.error) {
      driveResult = null; // Continue without image
    }
  }

  // 3. Build full description with source link appended. Normalized again here
  //    rather than trusting extraction: the description arrives from the
  //    textarea, where a hand edit can add newlines of its own, and the
  //    calendar is the last place to catch them. The separator is `<br><br>`
  //    for the same reason — a bare newline reaches Tockify as a break too, so
  //    writing one here would leave the seam looking different from every
  //    paragraph break above it.
  var fullDescription = normalizeDescriptionHtml_(eventData.description);
  if (eventData.source_link_label && eventData.source_url) {
    fullDescription += (fullDescription ? '<br><br>' : '') +
      '<a href="' + eventData.source_url + '">' + eventData.source_link_label + '</a>';
  }

  // 4. Create Calendar event(s)
  var calResult = createCalendarEvent({
    title: eventData.title,
    occurrences: occurrences,
    recurrence_rule: eventData.recurrence_rule || null,
    recurrence_ends: eventData.recurrence_ends || null,
    location: eventData.location,
    description: fullDescription
  });

  if (calResult.error) {
    return {
      error: calResult.error,
      partial: driveResult ? { driveUrl: driveResult.fileUrl } : null
    };
  }

  // 5. Attach Drive image to the Calendar event(s)
  var attachResult = null;
  if (driveResult) {
    attachResult = attachFileToCalendarEvent(
      calResult.eventIds,
      driveResult.fileId,
      driveResult.fileName
    );
  }

  // 6. Queue the Tockify update. Tockify syncs from Google within seconds, but
  //    not instantly, so a trigger applies this shortly after.
  //
  //    Queued when there is an image OR the event might be AVA-hosted — an AVA
  //    event submitted without a flyer still needs its tag. 'unknown' queues
  //    too — a meetu.ps short link or a meetup.com/ls/click tracker — because
  //    resolving it here would put a redirect fetch in the submit path; the job
  //    does it instead. A link that resolves to another group's event leaves the
  //    job with nothing to do and it says nothing, but an unreachable shortener
  //    emails rather than skipping the tag silently, so a no-image submission
  //    can still produce mail with no work done.
  var avaHost = tockifyAvaHost_(eventData.source_url);
  var warnings = calResult.warnings || [];
  if (plan.dates.length && (eventData.image_url || avaHost !== 'no')) {
    // Warn rather than throw. The calendar event, the Drive file and the
    // attachment are all already committed by this point, so an escaping
    // exception reports a bare failure for a submission that mostly succeeded —
    // and the obvious retry duplicates the event, because createCalendarEvent
    // does not refuse duplicates and findDuplicateDates only reports them. The
    // reachable throw is the 9KB property cap (see tockifyQueueSave_), where
    // setProperty rejects the value and the job is simply not stored. Steps 2
    // and 5 already degrade this way; this was the one step that could not.
    try {
      tockifyQueueAdd_(
        eventData.title,
        tockifyStartMillis_(plan.dates[0]),
        eventData.image_url,
        eventData.source_url
      );
    } catch (e) {
      // tockifyErrorText_ (TockifyUtil.gs — Apps Script shares one global scope
      // across files) rather than e.message: this one is read in the browser by
      // the person who just submitted, and a throw with no .message would show
      // them "Could not queue the Tockify update (undefined)", which tells them
      // nothing to report and nothing to act on.
      warnings = warnings.concat(['Could not queue the Tockify update (' +
        tockifyErrorText_(e) + ') — set the image and tag by hand in Tockify.']);
    }
  }

  var userEmail = Session.getActiveUser().getEmail();
  var calendarUrl = calResult.eventUrl +
    (calResult.eventUrl.indexOf('?') >= 0 ? '&' : '?') +
    'authuser=' + userEmail;

  return {
    success: true,
    method: calResult.method,
    openEnded: calResult.openEnded || false,
    occurrenceCount: calResult.occurrenceCount,
    dates: dates,
    duplicateDates: duplicateDates,
    warnings: warnings,
    title: eventData.title,
    calendarUrl: calendarUrl,
    driveUrl: driveResult ? driveResult.fileUrl : null,
    imageUrl: eventData.image_url || null,
    attachmentWarning: (driveResult && attachResult && attachResult.error) ? attachResult.error : null
  };
}
