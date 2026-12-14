"use client";

import { useEffect, useRef, useState } from "react";
import { OrdersPausedDialog, ordersPauseInEffect, useSiteRenderer } from "@hillbombcreations/site-renderer";
import { usePublicPathname } from "@/hooks/usePublicPathname";
import { useSiteData } from "@/contexts/SiteDataContext";
import { classifyPopupPath } from "@/components/HomeSections/EmailPopup/popupPolicy";
import {
  ORDERS_PAUSE_SEEN_KEY,
  noteOrdersPauseOpened,
  notePageView,
  ordersPauseSeenValue,
  registerOrdersPauseOpener,
  shouldOpenOrdersPause,
} from "./ordersPausePopup";

/** The visit's memory, or null where storage is refused (a private window can throw). */
function readSeen(): string | null {
  try {
    return sessionStorage.getItem(ORDERS_PAUSE_SEEN_KEY);
  } catch {
    return null;
  }
}

function writeSeen(value: string): void {
  try {
    sessionStorage.setItem(ORDERS_PAUSE_SEEN_KEY, value);
  } catch {
    // No storage: the popup may open again on the next page view, which is the safe side.
  }
}

/**
 * Release E, ORDER-PAUSE (plan 4.4): the popup that greets a visit while the business is not taking orders. The rules
 * are in `./ordersPausePopup.ts`; the window is the engine's `OrdersPausedDialog`.
 *
 * The pause is read from the engine context (`commerce.ordersPause`), never from the site data alone, so the popup
 * closes when the engine's clock passes the back on moment. With no pause it renders nothing and registers nothing a
 * visitor can reach, so a selling site is unchanged.
 */
export default function OrdersPausePopup() {
  const pause = useSiteRenderer().commerce?.ordersPause;
  const siteData = useSiteData();
  const pathname = usePublicPathname();
  const [open, setOpen] = useState(false);
  // Engine review 2 N7: the bar's button, so focus returns there on close (WebKit does not focus a pressed button).
  const returnFocus = useRef<HTMLElement | null>(null);

  const message = pause?.message;
  const backOn = pause?.backOn;
  const until = pause?.until;
  const pathKind = classifyPopupPath(siteData?.pageConfigs ?? [], pathname);

  // One page view: clear another view's mark, then open by itself when the rules allow.
  useEffect(() => {
    notePageView(pathname);
    const current = message ? { message, backOn, until } : null;
    if (!current) return;
    if (!shouldOpenOrdersPause({ pause: current, pathKind, seen: readSeen(), nowMs: Date.now(), inEffect: ordersPauseInEffect })) return;
    // The page view is marked now, before the newsletter popup's own effect can fire (a scroll trigger on a short
    // page fires at once); the window opens on the next tick, and the visit is remembered only when it does.
    noteOrdersPauseOpened(pathname);
    const timer = setTimeout(() => {
      writeSeen(ordersPauseSeenValue(current));
      returnFocus.current = null;
      setOpen(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [pathname, pathKind, message, backOn, until]);

  // The bar opens it again on any page, handing over its button.
  useEffect(() => {
    if (!message) return;
    return registerOrdersPauseOpener((from) => {
      returnFocus.current = from;
      noteOrdersPauseOpened(pathname);
      setOpen(true);
    });
  }, [message, pathname]);

  // The engine dropped the pause (its clock passed `until`): the window goes with it.
  if (!pause) return null;

  return (
    <OrdersPausedDialog
      open={open}
      onClose={() => setOpen(false)}
      message={pause.message}
      backOn={pause.backOn}
      timezone={siteData?.timezone}
      accent={siteData?.primary}
      returnFocus={returnFocus}
    />
  );
}
