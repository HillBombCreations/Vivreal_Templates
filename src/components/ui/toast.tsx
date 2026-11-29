import * as React from "react"
import * as ToastPrimitives from "@radix-ui/react-toast"
import { cva, type VariantProps } from "class-variance-authority"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"

const ToastProvider = ToastPrimitives.Provider

/**
 * F771 L2 (release D): the notice's two slots per width. Below 640 the first is
 * just under the site header (`--vr-header-h`, published by the engine's
 * Navbar), the other the bottom, 8 px above the Call bar (`--vr-bottom-bar`,
 * 0 while it steps aside). From 640 the first is bottom right, the other top
 * right. The Toaster picks the slot (`noticeSlot`) so a notice never covers the
 * button that raised it, and never covers the header.
 */
export const TOAST_SLOT_CLASSES = {
  first: "top-[var(--vr-header-h,0px)] sm:top-auto sm:bottom-0 sm:right-0",
  other: "bottom-[var(--vr-bottom-bar,0px)] sm:bottom-auto sm:top-0 sm:right-0",
} as const

const ToastViewport = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Viewport>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Viewport> & { slot?: keyof typeof TOAST_SLOT_CLASSES }
>(({ className, slot = "first", ...props }, ref) => (
  <ToastPrimitives.Viewport
    ref={ref}
    data-notice-slot={slot}
    className={cn(
      "fixed z-[100] flex max-h-screen w-full flex-col p-2 sm:p-4 md:max-w-[420px]",
      TOAST_SLOT_CLASSES[slot],
      className
    )}
    {...props}
  />
))
ToastViewport.displayName = ToastPrimitives.Viewport.displayName

const toastVariants = cva(
  "group pointer-events-auto relative flex w-full items-center justify-between space-x-4 overflow-hidden rounded-md border border-black/10 bg-[var(--surface,#fff)] text-[var(--text-primary,#0b1220)] p-4 pr-14 shadow-lg transition-all data-[swipe=cancel]:translate-x-0 data-[swipe=end]:translate-x-[var(--radix-toast-swipe-end-x)] data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=move]:transition-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[swipe=end]:animate-out data-[state=closed]:fade-out-80 data-[state=closed]:slide-out-to-right-full data-[state=open]:slide-in-from-top-full data-[state=open]:sm:slide-in-from-bottom-full",
  {
    variants: {
      variant: {
        // F771 L2: a solid ground and the site's own ink on every notice; a
        // refusal adds a 4 px red rule (its colour, --vr-notice-alert, is set by
        // the Toaster against the ground) and an alert icon beside the title.
        default: "",
        destructive: "destructive group border-l-4 border-l-[var(--vr-notice-alert,#b42318)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const Toast = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Root> &
    VariantProps<typeof toastVariants>
>(({ className, variant, ...props }, ref) => {
  return (
    <ToastPrimitives.Root
      ref={ref}
      className={cn(toastVariants({ variant }), className)}
      {...props}
    />
  )
})
Toast.displayName = ToastPrimitives.Root.displayName

const ToastAction = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Action>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Action>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Action
    ref={ref}
    className={cn(
      "inline-flex h-11 shrink-0 items-center justify-center rounded-md border bg-transparent px-3 text-sm font-medium transition-colors border-black/15 hover:bg-black/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary,#0b1220)] disabled:pointer-events-none disabled:opacity-50",
      className
    )}
    {...props}
  />
))
ToastAction.displayName = ToastPrimitives.Action.displayName

const ToastClose = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Close>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Close>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Close
    ref={ref}
    className={cn(
      // F771 L2: always visible, 44 by 44.
      "absolute right-1 top-1 grid h-11 w-11 place-items-center rounded-md text-[var(--text-primary,#0b1220)] hover:bg-black/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary,#0b1220)]",
      className
    )}
    toast-close=""
    {...props}
  >
    <X className="h-4 w-4" />
  </ToastPrimitives.Close>
))
ToastClose.displayName = ToastPrimitives.Close.displayName

const ToastTitle = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Title>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Title>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Title
    ref={ref}
    className={cn("text-sm font-semibold", className)}
    {...props}
  />
))
ToastTitle.displayName = ToastPrimitives.Title.displayName

const ToastDescription = React.forwardRef<
  React.ElementRef<typeof ToastPrimitives.Description>,
  React.ComponentPropsWithoutRef<typeof ToastPrimitives.Description>
>(({ className, ...props }, ref) => (
  <ToastPrimitives.Description
    ref={ref}
    className={cn("text-sm opacity-90", className)}
    {...props}
  />
))
ToastDescription.displayName = ToastPrimitives.Description.displayName

type ToastProps = React.ComponentPropsWithoutRef<typeof Toast>

type ToastActionElement = React.ReactElement<typeof ToastAction>

export {
  type ToastProps,
  type ToastActionElement,
  ToastProvider,
  ToastViewport,
  Toast,
  ToastTitle,
  ToastDescription,
  ToastClose,
  ToastAction,
}
