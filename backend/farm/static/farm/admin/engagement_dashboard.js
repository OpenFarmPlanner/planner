/* Preserve scroll position and keyboard focus across usage-dashboard reloads. */
(function () {
  "use strict";

  var STORAGE_KEY = "ofp-engagement-dashboard-state";
  var pendingState = null;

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
    if (!saved) {
      return;
    }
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
