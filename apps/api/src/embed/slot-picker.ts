/**
 * The checkout slot picker a store puts on its own pages (PRD STF-3; task L34), served as plain JavaScript at
 * GET /api/v1/embed/slot-picker.js. It needs no build step and no framework on the store's side:
 *
 *   <div data-lms-slot-picker data-key="pk_…" data-pincode-input="#zip" data-target="#delivery-hold" data-slot-target="#delivery-slot"
 *        data-hub-target="#delivery-hub"></div>
 *   <script src="https://<this install>/api/v1/embed/slot-picker.js" async></script>
 *
 * It lists the slots for the shopper's address, holds the one chosen (letting go the one chosen before), writes the hold
 * and slot ids and the slot's hub code into the target inputs for the store's checkout to send to its server, and fires `lms-slot-held` with the details.
 * The merchant styles it with CSS custom properties (--lms-accent, --lms-radius, --lms-font, …) and ::part(slot).
 * It is drawn inside a shadow root, so the store's styles and the picker's never collide. Written as ES5-level code
 * in a string, so it runs as served in any browser a store's shoppers use; `slot-picker.spec` runs its helpers.
 */
export const SLOT_PICKER_JS = String.raw`/* Delivery slot picker (logistics platform). */
(function (window, document) {
  'use strict';
  if (window.LmsSlotPicker) return;
  var script = document.currentScript;
  var BASE = script && script.src ? new URL('./', script.src).href : '';
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var IST_OFFSET_MS = 330 * 60000;
  var CSS = ':host{display:block;font-family:var(--lms-font,inherit);color:var(--lms-text,inherit)}' +
    '.day{margin:0 0 12px}.day-name{font-weight:600;margin:0 0 6px}' +
    '.slots{display:flex;flex-wrap:wrap;gap:8px}' +
    '.slot{font:inherit;padding:8px 12px;border:1px solid var(--lms-border,#c8cdd3);border-radius:var(--lms-radius,8px);background:var(--lms-bg,#fff);color:inherit;cursor:pointer}' +
    '.slot:hover{border-color:var(--lms-accent,#0b5cad)}' +
    '.slot:focus-visible{outline:2px solid var(--lms-accent,#0b5cad);outline-offset:2px}' +
    '.slot[aria-pressed=true]{background:var(--lms-accent,#0b5cad);border-color:var(--lms-accent,#0b5cad);color:var(--lms-accent-text,#fff)}' +
    '.slot:disabled{opacity:.6;cursor:wait}' +
    '.msg{margin:0;color:var(--lms-muted,#5b6470)}.msg.warn{color:var(--lms-warn,#a8071a)}';

  /** The business's local date (India) of an instant, as YYYY-MM-DD. */
  function todayIn(now) {
    return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  }

  /** Slots grouped by date, in the order listed. */
  function groupByDate(slots) {
    var out = [];
    var byDate = {};
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (!byDate[s.date]) {
        byDate[s.date] = { date: s.date, slots: [] };
        out.push(byDate[s.date]);
      }
      byDate[s.date].slots.push(s);
    }
    return out;
  }

  /** "Today", "Tomorrow", or "Wed 10 Dec". */
  function dayLabel(date, today) {
    var d = new Date(date + 'T00:00:00Z');
    var diff = Math.round((d.getTime() - new Date(today + 'T00:00:00Z').getTime()) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    return DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
  }

  /** The slots address for a key and a place (PIN code, or coordinates, or a hub code). */
  function slotsUrl(base, key, place) {
    var u = new URL('slots', base);
    u.searchParams.set('key', key);
    var names = ['pincode', 'lat', 'lng', 'hubCode', 'days'];
    for (var i = 0; i < names.length; i++) {
      var v = place[names[i]];
      if (v !== undefined && v !== null && v !== '') u.searchParams.set(names[i], String(v));
    }
    return u.href;
  }

  /** What to tell the shopper when a call fails. */
  function errorText(status, body) {
    if (status === 409 && body && body.message) return body.message;
    if (status === 429) return 'Too many tries: wait a minute, then choose again.';
    if (status === 403 || status === 404) return 'Delivery slots are not available on this site.';
    if (status === 400 && body && body.code === 'PLACE_REQUIRED') return 'Enter your PIN code to see delivery slots.';
    return 'Delivery slots could not be loaded. Try again in a moment.';
  }

  function validPincode(v) {
    var t = String(v || '').replace(/\s+/g, '');
    return /^[1-9][0-9]{5}$/.test(t) ? t : '';
  }

  function mount(el, opts) {
    opts = opts || {};
    if (el.lmsSlotPicker) return el.lmsSlotPicker;
    var key = opts.key || el.getAttribute('data-key') || '';
    var target = opts.target || el.getAttribute('data-target');
    var slotTarget = opts.slotTarget || el.getAttribute('data-slot-target');
    var hubTarget = opts.hubTarget || el.getAttribute('data-hub-target');
    var state = {
      place: {
        pincode: opts.pincode || el.getAttribute('data-pincode') || '',
        hubCode: opts.hubCode || el.getAttribute('data-hub-code') || '',
        days: opts.days || el.getAttribute('data-days') || '',
      },
      hold: null, data: null, busy: false, seq: 0,
    };
    var root = el.attachShadow ? el.attachShadow({ mode: 'open' }) : el;
    var style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);
    var box = document.createElement('div');
    box.className = 'lms';
    box.setAttribute('part', 'picker');
    box.setAttribute('aria-live', 'polite');
    root.appendChild(box);

    function call(url, init) {
      init = init || {};
      init.mode = 'cors';
      init.credentials = 'omit';
      return fetch(url, init).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (!res.ok) {
            var e = new Error(errorText(res.status, body));
            e.status = res.status;
            throw e;
          }
          return body;
        });
      });
    }

    function message(text, warn) {
      box.textContent = '';
      var p = document.createElement('p');
      p.className = warn ? 'msg warn' : 'msg';
      p.textContent = text;
      box.appendChild(p);
    }

    function setTarget(selector, value) {
      if (!selector) return;
      var input = document.querySelector(selector);
      if (!input) return;
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function render(note) {
      var data = state.data;
      box.textContent = '';
      if (note) {
        var w = document.createElement('p');
        w.className = 'msg warn';
        w.textContent = note;
        box.appendChild(w);
      }
      if (!data || !data.slots || data.slots.length === 0) {
        var p = document.createElement('p');
        p.className = 'msg';
        p.textContent = 'No delivery slots for this address in the coming days.';
        box.appendChild(p);
        return;
      }
      var today = todayIn(new Date());
      var groups = groupByDate(data.slots);
      for (var g = 0; g < groups.length; g++) {
        var day = document.createElement('div');
        day.className = 'day';
        var name = document.createElement('div');
        name.className = 'day-name';
        name.textContent = dayLabel(groups[g].date, today);
        day.appendChild(name);
        var row = document.createElement('div');
        row.className = 'slots';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', name.textContent);
        for (var i = 0; i < groups[g].slots.length; i++) row.appendChild(slotButton(groups[g].slots[i], data.hub));
        day.appendChild(row);
        box.appendChild(day);
      }
    }

    function slotButton(s, hub) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'slot';
      b.setAttribute('part', 'slot');
      b.setAttribute('data-slot-id', s.slotId);
      // The slot's delivery fee, shown before the shopper chooses (PRD SLT-5).
      b.textContent = s.from + ' – ' + s.to + (s.feePaise > 0 ? ' · ₹' + (s.feePaise % 100 ? (s.feePaise / 100).toFixed(2) : String(s.feePaise / 100)) : '');
      b.setAttribute('aria-pressed', state.hold && state.hold.slotId === s.slotId ? 'true' : 'false');
      b.disabled = state.busy;
      b.addEventListener('click', function () { choose(s, hub); });
      return b;
    }

    function load() {
      if (!state.place.pincode && !state.place.hubCode) {
        message('Enter your PIN code to see delivery slots.');
        return Promise.resolve(null);
      }
      var mine = ++state.seq;
      message('Loading delivery slots…');
      return call(slotsUrl(BASE, key, state.place)).then(function (data) {
        if (mine !== state.seq) return null;
        state.data = data;
        render();
        return data;
      }, function (e) {
        if (mine === state.seq) message(e.message, true);
        return null;
      });
    }

    function release(h) {
      if (!h) return;
      var u = new URL('holds/' + encodeURIComponent(h.holdId), BASE);
      u.searchParams.set('key', key);
      fetch(u.href, { method: 'DELETE', mode: 'cors', credentials: 'omit' }).catch(function () { return null; });
    }

    function choose(s, hub) {
      if (state.busy || (state.hold && state.hold.slotId === s.slotId)) return;
      state.busy = true;
      render();
      var before = state.hold;
      call(new URL('holds', BASE).href, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: key, slotId: s.slotId }) })
        .then(function (h) {
          state.hold = { holdId: h.holdId, slotId: h.slotId, expiresAt: h.expiresAt, date: s.date, from: s.from, to: s.to, hubCode: hub ? hub.code : null };
          setTarget(target, h.holdId);
          setTarget(slotTarget, h.slotId);
          // A slot belongs to one hub: the order must ship from it, or the platform refuses the slot.
          setTarget(hubTarget, state.hold.hubCode || '');
          release(before);
          state.busy = false;
          render();
          el.dispatchEvent(new CustomEvent('lms-slot-held', { detail: state.hold, bubbles: true }));
        }, function (e) {
          state.busy = false;
          // The slot may have filled while the shopper looked: show the slots as they are now.
          if (e.status === 409) {
            load().then(function () { render(e.message); });
          } else {
            render(e.message);
          }
        });
    }

    var api = {
      setAddress: function (place) {
        // A new address may be served by another hub: the place held for the old one is let go, not carried over.
        if (state.hold) {
          release(state.hold);
          state.hold = null;
          setTarget(target, '');
          setTarget(slotTarget, '');
          setTarget(hubTarget, '');
          el.dispatchEvent(new CustomEvent('lms-slot-released', { bubbles: true }));
        }
        state.place = { pincode: place.pincode || '', hubCode: place.hubCode || state.place.hubCode, days: state.place.days, lat: place.lat, lng: place.lng };
        return load();
      },
      reload: load,
      hold: function () { return state.hold; },
    };
    var inputSel = opts.pincodeInput || el.getAttribute('data-pincode-input');
    var input = inputSel ? document.querySelector(inputSel) : null;
    if (input) {
      if (!state.place.pincode) state.place.pincode = validPincode(input.value);
      input.addEventListener('change', function () {
        var pin = validPincode(input.value);
        if (pin && pin !== state.place.pincode) api.setAddress({ pincode: pin });
      });
    }
    el.lmsSlotPicker = api;
    load();
    return api;
  }

  function mountAll() {
    var els = document.querySelectorAll('[data-lms-slot-picker]');
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }

  window.LmsSlotPicker = { version: 1, mount: mount, mountAll: mountAll, todayIn: todayIn, groupByDate: groupByDate, dayLabel: dayLabel, slotsUrl: slotsUrl, errorText: errorText, validPincode: validPincode };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll);
  else mountAll();
})(window, document);
`;
