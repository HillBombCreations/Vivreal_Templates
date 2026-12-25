"use client";

import { useEffect, useId, useRef, useState } from "react";
import { accentTextInk, correctInk, subscribeButtonInk } from "@hillbombcreations/site-renderer/contrast";
import { useSiteData } from "@/contexts/SiteDataContext";
import { sitePath } from "@/lib/sitePath";
import { Mail, CheckCircle, AlertCircle, Loader2 } from "lucide-react";

const ERROR_RED = "#e7000b";

interface SubscribeClientProps {
  collectionId: string;
  labels: Record<string, string>;
  /**
   * NEW-A — the page-h1 election's verdict (renderer pageH1.ts, 1.52.0):
   * 'h2' when another section owns the page h1, 'h1' when this one does.
   * Absent ⇒ 'h1' (the pre-election default).
   */
  pageHeadingLevel?: "h1" | "h2";
}

export default function SubscribeClient({
  collectionId,
  labels,
  pageHeadingLevel,
}: SubscribeClientProps) {
  const siteData = useSiteData();
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [wrongAddress, setWrongAddress] = useState(false);
  const loading = status === "loading";

  const boxId = useId();
  const errorId = useId();
  const boxRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const again = useRef(false);

  // The control just pressed leaves with its view, so the focus goes to what replaced it.
  useEffect(() => {
    if (status === "success") resultRef.current?.focus();
    if (status === "idle" && again.current) {
      again.current = false;
      boxRef.current?.focus();
    }
  }, [status]);

  // The customer's colour stays on the button. Words in it, and on it, are picked to read.
  const primary = siteData?.primary || "#1a1a2e";
  const ground = siteData?.surface || "#ffffff";
  const accentInk = accentTextInk(primary, ground);
  const ownButtonInk = siteData?.["text-inverse"] || "#ffffff";
  const buttonInk = subscribeButtonInk(primary, ownButtonInk) ?? ownButtonInk;

  const title = labels?.title || "Stay in the loop";
  const subtitle =
    labels?.subtitle ||
    "Subscribe to get the latest updates, news, and exclusive content delivered straight to your inbox.";
  // NEW-A — the election owns the page-h1 decision; absent ⇒ 'h1'.
  const HeadingTag = pageHeadingLevel ?? ("h1" as const);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    if (!email.trim() || !/\S+@\S+\.\S+/.test(email)) {
      setStatus("error");
      setErrorMessage("Please enter a valid email address.");
      setWrongAddress(true);
      boxRef.current?.focus();
      return;
    }

    setStatus("loading");
    setWrongAddress(false);
    setErrorMessage("");

    try {
      const res = await fetch(sitePath("/api/subscribe"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ collectionId, email: email.trim() }),
      });

      if (res.ok) {
        setStatus("success");
        setEmail("");
      } else {
        const data = await res.json().catch(() => null);
        setStatus("error");
        setErrorMessage(
          data?.error || "Something went wrong. Please try again."
        );
      }
    } catch {
      setStatus("error");
      setErrorMessage("Network error. Please check your connection and try again.");
    }
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center pt-24 md:pt-32 pb-20 md:pb-32">
      <section className="mx-auto max-w-xl w-full px-6">
        <div className="text-center mb-10">
          <div
            className="inline-flex items-center justify-center w-16 h-16 rounded-2xl mb-6"
            style={{ background: `${primary}15` }}
          >
            <Mail className="h-8 w-8" style={{ color: accentInk }} aria-hidden="true" />
          </div>
          <HeadingTag
            className="text-3xl md:text-4xl font-bold tracking-tight mb-4"
            style={{ color: siteData?.["text-primary"] }}
          >
            {title}
          </HeadingTag>
          <p className="text-base md:text-lg max-w-md mx-auto leading-relaxed text-[var(--text-secondary)]">
            {subtitle}
          </p>
        </div>

        {status === "success" ? (
          <div
            className="rounded-2xl p-8 text-center"
            style={{ background: siteData?.surface || "#f8f9fa" }}
          >
            <CheckCircle className="h-12 w-12 mx-auto mb-4" style={{ color: accentInk }} aria-hidden="true" />
            {/* One step (owner decision, 2026-10-20): capture writes
                `subscriberStatus: 'subscribed'` and sends no confirmation
                email, so the person is on the list the moment this shows.
                Never point them at an inbox, nothing is coming. Matches the
                renderer's SIGNUP_SUCCESS_TEXT; pinned by
                subscribeSuccessCopy.test.ts. */}
            <h2 ref={resultRef} tabIndex={-1} className="text-xl font-semibold mb-2 outline-none">{"You're on the list"}</h2>
            <p className="text-sm text-[var(--text-secondary)]">
              {labels?.successMessage || "Thanks for signing up."}
            </p>
            <button
              type="button"
              onClick={() => {
                again.current = true;
                setStatus("idle");
              }}
              className="mt-3 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 hover:no-underline"
              style={{ color: accentInk }}
            >
              Subscribe another email
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <label htmlFor={boxId} className="mb-2 block text-sm font-medium">
              Email address
            </label>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                ref={boxRef}
                id={boxId}
                type="email"
                name="email"
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setWrongAddress(false);
                  if (status === "error") setStatus("idle");
                }}
                placeholder={labels?.placeholder || "Enter your email"}
                className="min-h-12 flex-1 px-4 rounded-xl border text-base md:text-sm"
                style={{ background: ground }}
                // Never `disabled` while it sends: a browser drops the focus from a control switched off under it.
                readOnly={loading}
                aria-invalid={wrongAddress || undefined}
                aria-describedby={status === "error" ? errorId : undefined}
              />
              <button
                type="submit"
                aria-disabled={loading || undefined}
                className="h-12 px-8 rounded-xl text-sm font-semibold transition-all hover:shadow-md active:scale-[0.98] aria-disabled:cursor-wait inline-flex items-center justify-center gap-2 shrink-0"
                style={{ background: primary, color: buttonInk }}
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Subscribing...
                  </>
                ) : (
                  labels?.buttonLabel || "Subscribe"
                )}
              </button>
            </div>

            {status === "error" && errorMessage && (
              <p
                id={errorId}
                role="alert"
                className="flex items-center gap-2 text-sm"
                style={{ color: correctInk(ERROR_RED, ground) ?? ERROR_RED }}
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                {errorMessage}
              </p>
            )}

            <p className="text-xs text-center text-[var(--text-secondary)]">
              {/* This one is TRUE, and only recently. It rests on a chain that
                  has to stay intact: the campaign compiler emits an
                  `{{unsubscribeUrl}}` placeholder into a footer nobody can
                  delete, VR_Secure_API's `dispatchCampaign` REFUSES to queue
                  any campaign whose HTML lacks that placeholder, and
                  VR_Main_API's send worker substitutes a real per-recipient
                  URL for it. Break any link and this sentence becomes a lie
                  on every customer site at once. */}
              {labels?.disclaimer ||
                "We respect your privacy. Unsubscribe at any time."}
            </p>
          </form>
        )}
      </section>
    </div>
  );
}
