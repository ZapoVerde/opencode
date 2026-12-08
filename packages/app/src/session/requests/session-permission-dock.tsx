import { Option, Schema } from "effect"
import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import type { PermissionRequest } from "@opencode/client/promise"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { makeEventListener } from "@solid-primitives/event-listener"
import { abort } from "@opencode/util/abort"
import { Button } from "@opencode/ui/button"
import { DockPrompt } from "@opencode/session-ui/dock-prompt"
import { useLanguage } from "@/runtime/i18n/language"
import { describePermission } from "./permission-description"
import { cachedReview, reviewInFlight, startReview } from "./review-cache"

type PermissionAgent = { id: string; name: string; remit?: string }

const decodeToolInput = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

const isString = Schema.is(Schema.String)

export function SessionPermissionDock(props: {
  request: PermissionRequest
  responding: boolean
  agent?: PermissionAgent
  agents?: readonly PermissionAgent[]
  onDecide: (response: "once" | "session" | "always" | "reject", message?: string) => void
  onRoute?: (agent: string) => void
  review?: (request: PermissionRequest, signal: AbortSignal) => Promise<string>
}) {
  const language = useLanguage()
  const description = () => describePermission(props.request, props.agent?.id)
  // SAFETY: every key passed here is a literal permission.* key from this file; the helper only widens the
  // dynamic summary keys to the same parameter type.
  const t = (key: string) => language.t(key as Parameters<typeof language.t>[0])

  // The tool and its arguments name what is being approved, so show them rather than only the action.
  const input = () =>
    Option.match(decodeToolInput(props.request.metadata?.input), {
      onNone: () => [],
      onSome: (value) =>
        Object.entries(value).map(([key, item]) => `${key}: ${isString(item) ? item : JSON.stringify(item)}`),
    })

  let reviewAbort: AbortController | undefined
  const [reviewFailed, setReviewFailed] = createSignal(false)
  // A review follows the open dock. A call this dock started is abandoned on unmount so a stale model call
  // does not outlive the session; a prefetched one is shared, so it keeps running for the next surface.
  onCleanup(() => abort(reviewAbort))
  onMount(() => {
    const review = props.review

    if (!review || props.request.message || cachedReview(props.request.id) || reviewInFlight(props.request.id)) return
    const controller = new AbortController()
    reviewAbort = controller
    void startReview(props.request.id, () => review(props.request, controller.signal)).then((text) => {
      if (!text && !controller.signal.aborted && !cachedReview(props.request.id)) setReviewFailed(true)
    })
  })

  // Reading the brief must never suspend: the nearest Suspense boundary is the whole route, so a pending
  // review used to blank the session until the model answered.
  const reviewText = () => (cachedReview(props.request.id) ?? props.request.message ?? "").trim().slice(0, 1200)
  const reviewing = () => reviewInFlight(props.request.id)

  let root: HTMLDivElement | undefined
  let measuring: number | undefined

  // The dock is anchored to the bottom of the pane, so a request taller than the pane is clipped at its top. Cap it to
  // the visible space: the decisions sit in the header and must stay reachable, and the resource list scrolls instead.
  const measure = () => {
    if (!root) return

    const region = root.closest('[data-component="session-composer-dock"]')
    const pane = region?.parentElement?.previousElementSibling

    if (!(region instanceof HTMLElement) || !(pane instanceof HTMLElement)) return

    // The region springs its own height while a request opens, so the dock's bottom moves until the spring settles. The
    // region's bottom and padding are fixed, so measure those instead of reading the dock back mid-animation.
    const inset = Number.parseFloat(getComputedStyle(region).paddingBottom) || 0
    const available = region.getBoundingClientRect().bottom - inset - pane.getBoundingClientRect().top
    // On a phone the request should not become the whole screen: keep part of the conversation visible above it
    // while the decision is considered. The dock's content scrolls inside this cap.
    const cap = window.innerWidth <= 767 ? pane.getBoundingClientRect().height * 0.62 : available
    root.style.setProperty("--permission-prompt-max-height", `${Math.max(140, Math.floor(Math.min(available, cap)))}px`)
  }

  const requestMeasure = () => {
    if (measuring !== undefined) return
    measuring = requestAnimationFrame(() => {
      measuring = undefined
      measure()
    })
  }

  onMount(() => {
    requestMeasure()
    makeEventListener(window, "resize", requestMeasure)

    if (window.visualViewport) makeEventListener(window.visualViewport, "resize", requestMeasure)

    const region = root?.closest('[data-component="session-composer-dock"]')
    const pane = region?.parentElement?.previousElementSibling
    // The region has no height of its own until the request opens, and springs to its height after mount. Watching it
    // re-measures once that spring lands, including on the first request of a session.
    createResizeObserver([region, pane, root?.closest('[data-slot="session-chat-panel"]')], requestMeasure)

    onCleanup(() => {
      if (measuring !== undefined) cancelAnimationFrame(measuring)
    })
  })

  const route = () => {
    const target = description().target

    if (!target || !props.onRoute) return
    const agent = props.agents?.find((item) => item.id === target.agent)

    if (props.agents && !agent) return

    return {
      ...target,
      name: agent?.name ?? target.agent[0].toUpperCase() + target.agent.slice(1),
    }
  }

  return (
    <DockPrompt
      kind="permission"
      ref={(element) => (root = element)}
      header={
        <>
          <div data-slot="permission-row" data-variant="header" data-risk={description().risk}>
            <div data-slot="permission-header-title">
              {props.agent
                ? language.t("permission.title.outside", { agent: props.agent.name })
                : language.t("notification.permission.title")}
            </div>
            <span data-slot="permission-risk" data-risk={description().risk}>
              {language.t(`permission.risk.${description().risk}`)}
            </span>
          </div>
          <div data-slot="permission-actions">
            <Button variant="ghost" size="normal" onClick={() => props.onDecide("reject")} disabled={props.responding}>
              {language.t("ui.permission.deny")}
            </Button>
            {/* The session grant sits beside Allow once, because it is the other answer to the same question.
                It used to live under the details, where it was easy to miss. A request with no safe scope is a
                one-time decision, so the engine's permanent `always` action stays out of the dock. */}
            <Show when={props.request.scope}>
              {(scope) => (
                <Button
                  data-slot="permission-grant"
                  variant="neutral"
                  size="normal"
                  onClick={() => props.onDecide("session")}
                  disabled={props.responding}
                >
                  {language.t("permission.allowScope", { scope: scope().label })}
                </Button>
              )}
            </Show>
            <Button variant="submit" size="normal" onClick={() => props.onDecide("once")} disabled={props.responding}>
              {language.t("ui.permission.allowOnce")}
            </Button>
          </div>
        </>
      }
    >
      <div data-slot="permission-row">
        <div data-slot="permission-summary">
          {/* A tool the dock has no plain-English summary for (an MCP tool, for example) still has to name itself. */}
          <Show when={description().summary === "permission.summary.default"}>
            <code data-slot="permission-action">{props.request.action}</code>
          </Show>
          <div data-slot="permission-hint">{t(description().summary)}</div>
          <Show when={description().consequence}>
            {(key) => <div data-slot="permission-consequence">{t(key())}</div>}
          </Show>
          <Show when={reviewText() || reviewing() || reviewFailed()}>
            <div data-slot="permission-review">
              <div data-slot="permission-review-title">{language.t("permission.reviewer")}</div>
              <div data-slot="permission-review-text">
                {reviewText() ||
                  (reviewing()
                    ? language.t("permission.reviewer.loading")
                    : language.t("permission.reviewer.unavailable"))}
              </div>
            </div>
          </Show>
          <Show when={props.agent?.remit}>
            {(remit) => (
              <div data-slot="permission-remit">
                {language.t("permission.remit", { remit: remit(), agent: props.agent?.name ?? "" })}
              </div>
            )}
          </Show>
          <Show when={route()}>
            {(target) => (
              <div data-slot="permission-route">
                <div>
                  {language.t("permission.route.title", { agent: target().name })}
                  <span> {t(target().reason)}</span>
                </div>
                <Button variant="neutral" size="normal" onClick={() => props.onRoute?.(target().agent)}>
                  {language.t("permission.route.switch", { agent: target().name })}
                </Button>
              </div>
            )}
          </Show>
          <Show when={props.request.scope}>
            {(scope) => (
              <div data-slot="permission-scope-note">
                {language.t("permission.scope.note", { scope: scope().label })}
              </div>
            )}
          </Show>
        </div>
      </div>

      <Show when={props.request.resources.length > 0}>
        <div data-slot="permission-row" data-variant="patterns">
          <div data-slot="permission-patterns">
            <div data-slot="permission-details-label">{language.t("permission.details")}</div>
            <Show when={input().length > 0}>
              <div data-slot="permission-input" data-scrollable>
                <For each={input()}>{(line) => <code class="text-text-weak break-all">{line}</code>}</For>
              </div>
            </Show>
            <For each={props.request.resources}>
              {(pattern) => <code class="text-text-base break-all">{pattern}</code>}
            </For>
          </div>
        </div>
      </Show>
    </DockPrompt>
  )
}
