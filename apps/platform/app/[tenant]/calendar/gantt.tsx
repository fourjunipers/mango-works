"use client";

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  useTransition,
  type PointerEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useReadAgain } from "@/lib/use-read-again";
import { X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  ChangeDialogs,
  type ChangeKind,
  type ChangeOpen,
  type Refusal,
} from "@/components/order/change-dialogs";
import { RefusalMessage } from "@/components/order/refusal";
import { Plate } from "@/components/order/bits";
import { Button } from "@/components/ui/button";
import {
  barBox,
  drawnEnd,
  draggable,
  percentOf,
  planMove,
  planResize,
  snappedDelta,
  type DropPlan,
  type DropRefusal,
  type GanttBlock,
  type GanttRow,
  type Timeline,
} from "@/lib/gantt";
import { isOnlineChannel, type RefusalContext } from "@/lib/order-refusals";
import type { OrderView } from "@/lib/order-view";
import type { OrderViewRead } from "@/lib/order-view-read";
import { answered } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import { orderForChange } from "./actions";

/**
 * The unit timeline (Phase 3 stage 11; plan §9 "Unit timeline"): a row per
 * vehicle, the bookings short of one in a lane above, two weeks across.
 *
 * On a desktop, owners, managers and staff drag a booking to another
 * vehicle, or its end to another time. A drop the screen can see is
 * impossible is refused here in words and the bar goes back (lib/gantt.ts);
 * any other opens the order page's own dialog for that change, started
 * from where it was dropped (Change bike, Swap, Extend, Change dates), so
 * the price, the special-price choice and the database's answer are the
 * order page's. Nothing moves on screen until the database took it; Back
 * leaves the booking where it was.
 *
 * Below 768 px, and for mechanics and drivers, it only reads: no handles,
 * no dragging; tapping a booking opens its order (where the member may).
 */

export type GanttProps = {
  slug: string;
  timeline: Timeline;
  /** The window, as instants (ms). */
  from: number;
  to: number;
  /** Each day's start in the shop's time zone, with its "YYYY-MM-DD". */
  days: { day: string; start: number }[];
  timeZone: string;
  nowIso: string;
  /** Owners, managers and staff: may change bookings (and open orders). */
  canEdit: boolean;
  stepMinutes: number;
  /**
   * Whether to start as wide (tests only). The page starts narrow, so a
   * phone never shows a handle, and widens once the screen says so.
   */
  initialWide?: boolean;
};

const ROW_HEIGHT = 48;
const DRAG_SLOP = 4;

