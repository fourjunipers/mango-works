"use client";

import { CalendarCheck, ClipboardCheck, Gauge, Wrench } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import {
  OdometerForm,
  RenewalForm,
  StatusForm,
} from "@/app/[tenant]/fleet/unit-forms";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { SavedNote, useCardSaved } from "./card-saved";
import { JobButton, type JobShop } from "./job-form";

const large =
  "h-auto min-h-20 w-full flex-col gap-1.5 px-2 py-3 text-base whitespace-normal [&_svg]:size-6";

/** A large button that opens one of the vehicle page's forms in a sheet. */
function FormButton({
  label,
  icon,
  form,
}: {
  label: string;
  icon: ReactNode;
  form: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const card = useCardSaved();
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className={large}
        onClick={() => {
          card?.opened();
          setOpen(true);
        }}
      >
        {icon}
        {label}
      </Button>
      <OrderSheet open={open} onClose={() => setOpen(false)} title={label}>
        {form(() => {
          setOpen(false);
          card?.saved("actions");
        })}
      </OrderSheet>
    </>
  );
}

/**
 * The bike card's four buttons. The forms are the vehicle page's own. One
 * that can't be saved on this vehicle now is not there: a vehicle that has
 * left the fleet still takes a job that was done.
 */
export function UnitCardActions({
  shop,
  odometer,
  status,
  showCost,
  inFleet,
  ticked,
  help,
}: {
  shop: JobShop;
  /** The reading in the shop's unit, as the form's box has it. */
  odometer: string;
  status: string;
  /** Whether this role enters what a renewal cost. */
  showCost: boolean;
  /** Not sold or retired. */
  inFleet: boolean;
  /** The tasks a new job starts with ticked. */
  ticked: string[];
  /** What the form says about its ticks; "" is nothing. */
  help: string;
}) {
  const t = useTranslations("FleetDue.card");
  const { slug, unitId: id } = shop;
  return (
    <div className="space-y-2" data-testid="card-actions">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {inFleet && (
          <FormButton
            label={t("odometer")}
            icon={<Gauge aria-hidden />}
            form={(close) => (
              <OdometerForm
                slug={slug}
                id={id}
                odometer={odometer}
                distanceUnit={shop.unit}
                onOk={close}
              />
            )}
          />
        )}
        <JobButton
          use="log"
          shop={shop}
          primary
          icon={<ClipboardCheck aria-hidden />}
          className={large}
          ticked={{ tasks: ticked, help }}
        />
        {inFleet && (
          <FormButton
            label={t("renewal")}
            icon={<CalendarCheck aria-hidden />}
            form={(close) => (
              <RenewalForm
                slug={slug}
                id={id}
                currency={shop.currency}
                showCost={showCost}
                onOk={close}
              />
            )}
          />
        )}
        {(status === "active" || status === "maintenance") && (
          <FormButton
            label={t("status")}
            icon={<Wrench aria-hidden />}
            form={(close) => (
              <StatusForm
                slug={slug}
                id={id}
                status={status}
                canRetireOrSell={false}
                onOk={close}
              />
            )}
          />
        )}
      </div>
      <SavedNote place="actions" />
    </div>
  );
}
