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

  function clearState() {
    pendingState = null;
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch (_err) {
      /* Ignore storage quota or privacy-mode errors. */
    }
  }

  function focusWithoutScroll(target) {
    if (!target || typeof target.focus !== "function") {
      return;
    }
    try {
      target.focus({ preventScroll: true });
    } catch (_err) {
      target.focus();
    }
  }

  function isActiveOrSameDocumentLink(link) {
    if (link.getAttribute("aria-current") === "true") {
      return true;
    }
    try {
      var target = new URL(link.href, window.location.href);
      return (
        Boolean(target.hash) &&
        target.origin === window.location.origin &&
        target.pathname === window.location.pathname &&
        target.search === window.location.search
      );
    } catch (_err) {
      return false;
    }
  }

  function isSameDocumentFormSubmit(form, submitter) {
    var method = (
      (submitter && submitter.getAttribute("formmethod")) ||
      form.getAttribute("method") ||
      "get"
    ).toLowerCase();
    if (method !== "get") {
      return false;
    }
    try {
      var action =
        (submitter && submitter.getAttribute("formaction")) ||
        form.getAttribute("action") ||
        window.location.href;
      var target = new URL(action, window.location.href);
      if (!target.hash) {
        return false;
      }
      var formData = new FormData(form);
      if (submitter && submitter.name) {
        formData.append(submitter.name, submitter.value || "");
      }
      target.search = new URLSearchParams(formData).toString();
      return (
        target.origin === window.location.origin &&
        target.pathname === window.location.pathname &&
        target.search === window.location.search
      );
    } catch (_err) {
      return false;
    }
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
    focusWithoutScroll(findControl(saved.controlId) || findControl(saved.fallbackId));
  }

  function bindHandlers() {
    var pendingInputSubmit = null;

    document.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.isComposing) {
        return;
      }
      var target = event.target;
      if (
        target &&
        target.tagName === "INPUT" &&
        target.type !== "submit" &&
        target.type !== "button" &&
        target.type !== "reset" &&
        target.type !== "image" &&
        target.form &&
        target.form.matches("form[data-usage-control]") &&
        target.hasAttribute("data-usage-control")
      ) {
        pendingInputSubmit = {
          form: target.form,
          controlId: target.getAttribute("data-usage-control"),
        };
      } else {
        pendingInputSubmit = null;
      }
    });

    document.addEventListener("focusin", function (event) {
      if (
        pendingInputSubmit &&
        event.target.getAttribute("data-usage-control") !== pendingInputSubmit.controlId
      ) {
        pendingInputSubmit = null;
      }
    });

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
      var submitButton = event.target.closest(
        'form[data-usage-control] button[type="submit"], form[data-usage-control] input[type="submit"]'
      );
      if (submitButton && (event.detail > 0 || !event.isTrusted)) {
        pendingInputSubmit = null;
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
      if (isActiveOrSameDocumentLink(link)) {
        event.preventDefault();
        clearState();
        if (document.activeElement !== link) {
          focusWithoutScroll(link);
        }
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
      var inputSubmitControlId =
        pendingInputSubmit && pendingInputSubmit.form === form
          ? pendingInputSubmit.controlId
          : "";
      pendingInputSubmit = null;
      var controlId =
        inputSubmitControlId ||
        (submitter && submitter.getAttribute("data-usage-control")) ||
        form.getAttribute("data-usage-control-input") ||
        form.getAttribute("data-usage-control");
      var fallbackId = inputSubmitControlId
        ? form.getAttribute("data-usage-fallback") || ""
        : (submitter && submitter.getAttribute("data-usage-fallback")) ||
          form.getAttribute("data-usage-fallback") ||
          "";
      if (isSameDocumentFormSubmit(form, submitter)) {
        event.preventDefault();
        clearState();
        var target = findControl(controlId) || findControl(fallbackId);
        if (target && document.activeElement !== target) {
          focusWithoutScroll(target);
        }
        return;
      }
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
