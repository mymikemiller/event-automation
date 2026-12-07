/**
 * The list of groups watched for new events, edited from the "Manage event
 * alerts" page (Alerts.html, ?page=alerts) so board members can change it
 * without touching code.
 *
 * Platform-neutral on purpose. Each entry is {platform, id, name}; a platform
 * in WATCH_PLATFORMS knows how to recognise its links, and whether a monitor
 * has been built for it. Only monitored platforms can be added. Meetup is the
 * only one so far (MeetupJob.gs); Instagram and Facebook are recognised so the
 * page can say they are coming, and turning one on means writing its monitor,
 * a verify(), and flipping `monitored`.
 */

var WATCH_GROUPS_KEY = 'WATCHED_GROUPS';

// The list the Meetup-only page saved, before this file existed. Read once, as
// the starting point, if WATCHED_GROUPS has never been saved.
var WATCH_LEGACY_MEETUP_KEY = 'MEETUP_EXTRA_GROUPS';

// Used only until the page first saves the list. Names are the groups' own
// feed titles as of 2026-12-07; the page refreshes nothing, so they stay put
// unless a group is removed and re-added.
var WATCH_DEFAULT_GROUPS = [
  { platform: 'meetup', id: 'austin-vegan-musicians-and-singers-meetup', name: 'Austin Vegan Musicians and Singers' },
  { platform: 'meetup', id: 'austin-vegans-v2', name: 'Keeping Austin Vegan' },
  { platform: 'meetup', id: 'vegan-adventure-club-austin-tx', name: 'Vegan Adventure Club - Austin, TX' }
];

/**
 * Per platform: its label, whether a monitor exists, how to read an id out of a
 * pasted link, and how to build the canonical link back from the id.
 *
 * parse(url) receives a parsed {host, path, query} with host lowercased and
 * leading "www." / "m." removed, and returns the id or '' when the link is on
 * the platform but isn't a group (an event page, a search page...).
 */
var WATCH_PLATFORMS = {
  meetup: {
    label: 'Meetup',
    monitored: true,
    hosts: ['meetup.com'],
    idPattern: /^[a-z0-9][a-z0-9_-]{0,99}$/,
    parse: function (u) {
      var parts = u.path.split('/').filter(Boolean);
      // Localised URLs: meetup.com/es-ES/<group>/
      if (parts.length && /^[a-z]{2}(-[a-z]{2})?$/.test(parts[0]) && parts.length > 1) parts.shift();
      var slug = parts[0] || '';
      var reserved = ['find', 'home', 'events', 'ls', 'login', 'register', 'apps', 'topics', 'cities', 'lp', 'help', 'pro', 'blog', 'meetup_api'];
      return reserved.indexOf(slug) === -1 ? slug : '';
    },
    url: function (id) { return 'https://www.meetup.com/' + id + '/'; }
  },

  instagram: {
    label: 'Instagram',
    monitored: false,
    hosts: ['instagram.com', 'instagr.am'],
    idPattern: /^[a-z0-9._]{1,30}$/,
    parse: function (u) {
      var handle = u.path.split('/').filter(Boolean)[0] || '';
      var reserved = ['p', 'reel', 'reels', 'tv', 'explore', 'stories', 'accounts', 'direct', 'about', 'developer', 'legal'];
      return reserved.indexOf(handle) === -1 ? handle : '';
    },
    url: function (id) { return 'https://www.instagram.com/' + id + '/'; }
  },

  facebook: {
    label: 'Facebook',
    monitored: false,
    hosts: ['facebook.com', 'fb.com'],
    // A page name, 'groups/<name-or-number>', or 'profile.php?id=<number>'.
    idPattern: /^(groups\/[a-z0-9.]{1,100}|profile\.php\?id=\d{1,25}|[a-z0-9.-]{1,100})$/,
    parse: function (u) {
      var parts = u.path.split('/').filter(Boolean);
      if (!parts.length) return '';
      if (parts[0] === 'groups') return parts[1] ? 'groups/' + parts[1] : '';
      if (parts[0] === 'profile.php') {
        var m = u.query.match(/(?:^|&)id=(\d+)/);
        return m ? 'profile.php?id=' + m[1] : '';
      }
      var reserved = ['events', 'share', 'watch', 'marketplace', 'photo', 'photo.php', 'story.php',
        'permalink.php', 'reel', 'login', 'home.php', 'hashtag', 'search', 'gaming', 'pages', 'help', 'sharer'];
      return reserved.indexOf(parts[0]) === -1 ? parts[0] : '';
    },
    url: function (id) { return 'https://www.facebook.com/' + id + (id.indexOf('?') === -1 ? '/' : ''); }
  }
};

