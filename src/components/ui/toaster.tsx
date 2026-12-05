"use client"

import * as React from "react"
import { AlertCircle } from "lucide-react"
import { alertInkFor, noticeSlot, useToast, type ScreenBox } from "@/hooks/use-toast"
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast"

/** The px value of a CSS length custom property on <html>, or 0. */
function cssPx(name: string): number {
  const n = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name))
  return Number.isFinite(n) ? n : 0
}

/** Where a notice of `height` sits in its FIRST slot at this width (toast.tsx, TOAST_SLOT_CLASSES). */
function firstSlotBox(height: number): ScreenBox {
  const w = window.innerWidth
  const h = window.innerHeight
  if (w < 640) {
    const top = cssPx("--vr-header-h") + 8
    return { top, bottom: top + height, left: 8, right: w - 8 }
  }
  const bottom = h - 16
  return { top: bottom - height, bottom, left: Math.max(0, w - 420) + 16, right: w - 16 }
}

function boxOf(el: Element): ScreenBox {
  const r = el.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
}

/**
 * F771 L2 (release D): every notice on a solid ground in one of its two slots,
 * never over the button that raised it. The Toaster remembers the last button or
 * link the shopper pressed (a pointer press, or Enter or Space) and, while a
 * notice is open, moves it to the other slot whenever that button's box crosses
 * the first slot, re-read as the page scrolls.
 */
export function Toaster() {
  const { toasts } = useToast()
  const [slot, setSlot] = React.useState<"first" | "other">("first")
  const anchorRef = React.useRef<Element | null>(null)
  const viewportRef = React.useRef<HTMLOListElement | null>(null)
  const anyOpen = toasts.some((t) => t.open !== false)

  React.useEffect(() => {
    const remember = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Enter" && e.key !== " ") return
      const target = e.target instanceof Element ? e.target.closest("button, a, [role='button']") : null
      // A press inside the notice itself never becomes its anchor.
      if (target && !viewportRef.current?.contains(target)) anchorRef.current = target
    }
    document.addEventListener("pointerdown", remember, true)
    document.addEventListener("keydown", remember, true)
    return () => {
      document.removeEventListener("pointerdown", remember, true)
      document.removeEventListener("keydown", remember, true)
    }
  }, [])

  React.useEffect(() => {
    if (!anyOpen) return
    document.documentElement.style.setProperty(
      "--vr-notice-alert",
      alertInkFor(getComputedStyle(document.documentElement).getPropertyValue("--surface")),
    )
    let frame = 0
    const place = () => {
      frame = 0
      const notice = viewportRef.current?.firstElementChild
      const height = notice ? notice.getBoundingClientRect().height : 0
      const anchor = anchorRef.current && anchorRef.current.isConnected ? boxOf(anchorRef.current) : null
      setSlot(noticeSlot(anchor, firstSlotBox(height)))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place)
    }
    schedule()
    window.addEventListener("scroll", schedule, { passive: true })
    window.addEventListener("resize", schedule)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener("scroll", schedule)
      window.removeEventListener("resize", schedule)
    }
  }, [anyOpen, toasts])

  return (
    <ToastProvider>
      {toasts.map(function ({ id, title, description, action, variant, ...props }) {
        return (
          <Toast key={id} variant={variant} {...props}>
            <div className="grid gap-1">
              {title && (
                <div className="flex items-center gap-2">
                  {variant === "destructive" ? (
                    <AlertCircle className="h-4 w-4 shrink-0 text-[var(--vr-notice-alert,#b42318)]" aria-hidden />
                  ) : null}
                  <ToastTitle>{title}</ToastTitle>
                </div>
              )}
              {description && (
                <ToastDescription>{description}</ToastDescription>
              )}
            </div>
            {action}
            <ToastClose aria-label="Close" />
          </Toast>
        )
      })}
      <ToastViewport ref={viewportRef} slot={anyOpen ? slot : "first"} />
    </ToastProvider>
  )
}