/** Wide enough to drag: 768 px and up. False until mounted, so a phone never gets handles. */
function useWide(initial: boolean) {
  const [wide, setWide] = useState(initial);
  useEffect(() => {
    const q = window.matchMedia("(min-width: 768px)");
    const on = () => setWide(q.matches);
    on();
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return wide;
}

type Drag = {
  bar: GanttBlock;
  row: GanttRow;
  mode: "move" | "end";
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  trackWidth: number;
  moved: boolean;
};

type Shown =
  | { kind: "refusal"; refusal: DropRefusal; bar: GanttBlock }
  | { kind: "failed"; reason: string }
  | null;

/**
 * A refusal that came after its dialog was closed: it stays until it is
 * closed, or the same change is sent again. `id` is its own (one change can
 * be refused twice), `change` says which change it is about.
 */
type Late = Refusal & {
  id: number;
  change: string;
  order: OrderView;
  action?: RefusalContext["action"];
};
/** Which change of which order. */
const changeKey = (o: Pick<Opened, "order" | "change">) =>
  [o.order.id, o.change.kind, o.change.rentalId].join(":");

type Opened = {
  change: ChangeOpen;
  read: OrderViewRead;
  order: OrderView;
  now: Date;
};

const kindOf: Record<Exclude<DropPlan & { ok: true }, { kind: "none" }>["kind"], ChangeKind> = {
  assign_unit: "assign_unit",
  swap: "swap",
  extend: "extend",
  change_dates: "change_dates",
};

export function Gantt(props: GanttProps) {
  const t = useTranslations("Calendar");
  const tr = useTranslations("OrderActions.refusal");
  const locale = useLocale();
  const readAgain = useReadAgain();
  const wide = useWide(props.initialWide ?? false);
  const editable = props.canEdit && wide;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [shown, setShown] = useState<Shown>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [late, setLate] = useState<Late[]>([]);
  const lateCount = useRef(0);
  const [opening, startOpening] = useTransition();
  const justDragged = useRef(false);
  const now = Date.parse(props.nowIso);
  const span = props.to - props.from;

  const when = new Intl.DateTimeFormat(locale, {
    timeZone: props.timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  // "Fri 28" across; the month named on the first column and on each 1st.
  const dayFmt = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
  });
  const monthFmt = new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "short" });
  const dayLabel = (day: string, i: number) => {
    const d = new Date(`${day}T00:00:00Z`);
    return i === 0 || d.getUTCDate() === 1
      ? `${dayFmt.format(d)} ${monthFmt.format(d)}`
      : dayFmt.format(d);
  };
  const fmt = (iso: string) => when.format(new Date(iso));

  const whatOf = (order: OrderView) =>
    order.number !== null ? `#${order.number}` : t("held");

  const orderHref = (orderId: string | null) =>
    props.canEdit && orderId ? `/${props.slug}/orders/${orderId}` : null;

  // ------------------------------------------------------------ the drop

  const open = (plan: Extract<DropPlan, { ok: true }>) => {
    if (plan.kind === "none") return;
    setShown(null);
    startOpening(async () => {
      const answer = await answered<Awaited<ReturnType<typeof orderForChange>>>(
        () => orderForChange(props.slug, plan.orderId),
        { ok: false, reason: "no_answer" },
      );
      if (!answer.ok) {
        setShown({ kind: "failed", reason: answer.reason });
        return;
      }
      setOpened({
        read: answer.read,
        order: answer.order,
        now: new Date(answer.nowIso),
        change: {
          kind: kindOf[plan.kind],
          rentalId: plan.rentalId,
          initial:
            plan.kind === "assign_unit" || plan.kind === "swap"
              ? { unitId: plan.unitId }
              : { endsAt: plan.endsAt },
        },
      });
    });
  };

  const rowUnder = (x: number, y: number): GanttRow | null => {
    for (const el of document.elementsFromPoint(x, y)) {
      const id = (el as HTMLElement).dataset?.unitRow;
      if (id) return props.timeline.rows.find((r) => r.unitId === id) ?? null;
    }
    return null;
  };

  const onDown = (
    e: PointerEvent<HTMLElement>,
    bar: GanttBlock,
    row: GanttRow,
    mode: Drag["mode"],
  ) => {
    if (!editable || !draggable(bar, props.canEdit) || e.button !== 0) return;
    e.stopPropagation();
    justDragged.current = false;
    const track = (e.currentTarget.closest("[data-track]") as HTMLElement | null)
      ?.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({
      bar,
      row,
      mode,
      x0: e.clientX,
      y0: e.clientY,
      dx: 0,
      dy: 0,
      trackWidth: track?.width ?? 1,
      moved: false,
    });
  };

  const onMove = (e: PointerEvent<HTMLElement>) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    const moved = drag.moved || Math.abs(dx) > DRAG_SLOP || Math.abs(dy) > DRAG_SLOP;
    setDrag({ ...drag, dx, dy, moved });
  };

  const onUp = (e: PointerEvent<HTMLElement>) => {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    if (!d.moved) return;
    justDragged.current = true;
    let plan: DropPlan;
    if (d.mode === "end") {
      plan = planResize({
        bar: d.bar,
        row: d.row,
        deltaMs: snappedDelta(d.dx, d.trackWidth, span, props.stepMinutes),
        canEdit: editable,
        now,
      });
    } else {
      const to = rowUnder(e.clientX, e.clientY);
      if (!to) return;
      plan = planMove({ bar: d.bar, from: d.row, to, now: new Date(), canEdit: editable });
    }
    if (!plan.ok) setShown({ kind: "refusal", refusal: plan.refusal, bar: d.bar });
    else open(plan);
  };

  // ------------------------------------------------------------ words

  const refusalText = (r: DropRefusal): string => {
    switch (r.reason) {
      case "taken":
        if (r.downtime) return t("refusal.downtime", { from: fmt(r.startsAt), to: fmt(r.endsAt) });
        return r.number === null
          ? tr("overlapHeld", { from: fmt(r.startsAt), to: fmt(r.endsAt) })
          : tr("overlap", { from: fmt(r.startsAt), to: fmt(r.endsAt), number: r.number });
      case "vehicle_unavailable":
        return t(`refusal.unavailable.${r.status === "lost" ? "lost" : "repair"}`);
      default:
        return t(`refusal.${r.reason}`);
    }
  };

  const stateWord = (b: GanttBlock) => {
    if (b.kind === "downtime") return t("state.downtime");
    if (b.overdue) return t("state.overdue");
    return t(`state.${b.state ?? "reserved"}`);
  };

  // ------------------------------------------------------------ drawing

  const nowPct = now >= props.from && now < props.to ? percentOf(now, props.from, props.to) : null;

  // Render functions, not components: a component made inside this one
  // would be a new type on every render and lose the pointer mid-drag.
  const bar = (b: GanttBlock, row: GanttRow) => {
    const box = barBox(b.startsAt, drawnEnd(b, now), props.from, props.to);
    if (!box) return null;
    const active = drag?.bar.blockId === b.blockId && drag.moved;
    const canDrag = editable && draggable(b, props.canEdit);
    let { left, width } = box;
    let lift = 0;
    if (active && drag) {
      const delta = (drag.dx / drag.trackWidth) * 100;
      if (drag.mode === "move") {
        left += delta;
        lift = drag.dy;
      } else width = Math.max(width + delta, 0.4);
    }
    const href = b.kind === "downtime" ? null : orderHref(b.orderId);
    const label =
      b.kind === "downtime"
        ? [t("state.downtime"), b.note].filter(Boolean).join(" · ")
        : [b.number !== null ? `#${b.number}` : t("held"), b.customerName, stateWord(b)]
            .filter(Boolean)
            .join(" · ");
    const title = `${label} — ${fmt(b.startsAt)} → ${fmt(b.endsAt)}`;
    const cls = cn(
      "absolute top-1.5 flex h-9 items-center overflow-hidden rounded-md border px-1.5 text-xs whitespace-nowrap select-none",
      b.kind === "downtime"
        ? "border-dashed border-muted-foreground/60 bg-muted text-muted-foreground"
        : b.overdue
          ? "border-destructive bg-destructive/15 text-foreground"
          : b.state === "out"
            ? "border-primary bg-primary/20 text-foreground"
            : b.state === "held"
              ? "border-dashed border-primary bg-card text-foreground"
              : b.state === "returned"
                ? "border-border bg-muted/60 text-muted-foreground"
                : "border-primary/60 bg-primary/10 text-foreground",
      canDrag && "cursor-grab touch-none",
      active && "z-20 cursor-grabbing shadow-lg ring-2 ring-ring",
    );
    const style = {
      left: `${left}%`,
      width: `${width}%`,
      // A booking of a few hours is a few pixels on two weeks: wide enough
      // to grab its body beside the end handle (w-2.5), so it can be moved.
      minWidth: "1.75rem",
      transform: lift ? `translateY(${lift}px)` : undefined,
    };
    const common = {
      "data-testid": b.rentalId ? `bar-${b.rentalId}` : `block-${b.blockId}`,
      "data-unit": row.unitId,
      "data-state": b.kind === "downtime" ? "downtime" : (b.state ?? ""),
      "data-draggable": canDrag ? "true" : "false",
      "data-starts": b.startsAt,
      "data-ends": b.endsAt,
      title,
      "aria-label": title,
      className: cls,
      style,
      onPointerDown: (e: PointerEvent<HTMLElement>) => onDown(e, b, row, "move"),
      onPointerMove: onMove,
      onPointerUp: onUp,
      onPointerCancel: () => setDrag(null),
    };
    const inner = (
      <>
        <span className="truncate">{label}</span>
        {canDrag && (
          <span
            data-testid={b.rentalId ? `bar-end-${b.rentalId}` : undefined}
            aria-hidden
            className="absolute inset-y-0 right-0 w-2.5 cursor-ew-resize rounded-r-md bg-primary/40 hover:bg-primary/70"
            // Move and release stop here (onDown stops the press itself): the
            // bar has the same handlers, and one release reaching both would
            // drop the drag twice.
            onPointerDown={(e) => onDown(e, b, row, "end")}
            onPointerMove={(e) => {
              e.stopPropagation();
              onMove(e);
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              onUp(e);
            }}
          />
        )}
      </>
    );
    return href ? (
      <Link
        href={href}
        {...common}
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onClick={(e) => {
          if (justDragged.current) {
            e.preventDefault();
            justDragged.current = false;
          }
        }}
      >
        {inner}
      </Link>
    ) : (
      <div {...common}>{inner}</div>
    );
  };

  const track = (children: ReactNode, unitId?: string) => (
    <div
      data-track
      data-unit-row={unitId}
      className="relative border-b"
      style={{ height: ROW_HEIGHT }}
    >
      {props.days.map((d) => (
        <span
          key={d.day}
          aria-hidden
          className="absolute inset-y-0 border-l border-border/60"
          style={{ left: `${percentOf(d.start, props.from, props.to)}%` }}
        />
      ))}
      {nowPct !== null && (
        <span
          aria-hidden
          data-testid="gantt-now-line"
          className="absolute inset-y-0 z-10 border-l-2 border-destructive"
          style={{ left: `${nowPct}%` }}
        />
      )}
      {children}
    </div>
  );

  const rows = props.timeline.rows;
  const unassigned = props.timeline.unassigned.filter((u) =>
    barBox(u.startsAt, u.endsAt, props.from, props.to),
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground" data-testid="gantt-mode">
        {editable ? t("howToDrag") : props.canEdit ? t("readOnlyPhone") : t("readOnlyRole")}
      </p>
      {shown && (
        <p
          role="alert"
          data-testid="gantt-refusal"
          data-reason={shown.kind === "refusal" ? shown.refusal.reason : shown.reason}
          className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          {shown.kind === "refusal"
            ? t("refusedPrefix", {
                what: shown.bar.number !== null ? `#${shown.bar.number}` : t("held"),
              }) +
              " " +
              refusalText(shown.refusal)
            : t("openFailed")}
        </p>
      )}
      {late.map((l) => (
        <div key={l.id} data-testid="gantt-late-refusal" className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">{t("lateRefused", { what: whatOf(l.order) })}</p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 shrink-0 sm:size-9"
              aria-label={t("lateClose", { what: whatOf(l.order) })}
              onClick={() => setLate((all) => all.filter((other) => other.id !== l.id))}
            >
              <X aria-hidden />
            </Button>
          </div>
          <RefusalMessage
            refusal={l.refusal}
            overlap={l.overlap}
            currency={l.order.currency}
            timeZone={l.order.timeZone}
            action={l.action}
            online={isOnlineChannel(l.order.channel)}
            status={l.order.status}
          />
        </div>
      ))}
      {opening && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("opening")}
        </p>
      )}
      {/* data-read-at: when the server read these rows; a refresh after a
          change reads them again, so browser tests wait for it to move
          before they measure a row (issue 114). */}
      <div
        className="overflow-x-auto rounded-lg border bg-card"
        data-testid="gantt"
        data-read-at={props.nowIso}
      >
        <div className="min-w-[56rem]">
          <div className="flex border-b bg-muted/40 text-xs">
            <div className="sticky left-0 z-20 w-28 shrink-0 sm:w-40 border-r bg-muted px-2 py-2 font-medium">
              {t("vehicle")}
            </div>
            <div className="relative h-8 flex-1">
              {props.days.map((d, i) => (
                <span
                  key={d.day}
                  data-testid={`day-head-${d.day}`}
                  className="absolute top-2 truncate pl-1"
                  style={{
                    left: `${percentOf(d.start, props.from, props.to)}%`,
                    maxWidth: `${100 / props.days.length}%`,
                  }}
                >
                  {dayLabel(d.day, i)}
                </span>
              ))}
              {nowPct !== null && (
                <span
                  className="absolute -top-0.5 z-10 -translate-x-1/2 rounded bg-destructive px-1 text-[10px] text-white"
                  style={{ left: `${nowPct}%` }}
                >
                  {t("now")}
                </span>
              )}
            </div>
          </div>
          {unassigned.length > 0 && (
            <div className="flex" data-testid="gantt-unassigned">
              <div className="sticky left-0 z-20 w-28 shrink-0 sm:w-40 border-r border-b bg-card px-2 py-1 text-xs font-medium">
                {t("unassigned")}
              </div>
              <div className="flex-1">
                {track(
                  unassigned.map((u) => {
                    const box = barBox(u.startsAt, u.endsAt, props.from, props.to)!;
                    const label = [
                      u.number !== null ? `#${u.number}` : t("held"),
                      u.productName,
                      t("short", { count: u.shortage }),
                    ].join(" · ");
                    const href = orderHref(u.orderId);
                    const cls =
                      "absolute top-1.5 flex h-9 items-center overflow-hidden rounded-md border border-dashed border-destructive bg-destructive/10 px-1.5 text-xs whitespace-nowrap";
                    const style = { left: `${box.left}%`, width: `${box.width}%` };
                    return href ? (
                      <Link
                        key={u.reservationId}
                        href={href}
                        className={cls}
                        style={style}
                        title={label}
                        data-testid={`unassigned-${u.rentalId}`}
                      >
                        <span className="truncate">{label}</span>
                      </Link>
                    ) : (
                      <div key={u.reservationId} className={cls} style={style} title={label}>
                        <span className="truncate">{label}</span>
                      </div>
                    );
                  }),
                )}
              </div>
            </div>
          )}
          {rows.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground">{t("noVehicles")}</p>
          )}
          {rows.map((row) => {
            return (
              <div key={row.unitId} className="flex" data-testid={`row-${row.plate ?? row.unitId}`}>
                <div className="sticky left-0 z-20 flex w-28 shrink-0 sm:w-40 flex-col justify-center border-r border-b bg-card px-2 text-xs">
                  <span className="flex items-center gap-1">
                    {row.plate ? <Plate>{row.plate}</Plate> : "?"}
                    {row.status !== "active" && (
                      <span className="text-destructive">
                        {t(`unitStatus.${row.status === "lost" ? "lost" : "repair"}`)}
                      </span>
                    )}
                  </span>
                  <span className="truncate text-muted-foreground">{row.productName}</span>
                </div>
                <div className="flex-1">
                  {track(
                    row.blocks.map((b) => (
                      <Fragment key={b.blockId}>{bar(b, row)}</Fragment>
                    )),
                    row.unitId,
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t("legend")}</p>
      {opened && (
        <ChangeDialogs
          open={opened.change}
          onClose={() => {
            setOpened(null);
            readAgain.ifOld();
          }}
          onRefused={readAgain.later}
          // An answer closes its own dialog, never one opened since.
          onSent={() => setLate((all) => all.filter((l) => l.change !== changeKey(opened)))}
          onDone={(sentFrom) => {
            setOpened((now) => (now?.change === sentFrom ? null : now));
            readAgain.now();
          }}
          onRefusedClosed={(refused) => {
            const id = ++lateCount.current;
            setLate((all) => [
              ...all,
              { ...refused, id, change: changeKey(opened), order: opened.order },
            ]);
            readAgain.ifOld();
          }}
          slug={props.slug}
          order={opened.order}
          read={opened.read}
          timeStepMinutes={opened.read.settings.time_step_minutes}
          now={opened.now}
        />
      )}
    </div>
  );
}