var WATCH_PLATFORM_ORDER = ['meetup', 'instagram', 'facebook'];

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** @returns {string} e.g. 'meetup:vegaustin' */
function watchKey_(g) { return g.platform + ':' + g.id; }

/**
 * Groups that are always watched and can't be removed from the page.
 * A function, not a var: MEETUP_PRIMARY_GROUP lives in another file, and Apps
 * Script does not promise which file's top level runs first.
 */
function watchFixedGroups_() {
  return [{ platform: 'meetup', id: MEETUP_PRIMARY_GROUP, name: MEETUP_PRIMARY_NAME }];
}

/**
 * Reads a pasted link as a group on a known platform.
 * @param {string} input
 * @returns {{platform: string, id: string}|{error: string}}
 */
function watchParseLink_(input) {
  var s = String(input || '').trim();
  if (!s) return { error: 'Paste a link to the group first.' };

  var m = s.match(/^(?:https?:\/\/)?([^\/?#\s]+\.[a-z]{2,})(\/[^?#\s]*)?(?:\?([^#\s]*))?(?:#\S*)?$/i);
  if (!m) {
    return { error: 'That isn’t a link. Paste the full address of the group’s page, e.g. https://www.meetup.com/your-group/' };
  }
  var host = m[1].toLowerCase().replace(/^(www|m|mobile|web)\./, '');
  var u = { host: host, path: (m[2] || '/').toLowerCase(), query: m[3] || '' };

  for (var i = 0; i < WATCH_PLATFORM_ORDER.length; i++) {
    var key = WATCH_PLATFORM_ORDER[i];
    var p = WATCH_PLATFORMS[key];
    if (p.hosts.indexOf(host) === -1) continue;
    var id = p.parse(u);
    if (!id || !p.idPattern.test(id)) {
      return { error: 'That ' + p.label + ' link doesn’t point to a group. Open the group’s main page and copy that link.' };
    }
    return { platform: key, id: id };
  }

  return { error: host + ' isn’t a site we can watch. ' + watchSupportSummary_() };
}

/** e.g. 'Groups on Meetup can be watched; Instagram and Facebook are coming.' */
function watchSupportSummary_() {
  var on = [], soon = [];
  WATCH_PLATFORM_ORDER.forEach(function (k) {
    (WATCH_PLATFORMS[k].monitored ? on : soon).push(WATCH_PLATFORMS[k].label);
  });
  var join = function (a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; };
  return 'Groups on ' + join(on) + ' can be watched' +
    (soon.length ? '; ' + join(soon) + ' ' + (soon.length > 1 ? 'are' : 'is') + ' coming.' : '.');
}

/**
 * Cleans a stored list: valid entries only, de-duplicated, never a fixed group.
 * Bare strings are the Meetup-only page's format and are read as Meetup slugs.
 * @param {*} list
 * @returns {Array<{platform: string, id: string, name: string}>}
 */
function watchCleanGroups_(list) {
  var out = [];
  var seen = {};
  watchFixedGroups_().forEach(function (g) { seen[watchKey_(g)] = true; });
  if (!list || typeof list.length !== 'number') return out;

  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    var g = typeof e === 'string'
      ? { platform: 'meetup', id: e, name: '' }
      : (e && typeof e === 'object' ? { platform: String(e.platform || ''), id: String(e.id || ''), name: String(e.name || '') } : null);
    if (!g) continue;
    g.id = g.id.trim().toLowerCase();
    g.name = g.name.trim().slice(0, 200);
    var p = WATCH_PLATFORMS[g.platform];
    if (!p || !p.idPattern.test(g.id)) continue;
    if (seen[watchKey_(g)]) continue;
    seen[watchKey_(g)] = true;
    out.push(g);
  }
  return out;
}

/**
 * Picks the stored list: WATCHED_GROUPS if ever saved (even empty), else the
 * legacy Meetup-only list, else the defaults.
 * @param {string|null} raw
 * @param {string|null} legacyRaw
 */
function watchParseGroups_(raw, legacyRaw) {
  var pick = function (r) {
    if (r === null || r === undefined || r === '') return null;
    try { return watchCleanGroups_(JSON.parse(r)); } catch (e) { return null; }
  };
  var groups = pick(raw);
  if (groups) return groups;
  groups = pick(legacyRaw);
  if (groups) return watchFillDefaultNames_(groups);
  return watchCleanGroups_(WATCH_DEFAULT_GROUPS);
}

/** Legacy entries carry no name; borrow it from the defaults where they match. */
function watchFillDefaultNames_(groups) {
  return groups.map(function (g) {
    if (g.name) return g;
    for (var i = 0; i < WATCH_DEFAULT_GROUPS.length; i++) {
      var d = WATCH_DEFAULT_GROUPS[i];
      if (d.platform === g.platform && d.id === g.id) return { platform: g.platform, id: g.id, name: d.name };
    }
    return g;
  });
}

/** What the page shows for one group. */
function watchView_(g, fixed) {
  var p = WATCH_PLATFORMS[g.platform];
  return {
    key: watchKey_(g),
    platform: g.platform,
    platformLabel: p.label,
    name: g.name || g.id,
    url: p.url(g.id),
    fixed: !!fixed
  };
}

/** The page's whole model. */
function watchPageModel_(groups) {
  var rows = watchFixedGroups_().map(function (g) { return watchView_(g, true); })
    .concat(groups.map(function (g) { return watchView_(g, false); }));
  return {
    groups: rows,
    platforms: WATCH_PLATFORM_ORDER.map(function (k) {
      return { key: k, label: WATCH_PLATFORMS[k].label, monitored: WATCH_PLATFORMS[k].monitored };
    }),
    support: watchSupportSummary_()
  };
}

// ---------------------------------------------------------------------------
// Script-property storage
// ---------------------------------------------------------------------------

/** @returns {Array<{platform: string, id: string, name: string}>} */
function watchLoadGroups_() {
  var props = PropertiesService.getScriptProperties();
  return watchParseGroups_(props.getProperty(WATCH_GROUPS_KEY), props.getProperty(WATCH_LEGACY_MEETUP_KEY));
}

function watchSaveGroups_(groups) {
  PropertiesService.getScriptProperties()
    .setProperty(WATCH_GROUPS_KEY, JSON.stringify(watchCleanGroups_(groups)));
}

// ---------------------------------------------------------------------------
// Per-platform hooks, called when a group is added or removed.
// ---------------------------------------------------------------------------

/**
 * Confirms the group can actually be monitored, and gets its display name.
 * @returns {{name: string}|{error: string}}
 */
function watchVerify_(g) {
  if (g.platform === 'meetup') {
    var feed = meetupFetchGroupEvents_(g.id);
    if (feed.error) {
      return { error: 'Couldn’t read events for meetup.com/' + g.id + ' — check the link. (' + feed.error + ')' };
    }
    return { name: feed.name || g.id };
  }
  return { error: WATCH_PLATFORMS[g.platform].label + ' isn’t monitored yet.' };
}

/**
 * Forgets per-group monitor state, so a group re-added later starts from a
 * fresh baseline rather than emailing everything it published while unwatched.
 */
function watchForget_(g) {
  if (g.platform === 'meetup') meetupBaselinedRemove_(g.id);
}

// ---------------------------------------------------------------------------
// Called by Alerts.html through google.script.run.
// ---------------------------------------------------------------------------

function getWatchedGroups() {
  return watchPageModel_(watchLoadGroups_());
}

/**
 * @param {string} link - any link to the group's page
 * @returns {Object} the page model plus `added` (the new row), or {error}
 */
function addWatchedGroup(link) {
  var parsed = watchParseLink_(link);
  if (parsed.error) return { error: parsed.error };

  var platform = WATCH_PLATFORMS[parsed.platform];
  if (!platform.monitored) {
    return {
      error: 'That link is on ' + platform.label + '. Watching ' + platform.label +
        ' isn’t available yet — for now, ' + watchSupportSummary_().charAt(0).toLowerCase() +
        watchSupportSummary_().slice(1)
    };
  }

  var key = watchKey_(parsed);
  var isFixed = watchFixedGroups_().some(function (f) { return watchKey_(f) === key; });
  if (isFixed) return { error: 'That group is always watched.' };
  if (watchLoadGroups_().some(function (g) { return watchKey_(g) === key; })) {
    return { error: 'That group is already on the list.' };
  }

  // Network call outside the lock.
  var verified = watchVerify_(parsed);
  if (verified.error) return { error: verified.error };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var groups = watchLoadGroups_();
    if (groups.some(function (g) { return watchKey_(g) === key; })) {
      return { error: 'That group is already on the list.' };
    }
    var entry = { platform: parsed.platform, id: parsed.id, name: verified.name };
    groups.push(entry);
    watchSaveGroups_(groups);
    watchForget_(entry);
    var model = watchPageModel_(groups);
    model.added = watchView_(entry, false);
    return model;
  } finally {
    lock.releaseLock();
  }
}

/**
 * @param {string} key - e.g. 'meetup:austin-vegans-v2'
 */
function removeWatchedGroup(key) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var groups = watchLoadGroups_();
    var removed = groups.filter(function (g) { return watchKey_(g) === key; });
    if (!removed.length) return { error: 'That group isn’t on the list (it may already have been removed).' };
    groups = groups.filter(function (g) { return watchKey_(g) !== key; });
    watchSaveGroups_(groups);
    watchForget_(removed[0]);
    return watchPageModel_(groups);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Tests (node tests/run.js MeetupService.gs WatchList.gs)
// ---------------------------------------------------------------------------

function test_watchParseLink() {
  var ok = [
    ['https://www.meetup.com/austin-vegans-v2/', 'meetup', 'austin-vegans-v2'],
    ['meetup.com/Austin-Vegans-V2', 'meetup', 'austin-vegans-v2'],
    ['https://www.meetup.com/vegan-adventure-club-austin-tx/events/315806303/?x=1', 'meetup', 'vegan-adventure-club-austin-tx'],
    ['https://www.meetup.com/es-ES/austin-vegans-v2/events/', 'meetup', 'austin-vegans-v2'],
    ['  https://meetup.com/austin-vegans-v2?foo=bar#top  ', 'meetup', 'austin-vegans-v2'],
    ['https://www.instagram.com/atxveg/', 'instagram', 'atxveg'],
    ['instagram.com/Some.Handle_1?igsh=abc', 'instagram', 'some.handle_1'],
    ['https://www.facebook.com/groups/austinvegans/', 'facebook', 'groups/austinvegans'],
    ['https://m.facebook.com/groups/123456789/permalink/42/', 'facebook', 'groups/123456789'],
    ['https://www.facebook.com/AustinVeganAssociation', 'facebook', 'austinveganassociation'],
    ['https://www.facebook.com/profile.php?id=100064', 'facebook', 'profile.php?id=100064']
  ];
  ok.forEach(function (c) {
    var r = watchParseLink_(c[0]);
    if (r.error || r.platform !== c[1] || r.id !== c[2]) {
      throw new Error(c[0] + ': expected ' + c[1] + ':' + c[2] + ', got ' + JSON.stringify(r));
    }
  });

  var bad = [
    '', 'austin-vegans-v2', 'has spaces', '<script>',
    'https://www.meetup.com/', 'https://www.meetup.com/find/?keywords=vegan',
    'https://www.instagram.com/p/C123abc/', 'https://www.facebook.com/events/123456/',
    'https://www.facebook.com/share/abc', 'https://example.com/austin-vegans-v2',
    'https://notmeetup.com/austin-vegans-v2'
  ];
  bad.forEach(function (input) {
    var r = watchParseLink_(input);
    if (!r.error) throw new Error(JSON.stringify(input) + ' should be rejected, got ' + JSON.stringify(r));
  });
  Logger.log('test_watchParseLink: PASSED');
}

function test_watchParseGroups() {
  var defaults = watchParseGroups_(null, null);
  if (defaults.length !== 3 || defaults[1].name !== 'Keeping Austin Vegan') {
    throw new Error('unset should give the named defaults, got ' + JSON.stringify(defaults));
  }

  // A list emptied on purpose must not snap back to the defaults.
  if (watchParseGroups_('[]', '["austin-vegans-v2"]').length !== 0) throw new Error('saved empty list must stay empty');

  // The Meetup-only page's list carries over, with names where known.
  var legacy = watchParseGroups_(null, '["austin-vegans-v2","other-group"]');
  if (legacy.length !== 2 || legacy[0].name !== 'Keeping Austin Vegan' || legacy[1].name !== '') {
    throw new Error('legacy list not carried over: ' + JSON.stringify(legacy));
  }

  var cleaned = watchParseGroups_(JSON.stringify([
    { platform: 'meetup', id: 'B-Group', name: ' B ' },
    { platform: 'meetup', id: 'b-group', name: 'dup' },
    { platform: 'meetup', id: 'vegaustin', name: 'fixed' },
    { platform: 'myspace', id: 'x', name: 'unknown platform' },
    { platform: 'meetup', id: 'bad slug', name: 'bad' },
    { platform: 'facebook', id: 'groups/austinvegans', name: 'FB' }
  ]), null);
  if (cleaned.map(watchKey_).join(',') !== 'meetup:b-group,facebook:groups/austinvegans' || cleaned[0].name !== 'B') {
    throw new Error('unexpected clean: ' + JSON.stringify(cleaned));
  }

  if (watchParseGroups_('not json', null).length !== 3) throw new Error('corrupt property should fall back to defaults');
  Logger.log('test_watchParseGroups: PASSED');
}

function test_watchPageModel() {
  var model = watchPageModel_([{ platform: 'meetup', id: 'other-group', name: '' }]);
  var first = model.groups[0];
  if (!first.fixed || first.name !== 'Austin Vegan Association' || first.url !== 'https://www.meetup.com/vegaustin/') {
    throw new Error('fixed row wrong: ' + JSON.stringify(first));
  }
  // No name yet: fall back to the id rather than a blank row.
  if (model.groups[1].name !== 'other-group' || model.groups[1].platformLabel !== 'Meetup') {
    throw new Error('unnamed row wrong: ' + JSON.stringify(model.groups[1]));
  }
  if (model.support !== 'Groups on Meetup can be watched; Instagram and Facebook are coming.') {
    throw new Error('support text: ' + model.support);
  }
  if (watchView_({ platform: 'facebook', id: 'profile.php?id=5', name: 'x' }).url !== 'https://www.facebook.com/profile.php?id=5') {
    throw new Error('facebook profile url');
  }
  Logger.log('test_watchPageModel: PASSED');
}
