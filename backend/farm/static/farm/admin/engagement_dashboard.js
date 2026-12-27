/* Preserve scroll position, focus, and open sections across usage-dashboard reloads. */
(function () {
  "use strict";

  var STORAGE_KEY = "ofp-engagement-dashboard-state";
  var pendingState = null;

  document.documentElement.classList.add("usage-js");

  function getOpenSectionIds() {
    var ids = [];
    var sections = document.querySelectorAll("details.usage-section[open][id]");
    for (var i = 0; i < sections.length; i += 1) {
      ids.push(sections[i].id);
    }
    return ids;
  }

  function openSectionsById(ids) {
    if (!Array.isArray(ids)) {
      return;
    }
    for (var i = 0; i < ids.length; i += 1) {
      var section = document.getElementById(ids[i]);
      if (section && section.tagName === "DETAILS") {
        section.open = true;
      }
    }
  }

  function openDetailsForHash(hash) {
    if (!hash || hash.length < 2) {
      return;
    }
    var targetId;
    try {
      targetId = decodeURIComponent(hash.slice(1));
    } catch (_err) {
      return;
    }
    var target = document.getElementById(targetId);
    if (!target) {
      return;
    }
    var current = target;
    while (current) {
      if (current.tagName === "DETAILS") {
        current.open = true;
      }
      current = current.parentElement;
    }
  }

  function saveState(controlId, fallbackId) {
    if (!controlId) {
      return;
    }
    try {
      window.sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          path: window.location.pathname,
          scrollY: window.scrollY,
          controlId: controlId,
          fallbackId: fallbackId || "",
          openSections: getOpenSectionIds(),
        })
      );
    } catch (_err) {
      /* Ignore storage quota or privacy-mode errors; hash links still navigate. */
    }
  }

  function consumeState() {
    if (pendingState !== null) {
      return pendingState;
    }
    try {
      var raw = window.sessionStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return null;
      }
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.path !== window.location.pathname) {
        return null;
      }
      window.sessionStorage.removeItem(STORAGE_KEY);
      pendingState = parsed;
      return parsed;
    } catch (_err) {
      return null;
    }
  }

  function findControl(controlId) {
    if (!controlId) {
      return null;
    }
    var controls = document.querySelectorAll("[data-usage-control]");
    for (var i = 0; i < controls.length; i += 1) {
      if (controls[i].getAttribute("data-usage-control") === controlId) {
        return controls[i];
      }
    }
    return null;
  }

  function restoreState() {
    var saved = consumeState();
    openDetailsForHash(window.location.hash);
    if (!saved) {
      return;
    }
    openSectionsById(saved.openSections);
    var scrollY = Number(saved.scrollY);
    if (Number.isFinite(scrollY)) {
      if ("scrollRestoration" in window.history) {
        window.history.scrollRestoration = "manual";
      }
      window.scrollTo(0, scrollY);
      window.requestAnimationFrame(function () {
        window.scrollTo(0, scrollY);
      });
    }
    var target = findControl(saved.controlId) || findControl(saved.fallbackId);
    if (target && typeof target.focus === "function") {
      try {
        target.focus({ preventScroll: true });
      } catch (_err) {
        target.focus();
      }
    }
  }

  function bindHandlers() {
    document.addEventListener("click", function (event) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      var jumpLink = event.target.closest("a[data-usage-jump]");
      if (jumpLink) {
        openDetailsForHash(jumpLink.getAttribute("href"));
        return;
      }
      var link = event.target.closest("a[data-usage-control]");
      if (!link || (link.target && link.target !== "_self")) {
        return;
      }
      saveState(
        link.getAttribute("data-usage-control"),
        link.getAttribute("data-usage-fallback")
      );
    });

    document.addEventListener("submit", function (event) {
      var form = event.target.closest("form[data-usage-control]");
      if (!form) {
        return;
      }
      var submitter = event.submitter;
      var controlId =
        (submitter && submitter.getAttribute("data-usage-control")) ||
        form.getAttribute("data-usage-control-input") ||
        form.getAttribute("data-usage-control");
      var fallbackId =
        (submitter && submitter.getAttribute("data-usage-fallback")) ||
        form.getAttribute("data-usage-fallback") ||
        "";
      saveState(controlId, fallbackId);
    });

    document.addEventListener("change", function (event) {
      var select = event.target.closest('select[data-usage-control="mobile-sort"]');
      if (!select || !select.form) {
        return;
      }
      saveState(
        select.getAttribute("data-usage-control"),
        select.getAttribute("data-usage-fallback")
      );
      if (typeof select.form.requestSubmit === "function") {
        select.form.requestSubmit();
      } else {
        select.form.submit();
      }
    });

    window.addEventListener("hashchange", function () {
      openDetailsForHash(window.location.hash);
    });
  }

  bindHandlers();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", restoreState);
  } else {
    restoreState();
  }
  window.addEventListener("pageshow", function (event) {
    if (!event.persisted && pendingState !== null) {
      restoreState();
    }
  });
})();
