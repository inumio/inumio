/*
 * Aperture layout boot.
 *
 * This blocking head script sets html[data-layout] before the first paint so a
 * phone or tablet never flashes the desktop interface. The resolver below must
 * stay in step with src/shared/layout.ts; a test runs both over the same matrix.
 */
(function () {
  "use strict";

  var PHONE_MAX_WIDTH = 700;
  var PHONE_MAX_HEIGHT = 480;
  var TABLET_MIN_SHORT_SIDE = 640;
  var TABLET_MIN_LONG_SIDE = 900;
  var TABLET_MAX_LONG_SIDE = 1400;
  var STORAGE_KEY = "inumio.layout";

  function parsePreference(raw) {
    return raw === "phone" || raw === "tablet" || raw === "desktop"
      ? raw
      : "auto";
  }

  function resolveLayout(width, height, touch) {
    var safeWidth = typeof width === "number" && isFinite(width) && width > 0 ? width : 0;
    var safeHeight = typeof height === "number" && isFinite(height) && height > 0 ? height : 0;
    var shortSide = Math.min(safeWidth, safeHeight);
    var longSide = Math.max(safeWidth, safeHeight);
    if (
      touch &&
      shortSide >= TABLET_MIN_SHORT_SIDE &&
      longSide >= TABLET_MIN_LONG_SIDE &&
      longSide <= TABLET_MAX_LONG_SIDE
    ) {
      return "tablet";
    }
    if (
      safeWidth <= PHONE_MAX_WIDTH ||
      safeHeight <= PHONE_MAX_HEIGHT ||
      (touch && shortSide < TABLET_MIN_SHORT_SIDE)
    ) {
      return "phone";
    }
    return "desktop";
  }

  function readPreference() {
    try {
      return parsePreference(window.localStorage.getItem(STORAGE_KEY));
    } catch (error) {
      return "auto";
    }
  }

  function detectTouch() {
    var touchPoints = navigator.maxTouchPoints || 0;
    if (touchPoints > 0) return true;
    try {
      return Boolean(
        window.matchMedia && window.matchMedia("(pointer: coarse)").matches
      );
    } catch (error) {
      return false;
    }
  }

  var preference = readPreference();
  var layout =
    preference === "auto"
      ? resolveLayout(window.innerWidth, window.innerHeight, detectTouch())
      : preference;
  var root = document.documentElement;
  root.setAttribute("data-layout", layout);
  root.setAttribute("data-layout-preference", preference);
})();
